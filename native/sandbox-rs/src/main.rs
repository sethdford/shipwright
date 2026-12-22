//! Zero-crate Rust Linux Kernel `seccomp-bpf` + Landlock Machine-Code Sandbox
//! (Shipwright v14.0 Pillar 5, ADR-0039).
//!
//! Installs real x86-64 cBPF bytecode directly into the Linux kernel via `prctl(PR_SET_NO_NEW_PRIVS)`
//! and `seccomp(SECCOMP_SET_MODE_FILTER)` before `execvp`:
//!  - Enforces `AUDIT_ARCH_X86_64` (0xc000003e) — kills wrong-ABI / 32-bit `int 0x80` attempts
//!  - Blocks `SYS_socket` (41) for `AF_INET` (2), `AF_INET6` (10), `AF_PACKET` (17) with `EPERM`
//!  - Unconditionally blocks `ptrace` (101), `mount` (165), `umount2` (166), `init_module` (175),
//!    `delete_module` (176), `kexec_load` (246), `process_vm_readv` (310), `process_vm_writev` (311),
//!    `finit_module` (313), `bpf` (321), `userfaultfd` (323), `io_uring_setup` (425)
//!  - Refuses device nodes, FIFOs and Unix sockets through Landlock, where the kernel has it
//!  - Scrubs `GH_TOKEN` / `GITHUB_TOKEN` (F9) before child exec
//!  - `--dump-bpf` exports the exact `struct sock_filter[]` bytecode for Z3 `QF_BV` formal proof

use std::env;
use std::ffi::CString;
use std::fs;
use std::os::fd::AsRawFd;
use std::os::raw::{c_char, c_int, c_long, c_ulong, c_void};
use std::path::Path;
use std::process::{self, Command};

// Linux x86-64 ABI & cBPF opcodes
const AUDIT_ARCH_X86_64: u32 = 0xc000_003e;
const OFFSET_NR: u32 = 0;
const OFFSET_ARCH: u32 = 4;
const OFFSET_ARG0_LO: u32 = 16;

const BPF_LD: u16 = 0x00;
const BPF_W: u16 = 0x00;
const BPF_ABS: u16 = 0x20;
const BPF_JMP: u16 = 0x05;
const BPF_JEQ: u16 = 0x10;
const BPF_JGE: u16 = 0x30;
const BPF_K: u16 = 0x00;
const BPF_RET: u16 = 0x06;

const X32_SYSCALL_BIT: u32 = 0x4000_0000;
const SECCOMP_RET_KILL_PROCESS: u32 = 0x8000_0000;
const SECCOMP_RET_ERRNO_EPERM: u32 = 0x0005_0001; // SECCOMP_RET_ERRNO | EPERM (1)
const SECCOMP_RET_ALLOW: u32 = 0x7fff_0000;

const PR_SET_NO_NEW_PRIVS: c_int = 38;
const PR_SET_SECCOMP: c_int = 22;
const SECCOMP_MODE_FILTER: c_ulong = 2;

const SYS_SECCOMP: c_long = 317;
const SECCOMP_SET_MODE_FILTER: c_ulong = 1;
const SYS_LANDLOCK_CREATE_RULESET: c_long = 444;
const SYS_LANDLOCK_RESTRICT_SELF: c_long = 446;
const LANDLOCK_CREATE_RULESET_VERSION: u32 = 1;
const SYS_LANDLOCK_ADD_RULE: c_long = 445;
const LANDLOCK_RULE_PATH_BENEATH: c_int = 1;
// Access bits from <linux/landlock.h>. Creating device nodes, sockets and FIFOs is refused everywhere;
// regular files and directories stay ordinary work for the command.
const LANDLOCK_ACCESS_FS_MAKE_CHAR: u64 = 1 << 6;
const LANDLOCK_ACCESS_FS_MAKE_SOCK: u64 = 1 << 9;
const LANDLOCK_ACCESS_FS_MAKE_FIFO: u64 = 1 << 10;
const LANDLOCK_ACCESS_FS_MAKE_BLOCK: u64 = 1 << 11;
const LANDLOCK_RESTRICT_DANGEROUS_FS: u64 = LANDLOCK_ACCESS_FS_MAKE_CHAR
    | LANDLOCK_ACCESS_FS_MAKE_SOCK
    | LANDLOCK_ACCESS_FS_MAKE_FIFO
    | LANDLOCK_ACCESS_FS_MAKE_BLOCK;
// Any ruleset forbids renames and links between directories unless a rule grants this (ABI >= 2).
const LANDLOCK_ACCESS_FS_REFER: u64 = 1 << 13;

const SYS_MKNOD: c_long = 133;
const S_IFIFO_0600: c_int = 0o010600;
const EACCES: i32 = 13;

const SYS_SOCKET: u32 = 41;
const AF_INET: u32 = 2;
const AF_INET6: u32 = 10;
const BLOCKED_SOCKET_DOMAINS: &[u32] = &[
    2,  // AF_INET
    10, // AF_INET6
    16, // AF_NETLINK
    17, // AF_PACKET
    38, // AF_ALG
    40, // AF_VSOCK
    44, // AF_XDP
];

const FORBIDDEN_SYSCALLS: &[u32] = &[
    101, // ptrace
    155, // pivot_root
    161, // chroot
    165, // mount
    166, // umount2
    175, // init_module
    176, // delete_module
    246, // kexec_load
    250, // keyctl
    272, // unshare
    298, // perf_event_open
    304, // open_by_handle_at
    308, // setns
    310, // process_vm_readv
    311, // process_vm_writev
    313, // finit_module
    320, // kexec_file_load
    321, // bpf
    323, // userfaultfd
    425, // io_uring_setup
    426, // io_uring_enter
    427, // io_uring_register
    428, // open_tree
    429, // move_mount
    430, // fsopen
    431, // fsconfig
    432, // fsmount
    433, // fspick
    438, // pidfd_getfd
    442, // mount_setattr
];

const SCRUB_ENV_VARS: &[&str] = &[
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "GH_ENTERPRISE_TOKEN",
    "LD_PRELOAD",
    "LD_LIBRARY_PATH",
    "ANTHROPIC_API_KEY",
    "OPENAI_API_KEY",
];

const SYS_UNSHARE: c_long = 272;
const CLONE_NEWUSER: c_ulong = 0x1000_0000;
const CLONE_NEWNET: c_ulong = 0x4000_0000;
const RLIMIT_FSIZE: c_int = 1;
const RLIMIT_CORE: c_int = 4;
const RLIMIT_NOFILE: c_int = 7;

#[repr(C)]
#[derive(Clone, Copy)]
struct Rlimit {
    rlim_cur: u64,
    rlim_max: u64,
}

#[repr(C)]
#[derive(Clone, Copy, Debug)]
struct SockFilter {
    code: u16,
    jt: u8,
    jf: u8,
    k: u32,
}

#[repr(C)]
struct SockFprog {
    len: u16,
    filter: *const SockFilter,
}

#[repr(C)]
struct LandlockRulesetAttr {
    handled_access_fs: u64,
}

#[repr(C, packed)]
struct LandlockPathBeneathAttr {
    allowed_access: u64,
    parent_fd: c_int,
}

extern "C" {
    fn prctl(option: c_int, arg2: c_ulong, arg3: c_ulong, arg4: c_ulong, arg5: c_ulong) -> c_int;
    fn syscall(num: c_long, ...) -> c_long;
    fn socket(domain: c_int, ty: c_int, protocol: c_int) -> c_int;
    fn close(fd: c_int) -> c_int;
    fn getrlimit(resource: c_int, rlim: *mut Rlimit) -> c_int;
    fn setrlimit(resource: c_int, rlim: *const Rlimit) -> c_int;
    fn execvp(file: *const c_char, argv: *const *const c_char) -> c_int;
    fn __errno_location() -> *mut c_int;
}

fn last_errno() -> i32 {
    unsafe { *__errno_location() }
}

fn bpf_stmt(code: u16, k: u32) -> SockFilter {
    SockFilter { code, jt: 0, jf: 0, k }
}

fn bpf_jump(code: u16, k: u32, jt: u8, jf: u8) -> SockFilter {
    SockFilter { code, jt, jf, k }
}

/// Builds the exact deterministic Linux x86-64 cBPF filter bytecode.
/// Layout:
///  [0] LD arch
///  [1] JEQ AUDIT_ARCH_X86_64 -> [2], else -> kill_idx (KILL_PROCESS)
///  [2] LD nr
///  [3] JGE 0x4000_0000 (__X32_SYSCALL_BIT) -> kill_idx (KILL_PROCESS), else -> [4]
///  [4..4+N-1] for each forbidden nr: JEQ nr -> deny_idx, else next
///  [4+N] JEQ SYS_SOCKET -> socket_check, else -> allow_idx
///  [4+N+1] LD arg0
///  [4+N+2..4+N+2+D-1] for each blocked domain: JEQ dom -> deny_idx
///  [allow_idx] RET SECCOMP_RET_ALLOW
///  [deny_idx]  RET SECCOMP_RET_ERRNO_EPERM
///  [kill_idx]  RET SECCOMP_RET_KILL_PROCESS
fn build_seccomp_bpf() -> Vec<SockFilter> {
    let n = FORBIDDEN_SYSCALLS.len();
    let d = BLOCKED_SOCKET_DOMAINS.len();
    let allow_idx = 4 + n + 2 + d;
    let deny_idx = allow_idx + 1;
    let kill_idx = deny_idx + 1;
    let mut prog = Vec::with_capacity(kill_idx + 1);

    // 0: load seccomp_data.arch
    prog.push(bpf_stmt(BPF_LD | BPF_W | BPF_ABS, OFFSET_ARCH));
    // 1: if arch == AUDIT_ARCH_X86_64 fall through to 2 (jt=0), else jump to kill_idx
    prog.push(bpf_jump(BPF_JMP | BPF_JEQ | BPF_K, AUDIT_ARCH_X86_64, 0, (kill_idx - 2) as u8));
    // 2: load seccomp_data.nr
    prog.push(bpf_stmt(BPF_LD | BPF_W | BPF_ABS, OFFSET_NR));
    // 3: block x32 ABI syscalls (nr >= 0x4000_0000) -> jump to kill_idx
    prog.push(bpf_jump(BPF_JMP | BPF_JGE | BPF_K, X32_SYSCALL_BIT, (kill_idx - 4) as u8, 0));

    // 4..4+n-1: unconditional forbidden syscalls -> jump to deny_idx
    for (i, &nr) in FORBIDDEN_SYSCALLS.iter().enumerate() {
        let cur_pc = 4 + i;
        let jt = (deny_idx - (cur_pc + 1)) as u8;
        prog.push(bpf_jump(BPF_JMP | BPF_JEQ | BPF_K, nr, jt, 0));
    }

    // 4+n: check SYS_SOCKET -> if equal fall through to socket_check (jt=0), else jump to allow_idx
    let sock_branch_pc = 4 + n;
    let jf_to_allow = (allow_idx - (sock_branch_pc + 1)) as u8;
    prog.push(bpf_jump(BPF_JMP | BPF_JEQ | BPF_K, SYS_SOCKET, 0, jf_to_allow));

    // socket_check: load arg0 (domain)
    prog.push(bpf_stmt(BPF_LD | BPF_W | BPF_ABS, OFFSET_ARG0_LO));
    for (j, &fam) in BLOCKED_SOCKET_DOMAINS.iter().enumerate() {
        let cur_pc = sock_branch_pc + 2 + j;
        let jt = (deny_idx - (cur_pc + 1)) as u8;
        prog.push(bpf_jump(BPF_JMP | BPF_JEQ | BPF_K, fam, jt, 0));
    }

    // allow_idx
    prog.push(bpf_stmt(BPF_RET | BPF_K, SECCOMP_RET_ALLOW));
    // deny_idx
    prog.push(bpf_stmt(BPF_RET | BPF_K, SECCOMP_RET_ERRNO_EPERM));
    // kill_idx
    prog.push(bpf_stmt(BPF_RET | BPF_K, SECCOMP_RET_KILL_PROCESS));

    debug_assert_eq!(prog.len(), kill_idx + 1);
    prog
}

fn probe_landlock_abi() -> i64 {
    let ver = unsafe {
        syscall(
            SYS_LANDLOCK_CREATE_RULESET,
            0usize as *const c_void,
            0usize,
            LANDLOCK_CREATE_RULESET_VERSION,
        )
    };
    if ver > 0 { ver as i64 } else { 0 }
}

/// Grants renames and links between directories below `/`; false when the kernel refuses the rule.
fn allow_refer(ruleset: c_int) -> bool {
    let root = match fs::File::open("/") {
        Ok(f) => f,
        Err(_) => return false,
    };
    let rule = LandlockPathBeneathAttr {
        allowed_access: LANDLOCK_ACCESS_FS_REFER,
        parent_fd: root.as_raw_fd(),
    };
    let added = unsafe {
        syscall(
            SYS_LANDLOCK_ADD_RULE,
            ruleset,
            LANDLOCK_RULE_PATH_BENEATH,
            &rule as *const LandlockPathBeneathAttr,
            0u32,
        )
    };
    added == 0
}

fn install_landlock_if_available() -> bool {
    let abi = probe_landlock_abi();
    if abi < 1 {
        return false;
    }
    let refer = if abi >= 2 { LANDLOCK_ACCESS_FS_REFER } else { 0 };
    let attr = LandlockRulesetAttr {
        handled_access_fs: LANDLOCK_RESTRICT_DANGEROUS_FS | refer,
    };
    let fd = unsafe {
        syscall(
            SYS_LANDLOCK_CREATE_RULESET,
            &attr as *const LandlockRulesetAttr,
            std::mem::size_of::<LandlockRulesetAttr>(),
            0u32,
        )
    };
    if fd < 0 {
        return false;
    }
    let ready = refer == 0 || allow_refer(fd as c_int);
    let restricted =
        ready && unsafe { syscall(SYS_LANDLOCK_RESTRICT_SELF, fd as c_int, 0u32) } == 0;
    unsafe {
        close(fd as c_int);
    }
    restricted
}

/// Ordinary file work: create, move to another directory, delete. A sandbox that breaks it is useless.
fn probe_file_work(dir: &Path) -> bool {
    let (a, b) = (dir.join("a"), dir.join("b"));
    fs::create_dir(&a).is_ok()
        && fs::create_dir(&b).is_ok()
        && fs::write(a.join("f"), b"x").is_ok()
        && fs::rename(a.join("f"), b.join("f")).is_ok()
        && fs::remove_file(b.join("f")).is_ok()
}

/// Making a FIFO needs no privilege, so only Landlock can refuse it with EACCES.
fn probe_fifo_refused(dir: &Path) -> bool {
    let path = match CString::new(dir.join("fifo").to_string_lossy().as_bytes()) {
        Ok(p) => p,
        Err(_) => return false,
    };
    let made = unsafe { syscall(SYS_MKNOD, path.as_ptr(), S_IFIFO_0600, 0 as c_long) };
    made < 0 && last_errno() == EACCES
}

fn install_seccomp(prog: &[SockFilter]) -> Result<(), String> {
    let r1 = unsafe { prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) };
    if r1 != 0 {
        return Err(format!("prctl(PR_SET_NO_NEW_PRIVS) failed with errno {}", last_errno()));
    }
    let fprog = SockFprog {
        len: prog.len() as u16,
        filter: prog.as_ptr(),
    };
    let r2 = unsafe {
        syscall(
            SYS_SECCOMP,
            SECCOMP_SET_MODE_FILTER,
            0usize,
            &fprog as *const SockFprog,
        )
    };
    if r2 != 0 {
        // Fallback to prctl(PR_SET_SECCOMP)
        let r3 = unsafe {
            prctl(
                PR_SET_SECCOMP,
                SECCOMP_MODE_FILTER,
                &fprog as *const SockFprog as c_ulong,
                0,
                0,
            )
        };
        if r3 != 0 {
            return Err(format!("seccomp install failed with errno {}", last_errno()));
        }
    }
    Ok(())
}

fn read_proc_status_field(key: &str) -> Option<String> {
    let txt = fs::read_to_string("/proc/self/status").ok()?;
    for line in txt.lines() {
        if let Some(rest) = line.strip_prefix(key) {
            return Some(rest.trim().to_string());
        }
    }
    None
}

fn run_dump_bpf() {
    let prog = build_seccomp_bpf();
    let mut items = Vec::with_capacity(prog.len());
    for (pc, ins) in prog.iter().enumerate() {
        items.push(format!(
            "{{\"pc\":{},\"code\":{},\"jt\":{},\"jf\":{},\"k\":{}}}",
            pc, ins.code, ins.jt, ins.jf, ins.k
        ));
    }
    let forb: Vec<String> = FORBIDDEN_SYSCALLS.iter().map(|n| n.to_string()).collect();
    let doms: Vec<String> = BLOCKED_SOCKET_DOMAINS.iter().map(|d| d.to_string()).collect();
    println!(
        "{{\"schema\":\"seccomp-bpf-dump-1\",\"arch\":\"x86_64\",\"auditArch\":{},\"forbiddenSyscalls\":[{}],\"blockedSocketDomains\":[{}],\"instructions\":[{}]}}",
        AUDIT_ARCH_X86_64,
        forb.join(","),
        doms.join(","),
        items.join(",")
    );
}

fn cap_rlimit(resource: c_int, target: u64) -> Result<(), String> {
    let mut cur = Rlimit { rlim_cur: 0, rlim_max: 0 };
    if unsafe { getrlimit(resource, &mut cur as *mut Rlimit) } != 0 {
        return Err(format!("getrlimit({}) failed with errno {}", resource, last_errno()));
    }
    let capped_max = cur.rlim_max.min(target);
    let capped_cur = cur.rlim_cur.min(capped_max);
    let next = Rlimit { rlim_cur: capped_cur, rlim_max: capped_max };
    if unsafe { setrlimit(resource, &next as *const Rlimit) } != 0 {
        return Err(format!("setrlimit({}) failed with errno {}", resource, last_errno()));
    }
    Ok(())
}

fn enforce_hermetic_rlimits() -> Result<bool, String> {
    cap_rlimit(RLIMIT_CORE, 0)?;
    cap_rlimit(RLIMIT_NOFILE, 1024)?;
    cap_rlimit(RLIMIT_FSIZE, 256 * 1024 * 1024)?;
    let mut check = Rlimit { rlim_cur: 1, rlim_max: 1 };
    let ok = unsafe { getrlimit(RLIMIT_CORE, &mut check as *mut Rlimit) } == 0 && check.rlim_cur == 0;
    Ok(ok)
}

fn try_isolate_namespaces() -> bool {
    // Attempt unprivileged user+net namespace isolation BEFORE installing seccomp-bpf
    unsafe { syscall(SYS_UNSHARE, CLONE_NEWUSER | CLONE_NEWNET) == 0 }
}

fn run_probe_inside_sandbox(hermetic: bool) -> Result<(), String> {
    let landlock_abi = probe_landlock_abi();
    let net_ns_isolated = if hermetic { try_isolate_namespaces() } else { false };
    let rlimits_enforced = enforce_hermetic_rlimits()?;
    let prog = build_seccomp_bpf();
    install_seccomp(&prog)?;
    let landlock_enforced = install_landlock_if_available();

    let seccomp_mode = read_proc_status_field("Seccomp:").unwrap_or_default();
    let no_new_privs = read_proc_status_field("NoNewPrivs:").unwrap_or_default();
    let seccomp_active = seccomp_mode == "2";
    let nnp_active = no_new_privs == "1";

    // Probe 1: AF_INET socket MUST be denied by kernel with EPERM (1)
    let fd_inet = unsafe { socket(AF_INET as c_int, 1 /* SOCK_STREAM */, 0) };
    let errno_inet = if fd_inet < 0 { last_errno() } else { 0 };
    let blocked_af_inet = fd_inet < 0 && errno_inet == 1;

    // Probe 2: AF_INET6 socket MUST be denied by kernel with EPERM (1)
    let fd_inet6 = unsafe { socket(AF_INET6 as c_int, 1 /* SOCK_STREAM */, 0) };
    let errno_inet6 = if fd_inet6 < 0 { last_errno() } else { 0 };
    let blocked_af_inet6 = fd_inet6 < 0 && errno_inet6 == 1;

    // Probe 3: ptrace (101) MUST be denied by kernel with EPERM (1)
    let pt = unsafe { syscall(101, 0usize, 0usize, 0usize, 0usize) };
    let errno_pt = if pt < 0 { last_errno() } else { 0 };
    let blocked_ptrace = pt < 0 && errno_pt == 1;

    // Probe 4: Safe syscall (getpid = 39) MUST still succeed
    let pid = unsafe { syscall(39) };
    let allowed_safe = pid > 0;

    // Probe 5: ordinary file work MUST succeed. Probe 6: with Landlock on, a FIFO MUST be refused.
    let dir = env::temp_dir().join(format!("sandbox-rs-probe-{}", process::id()));
    fs::create_dir(&dir).map_err(|e| format!("probe directory {}: {}", dir.display(), e))?;
    let allowed_file_work = probe_file_work(&dir);
    let blocked_special_files = landlock_enforced && probe_fifo_refused(&dir);
    // The probe leaves only these names; each is removed on its own.
    for name in ["a/f", "b/f", "fifo"] {
        let _ = fs::remove_file(dir.join(name));
    }
    for name in ["a", "b"] {
        let _ = fs::remove_dir(dir.join(name));
    }
    let _ = fs::remove_dir(&dir);

    let pass = seccomp_active
        && nnp_active
        && rlimits_enforced
        && blocked_af_inet
        && blocked_af_inet6
        && blocked_ptrace
        && allowed_safe
        && allowed_file_work
        && (blocked_special_files || !landlock_enforced);
    println!(
        "{{\"verifier\":\"sandbox-rs\",\"zero_external_crates\":true,\"seccompActive\":{},\"noNewPrivs\":{},\"rlimitsEnforced\":{},\"netNamespaceIsolated\":{},\"landlockAbi\":{},\"landlockEnforced\":{},\"blockedAfInet\":{},\"blockedAfInet6\":{},\"blockedPtrace\":{},\"allowedSafeSyscalls\":{},\"allowedFileWork\":{},\"blockedSpecialFiles\":{},\"bpfInstructions\":{},\"PASS\":{}}}",
        seccomp_active,
        nnp_active,
        rlimits_enforced,
        net_ns_isolated,
        landlock_abi,
        landlock_enforced,
        blocked_af_inet,
        blocked_af_inet6,
        blocked_ptrace,
        allowed_safe,
        allowed_file_work,
        blocked_special_files,
        prog.len(),
        pass
    );
    if pass { Ok(()) } else { Err("seccomp-bpf kernel self-test failed".into()) }
}

fn run_self_test(hermetic: bool) -> Result<(), String> {
    let exe = env::current_exe().map_err(|e| e.to_string())?;
    let mut cmd = Command::new(exe);
    cmd.arg(if hermetic { "--internal-probe-hermetic" } else { "--internal-probe" });
    let out = cmd
        .output()
        .map_err(|e| format!("failed to spawn sandbox probe child: {}", e))?;
    print!("{}", String::from_utf8_lossy(&out.stdout));
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        return Err(format!("sandbox probe exited {}: {}", out.status, err.trim()));
    }
    Ok(())
}

fn run_exec(cmd_args: &[String], hermetic: bool) -> Result<(), String> {
    if cmd_args.is_empty() {
        return Err("expected: [--hermetic] --exec -- <cmd> [args...]".into());
    }
    for key in SCRUB_ENV_VARS {
        env::remove_var(key);
    }
    if hermetic {
        let _ = try_isolate_namespaces();
    }
    let _ = enforce_hermetic_rlimits()?;

    let prog = build_seccomp_bpf();
    install_seccomp(&prog)?;
    let _ = install_landlock_if_available();

    let c_args: Vec<CString> = cmd_args
        .iter()
        .map(|s| CString::new(s.as_str()).map_err(|_| "NUL byte in exec argument".to_string()))
        .collect::<Result<Vec<_>, _>>()?;
    let mut ptrs: Vec<*const c_char> = c_args.iter().map(|s| s.as_ptr()).collect();
    ptrs.push(std::ptr::null());
    unsafe {
        execvp(ptrs[0], ptrs.as_ptr());
    }
    Err(format!("execvp '{}' failed with errno {}", cmd_args[0], last_errno()))
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() < 2 {
        eprintln!("Usage:\n  sandbox-rs [--hermetic] --self-test\n  sandbox-rs --dump-bpf\n  sandbox-rs [--hermetic] --exec -- <cmd> [args...]");
        process::exit(2);
    }
    let (hermetic, rest): (bool, &[String]) = if args[1] == "--hermetic" {
        (true, &args[2..])
    } else {
        (false, &args[1..])
    };
    if rest.is_empty() {
        eprintln!("sandbox-rs ERROR: missing subcommand after --hermetic");
        process::exit(2);
    }
    let res = match rest[0].as_str() {
        "--self-test" => run_self_test(hermetic),
        "--internal-probe" => run_probe_inside_sandbox(false),
        "--internal-probe-hermetic" => run_probe_inside_sandbox(true),
        "--dump-bpf" => {
            run_dump_bpf();
            Ok(())
        }
        "--exec" => {
            let start = if rest.get(1).map(|s| s.as_str()) == Some("--") { 2 } else { 1 };
            run_exec(&rest[start..], hermetic)
        }
        other => Err(format!("unknown flag: {}", other)),
    };
    if let Err(e) = res {
        eprintln!("sandbox-rs ERROR: {}", e);
        process::exit(1);
    }
}
