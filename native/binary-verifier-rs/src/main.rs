//! Zero-crate Rust ELF64 & x86-64 Machine-Code Verifier (Shipwright v14.0 Pillar 4, ADR-0039).
//!
//! Directly parses ELF64 binary bytes without external crates to verify:
//!  - PIE (`ET_DYN`), Non-Executable Stack (`PT_GNU_STACK` without `PF_X`), Strict W^X
//!  - Full RELRO (`PT_GNU_RELRO` + `DT_BIND_NOW` / `DF_BIND_NOW` / `DF_1_NOW`)
//!  - Zero `DT_RPATH` / `DT_RUNPATH` linker hijacks
//!  - Forbidden dynamic symbol imports (`system`, `popen`, `dlopen`, `ptrace`, `gets`, etc.)
//!  - Executable `.text` scan for raw `syscall` (`0f 05`), `int 0x80` (`cd 80`), `sysenter` (`0f 34`)
//!    instructions; the same bytes inside another instruction are counted apart (`decode.rs`)
//!  - Deterministic FIPS 180-4 SHA-256 whole-binary & section-level ELF Merkle root

mod decode;

use std::env;
use std::fs;
use std::process;

const FORBIDDEN_IMPORTS: &[&str] = &[
    "system",
    "popen",
    "dlopen",
    "dlsym",
    "dlmopen",
    "ptrace",
    "gets",
    "execve",
    "execvp",
    "execl",
    "execlp",
    "execv",
    "execle",
    "execvpe",
    "execveat",
    "fexecve",
    "posix_spawn",
    "posix_spawnp",
    "memfd_create",
    "dlvsym",
    "fork",
    "vfork",
    "clone3",
    "prctl",
    "unshare",
    "setns",
];

// ============================================================================
// Pure-Rust FIPS 180-4 SHA-256 (zero external crates)
// ============================================================================

const SHA256_K: [u32; 64] = [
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
    let mut msg = data.to_vec();
    msg.push(0x80);
    while (msg.len() % 64) != 56 {
        msg.push(0);
    }
    msg.extend_from_slice(&bit_len.to_be_bytes());
    for chunk in msg.chunks_exact(64) {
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
            let t1 = hh.wrapping_add(s1).wrapping_add(ch).wrapping_add(SHA256_K[i]).wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(maj);
            hh = g; g = f; f = e; e = d.wrapping_add(t1);
            d = c; c = b; b = a; a = t1.wrapping_add(t2);
        }
        h[0] = h[0].wrapping_add(a); h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c); h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e); h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g); h[7] = h[7].wrapping_add(hh);
    }
    let mut out = String::with_capacity(64);
    for word in &h {
        out.push_str(&format!("{:08x}", word));
    }
    out
}

fn read_u16(b: &[u8], off: usize) -> Result<u16, String> {
    let s = b.get(off..off + 2).ok_or("truncated u16")?;
    Ok(u16::from_le_bytes([s[0], s[1]]))
}
fn read_u32(b: &[u8], off: usize) -> Result<u32, String> {
    let s = b.get(off..off + 4).ok_or("truncated u32")?;
    Ok(u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
}
fn read_u64(b: &[u8], off: usize) -> Result<u64, String> {
    let s = b.get(off..off + 8).ok_or("truncated u64")?;
    Ok(u64::from_le_bytes([s[0], s[1], s[2], s[3], s[4], s[5], s[6], s[7]]))
}

fn cstr_at(table: &[u8], off: usize) -> String {
    if off >= table.len() {
        return String::new();
    }
    let slice = &table[off..];
    let end = slice.iter().position(|&c| c == 0).unwrap_or(slice.len());
    String::from_utf8_lossy(&slice[..end]).into_owned()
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

#[derive(Debug)]
struct ElfAudit {
    passed: bool,
    arch: String,
    pie: bool,
    nx_stack: bool,
    wx_clean: bool,
    has_relro: bool,
    bind_now: bool,
    full_relro: bool,
    has_rpath: bool,
    cet_ibt: bool,
    cet_shstk: bool,
    endbr64_count: usize,
    rop_gadget_density_per_kb: usize,
    forbidden_imports: Vec<String>,
    raw_syscall_opcodes: usize,
    raw_int80_opcodes: usize,
    raw_sysenter_opcodes: usize,
    trap_bytes_in_operands: usize,
    section_count: usize,
    binary_sha256: String,
    section_merkle_root: String,
    violations: Vec<String>,
}

fn compute_merkle_root(leaves: &[String]) -> String {
    if leaves.is_empty() {
        return sha256_hex(b"\x00empty-elf-merkle");
    }
    fn mth(nodes: &[String]) -> String {
        if nodes.len() == 1 {
            return sha256_hex(format!("\x00{}", nodes[0]).as_bytes());
        }
        let mut k = 1usize;
        while k * 2 < nodes.len() {
            k *= 2;
        }
        let l = mth(&nodes[..k]);
        let r = mth(&nodes[k..]);
        sha256_hex(format!("\x01{}:{}", l, r).as_bytes())
    }
    mth(leaves)
}

fn checked_slice<'a>(bytes: &'a [u8], off: usize, len: usize, label: &str) -> Result<&'a [u8], String> {
    let end = off.checked_add(len).ok_or_else(|| format!("{} range overflow", label))?;
    bytes.get(off..end).ok_or_else(|| format!("{} out of bounds", label))
}

#[derive(Default)]
struct DynMeta {
    bind_now: bool,
    has_rpath: bool,
    has_audit: bool,
    symtab_va: Option<u64>,
    strtab_va: Option<u64>,
    strsz: usize,
    hash_va: Option<u64>,
    syment: usize,
}

fn scan_dynamic_table(data: &[u8], entsize: usize) -> Result<DynMeta, String> {
    let mut meta = DynMeta { syment: 24, ..DynMeta::default() };
    let mut pos = 0usize;
    while pos.checked_add(16).map_or(false, |end| end <= data.len()) {
        let d_tag = read_u64(data, pos)? as i64;
        let d_val = read_u64(data, pos + 8)?;
        match d_tag {
            0 => break,
            4 => meta.hash_va = Some(d_val),                        // DT_HASH
            5 => meta.strtab_va = Some(d_val),                      // DT_STRTAB
            6 => meta.symtab_va = Some(d_val),                      // DT_SYMTAB
            10 => meta.strsz = d_val as usize,                      // DT_STRSZ
            11 => meta.syment = d_val as usize,                     // DT_SYMENT
            24 => meta.bind_now = true,                             // DT_BIND_NOW
            30 if (d_val & 0x8) != 0 => meta.bind_now = true,       // DT_FLAGS: DF_BIND_NOW
            0x6ffffffb if (d_val & 0x1) != 0 => meta.bind_now = true, // DT_FLAGS_1: DF_1_NOW
            15 | 29 => meta.has_rpath = true,                       // DT_RPATH / DT_RUNPATH
            0x6ffffefc | 0x6ffffefb => meta.has_audit = true,       // DT_AUDIT / DT_DEPAUDIT
            _ => {}
        }
        pos = pos.checked_add(entsize).ok_or("dynamic table offset overflow")?;
    }
    Ok(meta)
}

struct OpcodeScan {
    /// Bytes that look like a trap but are the middle of another instruction.
    trap_bytes_in_operands: usize,
    raw_syscall: usize,
    raw_int80: usize,
    raw_sysenter: usize,
    endbr64_count: usize,
    rop_tails: usize,
    exec_bytes: usize,
}

fn scan_exec_opcodes(e_machine: u16, data: &[u8], out: &mut OpcodeScan) {
    out.exec_bytes = out.exec_bytes.saturating_add(data.len());
    if e_machine == 62 {
        for &b in data {
            if b == 0xc3 {
                out.rop_tails += 1;
            }
        }
        if data.len() >= 2 {
            for (at, w) in data.windows(2).enumerate() {
                let trap = w == [0x0f, 0x05] || w == [0xcd, 0x80] || w == [0x0f, 0x34];
                if trap && !decode::may_begin(data, at) {
                    out.trap_bytes_in_operands += 1;
                } else if w == [0x0f, 0x05] {
                    out.raw_syscall += 1;
                } else if w == [0xcd, 0x80] {
                    out.raw_int80 += 1;
                } else if w == [0x0f, 0x34] {
                    out.raw_sysenter += 1;
                } else if w[0] == 0xff {
                    let reg = (w[1] >> 3) & 0x7;
                    if reg == 2 || reg == 4 {
                        out.rop_tails += 1;
                    }
                }
            }
        }
        if data.len() >= 4 {
            for w in data.windows(4) {
                if w == [0xf3, 0x0f, 0x1e, 0xfa] {
                    out.endbr64_count += 1;
                }
            }
        }
    } else if e_machine == 183 && data.len() >= 4 {
        for ins in data.chunks_exact(4) {
            let word = u32::from_le_bytes([ins[0], ins[1], ins[2], ins[3]]);
            if (word & 0xffe0_001f) == 0xd400_0001 {
                out.raw_syscall += 1;
            }
        }
    }
}

fn align8(n: usize) -> Option<usize> {
    n.checked_add(7).map(|v| v & !7)
}

/// Parses ELF64 `PT_GNU_PROPERTY` (`0x6474e553`) notes for Intel CET (`IBT` & `SHSTK`).
fn parse_gnu_property_cet(seg: &[u8], cet_ibt: &mut bool, cet_shstk: &mut bool) -> Result<(), String> {
    let mut pos = 0usize;
    while pos.checked_add(12).map_or(false, |e| e <= seg.len()) {
        let namesz = read_u32(seg, pos)? as usize;
        let descsz = read_u32(seg, pos + 4)? as usize;
        let ntype = read_u32(seg, pos + 8)?;
        let name_off = pos.checked_add(12).ok_or("PT_GNU_PROPERTY overflow")?;
        let name_end = name_off.checked_add(namesz).ok_or("PT_GNU_PROPERTY overflow")?;
        let desc_off = pos
            .checked_add(align8(12usize.checked_add(namesz).ok_or("PT_GNU_PROPERTY overflow")?).ok_or("PT_GNU_PROPERTY overflow")?)
            .ok_or("PT_GNU_PROPERTY overflow")?;
        let desc_end = desc_off.checked_add(descsz).ok_or("PT_GNU_PROPERTY overflow")?;
        let next_pos = pos
            .checked_add(align8(desc_end.saturating_sub(pos)).ok_or("PT_GNU_PROPERTY overflow")?)
            .ok_or("PT_GNU_PROPERTY overflow")?;
        if desc_end > seg.len() || name_end > seg.len() {
            break;
        }
        let name = &seg[name_off..name_end];
        if ntype == 5 && name == b"GNU\0" {
            let desc = &seg[desc_off..desc_end];
            let mut dp = 0usize;
            while dp.checked_add(8).map_or(false, |e| e <= desc.len()) {
                let pr_type = read_u32(desc, dp)?;
                let pr_datasz = read_u32(desc, dp + 4)? as usize;
                let data_off = dp + 8;
                let step = align8(pr_datasz).ok_or("GNU property datasz overflow")?;
                let next_dp = data_off.checked_add(step).ok_or("GNU property overflow")?;
                if data_off.checked_add(pr_datasz).map_or(true, |e| e > desc.len()) {
                    break;
                }
                if pr_type == 0xc000_0002 && pr_datasz >= 4 {
                    let bits = read_u32(desc, data_off)?;
                    if (bits & 0x1) != 0 {
                        *cet_ibt = true;
                    }
                    if (bits & 0x2) != 0 {
                        *cet_shstk = true;
                    }
                }
                dp = next_dp;
            }
        }
        pos = next_pos;
    }
    Ok(())
}

fn audit_elf64(bytes: &[u8], forbid_raw_syscalls: bool, require_cet: bool) -> Result<ElfAudit, String> {
    if bytes.len() < 64 || &bytes[0..4] != b"\x7fELF" {
        return Err("not an ELF binary (missing \\x7fELF magic)".into());
    }
    if bytes[4] != 2 || bytes[5] != 1 {
        return Err("unsupported ELF format (requires 64-bit little-endian ELF64)".into());
    }
    let e_type = read_u16(bytes, 16)?;
    let e_machine = read_u16(bytes, 18)?;
    let e_phoff = read_u64(bytes, 32)? as usize;
    let e_shoff = read_u64(bytes, 40)? as usize;
    let e_phentsize = read_u16(bytes, 54)? as usize;
    let e_phnum = read_u16(bytes, 56)? as usize;
    let e_shentsize = read_u16(bytes, 58)? as usize;
    let e_shnum = read_u16(bytes, 60)? as usize;
    let e_shstrndx = read_u16(bytes, 62)? as usize;

    if e_phnum > 0 && e_phentsize < 56 {
        return Err("invalid ELF64 e_phentsize (< 56)".into());
    }
    if e_shnum > 0 && e_shentsize < 64 {
        return Err("invalid ELF64 e_shentsize (< 64)".into());
    }

    let arch = match e_machine {
        62 => "x86_64".to_string(),
        183 => "aarch64".to_string(),
        other => format!("machine_{}", other),
    };
    let pie = e_type == 3; // ET_DYN

    // Authoritative Program Headers (kernel-enforced even if e_shnum == 0)
    let mut saw_gnu_stack = false;
    let mut nx_stack = true;
    let mut wx_clean = true;
    let mut has_relro = false;
    let mut has_dynamic_phdr = false;
    let mut bind_now = false;
    let mut has_rpath = false;
    let mut cet_ibt = false;
    let mut cet_shstk = false;
    let mut opcodes = OpcodeScan {
        trap_bytes_in_operands: 0,
        raw_syscall: 0,
        raw_int80: 0,
        raw_sysenter: 0,
        endbr64_count: 0,
        rop_tails: 0,
        exec_bytes: 0,
    };
    let mut scanned_exec_pt_load = false;
    let mut merkle_leaves = Vec::new();

    let mut load_segs: Vec<(u64, u64, usize, usize, u32)> = Vec::new();
    let mut pt_dyn_meta: Option<DynMeta> = None;
    let mut pt_dyn_range: Option<(u64, u64)> = None;
    let mut relro_range: Option<(u64, u64)> = None;
    let mut has_audit = false;
    let mut decoy_sht_dynamic = false;

    for i in 0..e_phnum {
        let off = e_phoff
            .checked_add(i.checked_mul(e_phentsize).ok_or("phoff overflow")?)
            .ok_or("phoff overflow")?;
        if off.checked_add(56).map_or(true, |end| end > bytes.len()) {
            return Err("truncated program header table".into());
        }
        let p_type = read_u32(bytes, off)?;
        let p_flags = read_u32(bytes, off + 4)?;
        let p_offset = read_u64(bytes, off + 8)? as usize;
        let p_vaddr = read_u64(bytes, off + 16)?;
        let p_filesz = read_u64(bytes, off + 32)? as usize;
        let p_memsz = read_u64(bytes, off + 40)?;
        match p_type {
            1 => {
                // PT_LOAD: enforce W^X (PF_W = 2, PF_X = 1)
                if (p_flags & 2) != 0 && (p_flags & 1) != 0 {
                    wx_clean = false;
                }
                let seg = checked_slice(bytes, p_offset, p_filesz, "PT_LOAD segment")?;
                let end_va = p_vaddr.saturating_add(p_memsz);
                for &(other_s, other_e, _, _, other_f) in &load_segs {
                    if p_vaddr < other_e && other_s < end_va {
                        let combined_flags = p_flags | other_f;
                        if (combined_flags & 2) != 0 && (combined_flags & 1) != 0 {
                            wx_clean = false;
                        }
                    }
                }
                load_segs.push((p_vaddr, end_va, p_offset, p_filesz, p_flags));
                merkle_leaves.push(sha256_hex(
                    format!("phdr|1|{}|{}|{}", p_flags, p_filesz, sha256_hex(seg)).as_bytes(),
                ));
                if (p_flags & 1) != 0 && !seg.is_empty() {
                    scanned_exec_pt_load = true;
                    scan_exec_opcodes(e_machine, seg, &mut opcodes);
                }
            }
            2 => {
                // PT_DYNAMIC: authoritative source for BIND_NOW, RPATH, AUDIT & stripped imports
                has_dynamic_phdr = true;
                pt_dyn_range = Some((p_vaddr, p_vaddr.saturating_add(p_memsz)));
                let dyn_seg = checked_slice(bytes, p_offset, p_filesz, "PT_DYNAMIC segment")?;
                let meta = scan_dynamic_table(dyn_seg, 16)?;
                if meta.bind_now {
                    bind_now = true;
                }
                if meta.has_rpath {
                    has_rpath = true;
                }
                if meta.has_audit {
                    has_audit = true;
                }
                pt_dyn_meta = Some(meta);
            }
            0x6474e551 => {
                // PT_GNU_STACK
                saw_gnu_stack = true;
                if (p_flags & 1) != 0 {
                    nx_stack = false;
                }
            }
            0x6474e552 => {
                // PT_GNU_RELRO must cover a real memory range
                if p_memsz > 0 {
                    relro_range = Some((p_vaddr, p_vaddr.saturating_add(p_memsz)));
                    has_relro = true;
                }
            }
            0x6474e553 => {
                // PT_GNU_PROPERTY (Intel CET IBT + Shadow Stack note)
                let prop_seg = checked_slice(bytes, p_offset, p_filesz, "PT_GNU_PROPERTY segment")?;
                parse_gnu_property_cet(prop_seg, &mut cet_ibt, &mut cet_shstk)?;
            }
            _ => {}
        }
    }
    if !saw_gnu_stack {
        nx_stack = false;
    }
    // Verify PT_GNU_RELRO covers PT_DYNAMIC when both are present (blocks 1-byte dummy RELRO)
    if let (Some((rs, re)), Some((ds, de))) = (relro_range, pt_dyn_range) {
        if ds > 0 && de > ds && (rs > ds || re < de) {
            has_relro = false;
        }
    }

    // Section Headers (verified with strict checked bounds when present)
    struct Shdr {
        name_off: u32,
        sh_type: u32,
        sh_flags: u64,
        sh_offset: usize,
        sh_size: usize,
        sh_link: usize,
        sh_entsize: usize,
    }
    let mut shdrs = Vec::with_capacity(e_shnum);
    for i in 0..e_shnum {
        let off = e_shoff
            .checked_add(i.checked_mul(e_shentsize).ok_or("shoff overflow")?)
            .ok_or("shoff overflow")?;
        if off.checked_add(64).map_or(true, |end| end > bytes.len()) {
            return Err("truncated section header table".into());
        }
        shdrs.push(Shdr {
            name_off: read_u32(bytes, off)?,
            sh_type: read_u32(bytes, off + 4)?,
            sh_flags: read_u64(bytes, off + 8)?,
            sh_offset: read_u64(bytes, off + 24)? as usize,
            sh_size: read_u64(bytes, off + 32)? as usize,
            sh_link: read_u32(bytes, off + 40)? as usize,
            sh_entsize: read_u64(bytes, off + 56)? as usize,
        });
    }

    let shstrtab: &[u8] = if e_shnum == 0 {
        &[]
    } else {
        let s = shdrs
            .get(e_shstrndx)
            .ok_or("invalid e_shstrndx out of bounds")?;
        if s.sh_type == 8 {
            &[]
        } else {
            checked_slice(bytes, s.sh_offset, s.sh_size, "shstrtab")?
        }
    };

    let mut forbidden_imports = Vec::new();

    // Scan dynamic symbols directly from PT_DYNAMIC via PT_LOAD vaddr translation (beats e_shnum=0 strip)
    let va_to_off = |va: u64| -> Option<(usize, usize)> {
        for &(s_va, _, s_off, s_filesz, _) in &load_segs {
            if va >= s_va && va < s_va.saturating_add(s_filesz as u64) {
                let delta = (va - s_va) as usize;
                return Some((s_off + delta, s_filesz - delta));
            }
        }
        None
    };
    if let Some(ref meta) = pt_dyn_meta {
        if let (Some(sym_va), Some(str_va)) = (meta.symtab_va, meta.strtab_va) {
            if let (Some((sym_off, sym_avail)), Some((str_off, str_avail))) =
                (va_to_off(sym_va), va_to_off(str_va))
            {
                let str_len = meta.strsz.min(str_avail);
                let dynstr = &bytes[str_off..str_off + str_len];
                let entsz = if meta.syment >= 24 { meta.syment } else { 24 };
                let max_syms = meta
                    .hash_va
                    .and_then(|hva| va_to_off(hva))
                    .and_then(|(hoff, havail)| {
                        if havail >= 8 { read_u32(bytes, hoff + 4).ok().map(|n| n as usize) } else { None }
                    })
                    .unwrap_or_else(|| (sym_avail / entsz).min(4096));
                let mut pos = 0usize;
                for _ in 0..max_syms {
                    if pos + 24 > sym_avail || sym_off + pos + 24 > bytes.len() {
                        break;
                    }
                    let st_name = read_u32(bytes, sym_off + pos)? as usize;
                    let st_shndx = read_u16(bytes, sym_off + pos + 6)?;
                    if st_shndx == 0 && st_name > 0 && st_name < dynstr.len() {
                        let sym = cstr_at(dynstr, st_name);
                        let base = sym.split('@').next().unwrap_or(&sym);
                        if FORBIDDEN_IMPORTS.contains(&base)
                            && !forbidden_imports.contains(&base.to_string())
                        {
                            forbidden_imports.push(base.to_string());
                        }
                    }
                    pos += entsz;
                }
            }
        }
    }

    for sh in &shdrs {
        let sname = cstr_at(shstrtab, sh.name_off as usize);
        let data = if sh.sh_type == 8 {
            &[][..]
        } else {
            checked_slice(bytes, sh.sh_offset, sh.sh_size, "section data")?
        };
        let leaf_hash = sha256_hex(
            format!("{}|{}|{}|{}", sname, sh.sh_flags, sh.sh_size, sha256_hex(data)).as_bytes(),
        );
        merkle_leaves.push(leaf_hash);

        // SHT_DYNAMIC (6): NEVER let SHT_DYNAMIC upgrade bind_now; only flag mismatches & rpath/audit
        if sh.sh_type == 6 {
            if sh.sh_entsize != 16 {
                return Err(format!("invalid SHT_DYNAMIC sh_entsize {} (expected 16)", sh.sh_entsize));
            }
            let sh_meta = scan_dynamic_table(data, 16)?;
            if sh_meta.bind_now && !bind_now {
                decoy_sht_dynamic = true;
            }
            if sh_meta.has_rpath {
                has_rpath = true;
            }
            if sh_meta.has_audit {
                has_audit = true;
            }
        }

        // SHT_DYNSYM (11)
        if sh.sh_type == 11 {
            if sh.sh_entsize != 24 {
                return Err(format!("invalid SHT_DYNSYM sh_entsize {} (expected 24)", sh.sh_entsize));
            }
            let link_sh = shdrs
                .get(sh.sh_link)
                .ok_or("SHT_DYNSYM sh_link out of bounds")?;
            let dynstr = checked_slice(bytes, link_sh.sh_offset, link_sh.sh_size, "dynstr")?;
            let mut pos = 0usize;
            while pos.checked_add(24).map_or(false, |end| end <= data.len()) {
                let st_name = read_u32(data, pos)? as usize;
                let st_shndx = read_u16(data, pos + 6)?;
                if st_shndx == 0 && st_name > 0 {
                    let sym = cstr_at(dynstr, st_name);
                    let base = sym.split('@').next().unwrap_or(&sym);
                    if FORBIDDEN_IMPORTS.contains(&base)
                        && !forbidden_imports.contains(&base.to_string())
                    {
                        forbidden_imports.push(base.to_string());
                    }
                }
                pos = pos.checked_add(24).ok_or("dynsym offset overflow")?;
            }
        }

        // Fallback executable section scan if no executable PT_LOAD carried file bytes
        if !scanned_exec_pt_load && (sh.sh_flags & 0x4) != 0 {
            scan_exec_opcodes(e_machine, data, &mut opcodes);
        }
    }

    let full_relro = if has_dynamic_phdr { has_relro && bind_now } else { true };
    let rop_gadget_density_per_kb = if opcodes.exec_bytes > 0 {
        opcodes.rop_tails.saturating_mul(1024) / opcodes.exec_bytes
    } else {
        0
    };
    let mut violations = Vec::new();
    if !pie {
        violations.push("Binary is not PIE (e_type != ET_DYN).".into());
    }
    if !nx_stack {
        violations.push("Executable or missing PT_GNU_STACK (NX stack violation).".into());
    }
    if !wx_clean {
        violations.push("PT_LOAD segment is both writable and executable (W^X violation).".into());
    }
    if !full_relro {
        violations.push("Missing Full RELRO (requires PT_GNU_RELRO covering PT_DYNAMIC + BIND_NOW).".into());
    }
    if decoy_sht_dynamic {
        violations.push("Decoy SHT_DYNAMIC sets BIND_NOW missing from authoritative PT_DYNAMIC.".into());
    }
    if has_rpath {
        violations.push("DT_RPATH or DT_RUNPATH present (shared-library hijack risk).".into());
    }
    if has_audit {
        violations.push("DT_AUDIT or DT_DEPAUDIT linker audit library hijack present.".into());
    }
    if !forbidden_imports.is_empty() {
        violations.push(format!("Forbidden dynamic imports: {}", forbidden_imports.join(", ")));
    }
    if forbid_raw_syscalls
        && (opcodes.raw_syscall > 0 || opcodes.raw_int80 > 0 || opcodes.raw_sysenter > 0)
    {
        violations.push(format!(
            "Raw kernel trap opcodes in executable segments (syscall={}, int80={}, sysenter={}).",
            opcodes.raw_syscall, opcodes.raw_int80, opcodes.raw_sysenter
        ));
    }
    if require_cet && (e_machine != 62 || !(cet_ibt && cet_shstk) || opcodes.endbr64_count == 0) {
        violations.push(format!(
            "Missing Intel CET hardware CFI protection (arch={}, cetIbt={}, cetShstk={}, endbr64={}).",
            arch, cet_ibt, cet_shstk, opcodes.endbr64_count
        ));
    }

    Ok(ElfAudit {
        passed: violations.is_empty(),
        arch,
        pie,
        nx_stack,
        wx_clean,
        has_relro,
        bind_now,
        full_relro,
        has_rpath,
        cet_ibt,
        cet_shstk,
        endbr64_count: opcodes.endbr64_count,
        rop_gadget_density_per_kb,
        forbidden_imports,
        raw_syscall_opcodes: opcodes.raw_syscall,
        raw_int80_opcodes: opcodes.raw_int80,
        raw_sysenter_opcodes: opcodes.raw_sysenter,
        trap_bytes_in_operands: opcodes.trap_bytes_in_operands,
        section_count: shdrs.len(),
        binary_sha256: sha256_hex(bytes),
        section_merkle_root: compute_merkle_root(&merkle_leaves),
        violations,
    })
}

fn print_audit_json(a: &ElfAudit) {
    let imp: Vec<String> = a.forbidden_imports.iter().map(|s| format!("\"{}\"", json_escape(s))).collect();
    let viol: Vec<String> = a.violations.iter().map(|s| format!("\"{}\"", json_escape(s))).collect();
    println!(
        "{{\"schema\":\"elf64-verify-1\",\"PASS\":{},\"arch\":\"{}\",\"pie\":{},\"nxStack\":{},\"wxClean\":{},\"hasRelro\":{},\"bindNow\":{},\"fullRelro\":{},\"hasRpath\":{},\"cetIbt\":{},\"cetShstk\":{},\"endbr64Count\":{},\"ropGadgetDensityPerKb\":{},\"forbiddenImports\":[{}],\"rawSyscallOpcodes\":{},\"rawInt80Opcodes\":{},\"rawSysenterOpcodes\":{},\"trapBytesInOperands\":{},\"sectionCount\":{},\"binarySha256\":\"{}\",\"sectionMerkleRoot\":\"{}\",\"violations\":[{}]}}",
        a.passed,
        json_escape(&a.arch),
        a.pie,
        a.nx_stack,
        a.wx_clean,
        a.has_relro,
        a.bind_now,
        a.full_relro,
        a.has_rpath,
        a.cet_ibt,
        a.cet_shstk,
        a.endbr64_count,
        a.rop_gadget_density_per_kb,
        imp.join(","),
        a.raw_syscall_opcodes,
        a.raw_int80_opcodes,
        a.raw_sysenter_opcodes,
        a.trap_bytes_in_operands,
        a.section_count,
        a.binary_sha256,
        a.section_merkle_root,
        viol.join(",")
    );
}

// ============================================================================
// Synthetic ELF64 Generator for Built-in 9-Case Adversarial Self-Test
// ============================================================================

fn build_synthetic_elf(
    e_type: u16,
    stack_flags: u32,
    load_flags: u32,
    include_relro: bool,
    include_bind_now: bool,
    include_rpath: bool,
    import_sym: Option<&str>,
    text_bytes: &[u8],
    strip_sections: bool,
) -> Vec<u8> {
    let mut buf = vec![0u8; 64];
    buf[0..4].copy_from_slice(b"\x7fELF");
    buf[4] = 2; // ELF64
    buf[5] = 1; // LE
    buf[6] = 1; // EV_CURRENT
    buf[16..18].copy_from_slice(&e_type.to_le_bytes());
    buf[18..20].copy_from_slice(&62u16.to_le_bytes()); // x86_64
    buf[20..24].copy_from_slice(&1u32.to_le_bytes());
    buf[52..54].copy_from_slice(&64u16.to_le_bytes());
    buf[54..56].copy_from_slice(&56u16.to_le_bytes());
    buf[58..60].copy_from_slice(&64u16.to_le_bytes());

    let ph_count: usize = if include_relro { 4 } else { 3 };
    let phoff = buf.len() as u64;
    buf.resize(buf.len() + ph_count * 56, 0);

    // Payloads: .shstrtab, .text, .dynamic, .dynstr, .dynsym
    let shstrtab = b"\0.shstrtab\0.text\0.dynamic\0.dynstr\0.dynsym\0";
    let shstr_off = buf.len();
    buf.extend_from_slice(shstrtab);

    let text_off = buf.len();
    buf.extend_from_slice(text_bytes);

    let dyn_off = buf.len();
    let mut dyn_bytes = Vec::new();
    if include_bind_now {
        dyn_bytes.extend_from_slice(&24u64.to_le_bytes());
        dyn_bytes.extend_from_slice(&0u64.to_le_bytes());
    }
    if include_rpath {
        dyn_bytes.extend_from_slice(&29u64.to_le_bytes());
        dyn_bytes.extend_from_slice(&1u64.to_le_bytes());
    }
    dyn_bytes.extend_from_slice(&0u64.to_le_bytes());
    dyn_bytes.extend_from_slice(&0u64.to_le_bytes());
    buf.extend_from_slice(&dyn_bytes);

    let dynstr_off = buf.len();
    let mut dynstr_bytes = vec![0u8];
    if let Some(sym) = import_sym {
        dynstr_bytes.extend_from_slice(sym.as_bytes());
        dynstr_bytes.push(0);
    }
    buf.extend_from_slice(&dynstr_bytes);

    let dynsym_off = buf.len();
    let mut dynsym_bytes = vec![0u8; 24]; // STN_UNDEF
    if import_sym.is_some() {
        let mut sym_ent = [0u8; 24];
        sym_ent[0..4].copy_from_slice(&1u32.to_le_bytes()); // st_name = 1
        sym_ent[6..8].copy_from_slice(&0u16.to_le_bytes()); // SHN_UNDEF
        dynsym_bytes.extend_from_slice(&sym_ent);
    }
    buf.extend_from_slice(&dynsym_bytes);

    // Write authoritative Program Headers with real p_offset, p_filesz, and p_memsz
    let write_phdr = |out: &mut [u8], idx: usize, pt: u32, pf: u32, poff: usize, pfsz: usize, pmsz: usize| {
        let base = 64 + idx * 56;
        out[base..base + 4].copy_from_slice(&pt.to_le_bytes());
        out[base + 4..base + 8].copy_from_slice(&pf.to_le_bytes());
        out[base + 8..base + 16].copy_from_slice(&(poff as u64).to_le_bytes());
        out[base + 32..base + 40].copy_from_slice(&(pfsz as u64).to_le_bytes());
        out[base + 40..base + 48].copy_from_slice(&(pmsz as u64).to_le_bytes());
    };
    write_phdr(&mut buf, 0, 1, load_flags, text_off, text_bytes.len(), text_bytes.len());
    write_phdr(&mut buf, 1, 2, 6, dyn_off, dyn_bytes.len(), dyn_bytes.len());
    write_phdr(&mut buf, 2, 0x6474e551, stack_flags, 0, 0, 0);
    if include_relro {
        write_phdr(&mut buf, 3, 0x6474e552, 4, dyn_off, dyn_bytes.len(), dyn_bytes.len().max(64));
    }
    buf[32..40].copy_from_slice(&phoff.to_le_bytes());
    buf[56..58].copy_from_slice(&(ph_count as u16).to_le_bytes());

    if !strip_sections {
        let shoff = buf.len() as u64;
        let push_shdr = |out: &mut Vec<u8>, name: u32, ty: u32, flags: u64, off: usize, sz: usize, link: u32, ent: u64| {
            let mut sh = [0u8; 64];
            sh[0..4].copy_from_slice(&name.to_le_bytes());
            sh[4..8].copy_from_slice(&ty.to_le_bytes());
            sh[8..16].copy_from_slice(&flags.to_le_bytes());
            sh[24..32].copy_from_slice(&(off as u64).to_le_bytes());
            sh[32..40].copy_from_slice(&(sz as u64).to_le_bytes());
            sh[40..44].copy_from_slice(&link.to_le_bytes());
            sh[56..64].copy_from_slice(&ent.to_le_bytes());
            out.extend_from_slice(&sh);
        };
        push_shdr(&mut buf, 0, 0, 0, 0, 0, 0, 0);
        push_shdr(&mut buf, 1, 3, 0, shstr_off, shstrtab.len(), 0, 0);
        push_shdr(&mut buf, 11, 1, 0x6, text_off, text_bytes.len(), 0, 0);
        push_shdr(&mut buf, 17, 6, 0x3, dyn_off, dyn_bytes.len(), 4, 16);
        push_shdr(&mut buf, 26, 3, 0x2, dynstr_off, dynstr_bytes.len(), 0, 0);
        push_shdr(&mut buf, 34, 11, 0x2, dynsym_off, dynsym_bytes.len(), 4, 24);

        buf[40..48].copy_from_slice(&shoff.to_le_bytes());
        buf[60..62].copy_from_slice(&6u16.to_le_bytes());
        buf[62..64].copy_from_slice(&1u16.to_le_bytes()); // e_shstrndx = 1
    }
    buf
}

fn run_self_test() -> Result<(), String> {
    if sha256_hex(b"abc") != "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" {
        return Err("SHA-256 KAT failed".into());
    }
    let cases: Vec<(&str, bool, bool, Vec<u8>)> = vec![
        ("clean_hardened_elf64", true, true, build_synthetic_elf(3, 6, 5, true, true, false, Some("strlen"), &[0xf3, 0x0f, 0x1e, 0xfa, 0xc3], false)),
        ("exec_stack_violation", false, false, build_synthetic_elf(3, 7, 5, true, true, false, None, &[0xc3], false)),
        ("wx_segment_violation", false, false, build_synthetic_elf(3, 6, 7, true, true, false, None, &[0xc3], false)),
        ("non_pie_et_exec", false, false, build_synthetic_elf(2, 6, 5, true, true, false, None, &[0xc3], false)),
        ("rpath_hijack_and_no_relro", false, false, build_synthetic_elf(3, 6, 5, false, false, true, None, &[0xc3], false)),
        ("forbidden_system_and_raw_syscall", false, true, build_synthetic_elf(3, 6, 5, true, true, false, Some("system"), &[0x0f, 0x05, 0xc3], false)),
        ("stripped_e_shnum_zero_rpath_and_syscall", false, true, build_synthetic_elf(3, 6, 5, true, false, true, None, &[0x0f, 0x05, 0xc3], true)),
        ("call_whose_address_looks_like_sysenter", true, true, build_synthetic_elf(3, 6, 5, true, true, false, None, &[0xe8, 0x0f, 0x34, 0x00, 0x00, 0xc3], false)),
        ("sysenter_after_a_call", false, true, build_synthetic_elf(3, 6, 5, true, true, false, None, &[0xe8, 0x0f, 0x34, 0x00, 0x00, 0x0f, 0x34, 0xc3], false)),
    ];
    let (mut tp, mut tn, mut fp, mut fn_cnt) = (0usize, 0usize, 0usize, 0usize);
    for (name, expected_pass, forbid_sys, elf) in &cases {
        let audit = audit_elf64(elf, *forbid_sys, false)?;
        let ok = audit.passed == *expected_pass;
        if *expected_pass {
            if ok { tn += 1; } else { fp += 1; }
        } else if ok { tp += 1; } else { fn_cnt += 1; }
        if !ok {
            return Err(format!("self-test FAIL on {}: expected {}, got {:?}", name, expected_pass, audit));
        }
    }
    println!(
        "{{\"verifier\":\"binary-verifier-rs\",\"zero_external_crates\":true,\"sha256_kat\":\"PASS\",\"total\":{},\"tp\":{},\"tn\":{},\"fp\":{},\"fn\":{},\"PASS\":true}}",
        cases.len(), tp, tn, fp, fn_cnt
    );
    Ok(())
}

fn run_cli(args: &[String]) -> Result<(), String> {
    match args[1].as_str() {
        "--self-test" => run_self_test(),
        "--audit" => {
            if args.len() < 3 {
                Err("expected: --audit <elf_path>".into())
            } else {
                let forbid_sys = args.iter().any(|a| a == "--forbid-raw-syscalls");
                let require_cet = args.iter().any(|a| a == "--require-cet");
                let bytes = fs::read(&args[2]).map_err(|e| format!("cannot read {}: {}", args[2], e))?;
                let audit = audit_elf64(&bytes, forbid_sys, require_cet)?;
                print_audit_json(&audit);
                if audit.passed { Ok(()) } else { Err("ELF64 verification failed".into()) }
            }
        }
        other => Err(format!("unknown flag: {}", other)),
    }
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() < 2 {
        eprintln!("Usage:\n  binary-verifier-rs --self-test\n  binary-verifier-rs --audit <elf_path> [--forbid-raw-syscalls] [--require-cet]");
        process::exit(2);
    }
    if let Err(e) = run_cli(&args) {
        eprintln!("binary-verifier-rs ERROR: {}", e);
        process::exit(1);
    }
}
