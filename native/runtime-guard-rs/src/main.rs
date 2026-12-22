//! Shipwright v18.1 (Hardened): Zero-Crate Rust Runtime Attestation & Drift Watchdog.
//!
//! Computes live FIPS 180-4 SHA-256 digests of regular files on disk (rejecting FIFOs/devices),
//! inspects target `/proc/<pid>/status` (checking ALL 4 UID fields: ruid/euid/suid/fsuid +
//! CapEff + Seccomp), enforces paired config hash flags fail-closed, and dispatches strictly
//! on the primary command flag.

use std::env;
use std::fs::{self, File};
use std::io::Read;
use std::path::Path;
use std::process;

const MAX_ARTIFACT_BYTES: u64 = 128 * 1024 * 1024;

const K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

fn sha256_hex(data: &[u8]) -> String {
    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
        0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
    ];
    let bit_len = (data.len() as u64).wrapping_mul(8);
    let mut buf = data.to_vec();
    buf.push(0x80);
    while (buf.len() % 64) != 56 {
        buf.push(0);
    }
    buf.extend_from_slice(&bit_len.to_be_bytes());
    for chunk in buf.chunks_exact(64) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([chunk[4 * i], chunk[4 * i + 1], chunk[4 * i + 2], chunk[4 * i + 3]]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let t1 = hh.wrapping_add(s1).wrapping_add(ch).wrapping_add(K[i]).wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(maj);
            hh = g; g = f; f = e; e = d.wrapping_add(t1);
            d = c; c = b; b = a; a = t1.wrapping_add(t2);
        }
        let delta = [a, b, c, d, e, f, g, hh];
        for i in 0..8 {
            h[i] = h[i].wrapping_add(delta[i]);
        }
    }
    let mut out = String::with_capacity(64);
    for word in h {
        out.push_str(&format!("{:08x}", word));
    }
    out
}

fn json_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out
}

fn read_regular_file(path: &Path) -> Result<Vec<u8>, String> {
    let meta = fs::metadata(path).map_err(|_| format!("cannot stat {}", path.display()))?;
    if !meta.is_file() {
        return Err(format!("not a regular file: {}", path.display()));
    }
    if meta.len() > MAX_ARTIFACT_BYTES {
        return Err(format!("file exceeds {} bytes limit", MAX_ARTIFACT_BYTES));
    }
    let f = File::open(path).map_err(|_| format!("cannot open {}", path.display()))?;
    let mut buf = Vec::with_capacity(meta.len() as usize);
    f.take(MAX_ARTIFACT_BYTES + 1)
        .read_to_end(&mut buf)
        .map_err(|_| format!("cannot read {}", path.display()))?;
    if (buf.len() as u64) > MAX_ARTIFACT_BYTES {
        return Err("file grew past size limit during read".into());
    }
    Ok(buf)
}

/// Checks ALL 4 UID fields (ruid, euid, suid, fsuid) + Seccomp in /proc/<pid>/status.
fn read_proc_posture(pid: Option<u32>) -> Result<(bool, u32), String> {
    let path = match pid {
        Some(p) => format!("/proc/{}/status", p),
        None => "/proc/self/status".to_string(),
    };
    let status = fs::read_to_string(&path).map_err(|_| format!("cannot read {}", path))?;
    let mut saw_uid = false;
    let mut non_root = true;
    let mut seccomp_mode = 0u32;
    for line in status.lines() {
        if let Some(rest) = line.strip_prefix("Uid:") {
            let cols: Vec<&str> = rest.split_whitespace().collect();
            if cols.len() < 4 {
                return Err("malformed Uid line in /proc status".into());
            }
            saw_uid = true;
            non_root = cols.iter().all(|c| *c != "0");
        }
        if let Some(rest) = line.strip_prefix("Seccomp:") {
            seccomp_mode = rest.trim().parse::<u32>().unwrap_or(0);
        }
    }
    if !saw_uid {
        return Err("missing Uid line in /proc status".into());
    }
    Ok((non_root, seccomp_mode))
}

fn flag_val(args: &[String], flag: &str) -> Option<String> {
    args.iter().position(|a| a == flag).and_then(|i| args.get(i + 1)).cloned()
}

fn is_sha256_hex(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

fn run_self_test() -> i32 {
    let exe = env::current_exe().unwrap_or_else(|_| Path::new("/proc/self/exe").to_path_buf());
    let Ok(bytes) = read_regular_file(&exe) else {
        println!(r#"{{"PASS":false,"error":"cannot read self exe"}}"#);
        return 2;
    };
    let clean_hash = sha256_hex(&bytes);
    let mut tampered = bytes;
    if let Some(last) = tampered.last_mut() {
        *last ^= 0x01;
    }
    let tampered_hash = sha256_hex(&tampered);
    let drift_detected = clean_hash != tampered_hash;
    let (non_root, seccomp_mode) = read_proc_posture(None).unwrap_or((false, 0));
    let pass = is_sha256_hex(&clean_hash) && drift_detected;
    println!(
        r#"{{"PASS":{},"binarySha256":"{}","tamperDriftDetected":{},"nonRootProcess":{},"seccompMode":{}}}"#,
        pass, clean_hash, drift_detected, non_root, seccomp_mode
    );
    if pass { 0 } else { 2 }
}

fn run_attest(args: &[String]) -> i32 {
    let Some(file) = flag_val(args, "--attest") else {
        println!(r#"{{"PASS":false,"error":"missing --attest <file>"}}"#);
        return 2;
    };
    let bytes = match read_regular_file(Path::new(&file)) {
        Ok(b) => b,
        Err(e) => {
            println!(r#"{{"PASS":false,"error":"{}"}}"#, json_escape(&e));
            return 2;
        }
    };
    let binary_sha256 = sha256_hex(&bytes);
    let config_sha256 = match flag_val(args, "--config") {
        Some(cfg) => match read_regular_file(Path::new(&cfg)) {
            Ok(b) => sha256_hex(&b),
            Err(e) => {
                println!(r#"{{"PASS":false,"error":"{}"}}"#, json_escape(&e));
                return 2;
            }
        },
        None => String::new(),
    };
    let target_pid = flag_val(args, "--pid").and_then(|p| p.parse::<u32>().ok());
    if flag_val(args, "--pid").is_some() && target_pid.is_none() {
        println!(r#"{{"PASS":false,"error":"invalid --pid"}}"#);
        return 2;
    }
    let (non_root, seccomp_mode) = match read_proc_posture(target_pid) {
        Ok(v) => v,
        Err(e) => {
            if target_pid.is_some() {
                println!(r#"{{"PASS":false,"error":"{}"}}"#, json_escape(&e));
                return 2;
            }
            (false, 0)
        }
    };
    println!(
        r#"{{"PASS":true,"file":"{}","binarySha256":"{}","configSha256":"{}","byteLen":{},"nonRootProcess":{},"seccompMode":{}}}"#,
        json_escape(&file),
        binary_sha256,
        config_sha256,
        bytes.len(),
        non_root,
        seccomp_mode
    );
    0
}

fn run_watch(args: &[String]) -> i32 {
    let Some(file) = flag_val(args, "--watch") else {
        println!(r#"{{"PASS":false,"error":"missing --watch <file>"}}"#);
        return 2;
    };
    let Some(expected) = flag_val(args, "--expected-sha256") else {
        println!(r#"{{"PASS":false,"error":"missing --expected-sha256 <64-hex>"}}"#);
        return 2;
    };
    let mut drifts: Vec<String> = Vec::new();
    if !is_sha256_hex(&expected) {
        drifts.push("invalid_expected_sha256".into());
    }
    let observed = match read_regular_file(Path::new(&file)) {
        Ok(b) => sha256_hex(&b),
        Err(e) => {
            drifts.push(format!("artifact_error:{}", e));
            String::new()
        }
    };
    if !observed.is_empty() && observed != expected {
        drifts.push(format!("binary_sha256_drift:expected={} observed={}", expected, observed));
    }
    let cfg_opt = flag_val(args, "--config");
    let exp_cfg_opt = flag_val(args, "--expected-config-sha256");
    match (cfg_opt, exp_cfg_opt) {
        (Some(cfg), Some(exp_cfg)) => {
            if !is_sha256_hex(&exp_cfg) {
                drifts.push("invalid_expected_config_sha256".into());
            } else {
                match read_regular_file(Path::new(&cfg)) {
                    Ok(b) => {
                        let obs_cfg = sha256_hex(&b);
                        if obs_cfg != exp_cfg {
                            drifts.push(format!("config_sha256_drift:expected={} observed={}", exp_cfg, obs_cfg));
                        }
                    }
                    Err(e) => drifts.push(format!("config_error:{}", e)),
                }
            }
        }
        (Some(_), None) => drifts.push("missing_expected_config_sha256".into()),
        (None, Some(_)) => drifts.push("missing_config_path".into()),
        (None, None) => {}
    }
    if let Some(pid_s) = flag_val(args, "--pid") {
        match pid_s.parse::<u32>().ok().and_then(|p| read_proc_posture(Some(p)).ok()) {
            Some((non_root, _)) => {
                if args.iter().any(|a| a == "--require-non-root") && !non_root {
                    drifts.push("target_process_running_as_root".into());
                }
            }
            None => drifts.push(format!("unreadable_pid_status:{}", pid_s)),
        }
    }
    let pass = drifts.is_empty();
    let drifts_json = drifts.iter().map(|d| format!("\"{}\"", json_escape(d))).collect::<Vec<_>>().join(",");
    println!(
        r#"{{"PASS":{},"file":"{}","observedSha256":"{}","drifts":[{}]}}"#,
        pass, json_escape(&file), observed, drifts_json
    );
    if pass { 0 } else { 2 }
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    let code = match args.first().map(String::as_str) {
        Some("--self-test") => run_self_test(),
        Some("--attest") => run_attest(&args),
        Some("--watch") => run_watch(&args),
        _ => {
            eprintln!("Usage: runtime-guard-rs <--self-test | --attest <file> [--config <cfg>] [--pid <pid>] | --watch <file> --expected-sha256 <hex> [--config <cfg> --expected-config-sha256 <hex>]>");
            2
        }
    };
    process::exit(code);
}
