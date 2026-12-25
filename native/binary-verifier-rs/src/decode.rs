//! How long an x86-64 instruction is, and whether bytes that look like a kernel trap are one.
//!
//! `0f 34` is `sysenter`, but the same two bytes are also part of `call +0x340f` (`e8 0f 34 00 00`).
//! A compiler puts such an address into a program at random, so a plain byte search raises a false
//! alarm for some builds. Only an instruction that begins at those bytes is a trap.

/// An instruction has at most 15 bytes, so one of 15 neighbouring starts is a true boundary.
const LONGEST: usize = 15;
/// Decoding from a wrong start falls into step with the true instructions well within this.
const RUN_UP: usize = 128;

struct Prefixes {
    len: usize,
    operand16: bool,
    address32: bool,
    wide: bool,
}

fn prefixes(b: &[u8]) -> Prefixes {
    let mut p = Prefixes { len: 0, operand16: false, address32: false, wide: false };
    while let Some(&byte) = b.get(p.len) {
        match byte {
            0x66 => p.operand16 = true,
            0x67 => p.address32 = true,
            0x26 | 0x2e | 0x36 | 0x3e | 0x64 | 0x65 | 0xf0 | 0xf2 | 0xf3 => {}
            0x40..=0x4f => {
                // REX counts only right before the opcode.
                if !matches!(b.get(p.len + 1), Some(0x26 | 0x2e | 0x36 | 0x3e | 0x40..=0x4f | 0x64..=0x67 | 0xf0 | 0xf2 | 0xf3)) {
                    p.wide = byte & 8 != 0;
                }
            }
            _ => break,
        }
        p.len += 1;
    }
    p
}

/// The bytes of ModRM, SIB and displacement, from the ModRM byte on.
fn modrm_len(b: &[u8]) -> Option<usize> {
    let modrm = *b.first()?;
    let (mode, rm) = (modrm >> 6, modrm & 7);
    if mode == 3 {
        return Some(1);
    }
    let sib = if rm == 4 { Some(*b.get(1)?) } else { None };
    let base = sib.map_or(rm, |s| s & 7);
    let displacement = match mode {
        1 => 1,
        2 => 4,
        _ if base == 5 => 4,
        _ => 0,
    };
    Some(1 + usize::from(sib.is_some()) + displacement)
}

/// What follows the opcode: whether a ModRM byte, and how many bytes of a constant.
type Operands = (bool, usize);

fn one_byte(op: u8, next: Option<u8>, p: &Prefixes) -> Option<Operands> {
    let full = if p.operand16 { 2 } else { 4 };
    let reg = (next.unwrap_or(0) >> 3) & 7;
    Some(match op {
        0x00..=0x3f => match op & 7 {
            0..=3 => (true, 0),
            4 => (false, 1),
            5 => (false, full),
            _ => return None,
        },
        0x63 | 0x84..=0x8f | 0xd0..=0xd3 | 0xd8..=0xdf | 0xfe | 0xff => (true, 0),
        0x68 | 0xa9 => (false, full),
        0x69 | 0x81 | 0xc7 => (true, full),
        0x6a | 0x70..=0x7f | 0xa8 | 0xb0..=0xb7 | 0xcd | 0xe0..=0xe7 | 0xeb => (false, 1),
        0x6b | 0x80 | 0x83 | 0xc0 | 0xc1 | 0xc6 => (true, 1),
        0xa0..=0xa3 => (false, if p.address32 { 4 } else { 8 }),
        0xb8..=0xbf => (false, if p.wide { 8 } else { full }),
        0xc2 | 0xca => (false, 2),
        0xc8 => (false, 3),
        0xe8 | 0xe9 => (false, 4),
        0xf6 => (true, usize::from(reg < 2)),
        0xf7 => (true, if reg < 2 { full } else { 0 }),
        0x60..=0x62 | 0x82 | 0x9a | 0xc4 | 0xc5 | 0xce | 0xd4..=0xd6 | 0xea => return None,
        _ => (false, 0),
    })
}

fn two_byte(op: u8) -> Option<Operands> {
    Some(match op {
        0x05..=0x09 | 0x0b | 0x0e | 0x30..=0x35 | 0x37 | 0x77 | 0xa0..=0xa2 | 0xa8..=0xaa | 0xc8..=0xcf => (false, 0),
        0x80..=0x8f => (false, 4),
        0x70..=0x73 | 0xa4 | 0xac | 0xba | 0xc2 | 0xc4..=0xc6 => (true, 1),
        0x04 | 0x0a | 0x0c | 0x0f | 0x24..=0x27 | 0x36 | 0x39 | 0x3b..=0x3f | 0xa6 | 0xa7 => return None,
        _ => (true, 0),
    })
}

/// VEX and EVEX instructions: the opcode map is in the prefix, and all but `vzeroupper` have ModRM.
fn vector(b: &[u8]) -> Option<usize> {
    let (head, map) = match b[0] {
        0xc5 => (2, 1),
        0xc4 => (3, b.get(1)? & 0x1f),
        _ => (4, b.get(1)? & 0x07),
    };
    let op = *b.get(head)?;
    let constant = match map {
        1 if op == 0x77 && b[0] != 0x62 => return Some(head + 1),
        1 => two_byte(op)?.1.min(1),
        2 | 5 | 6 => 0,
        3 => 1,
        _ => return None,
    };
    Some(head + 1 + modrm_len(b.get(head + 1..)?)? + constant)
}

/// The length of the instruction at the start of `b`; `None` when it is none that this knows.
pub fn instruction_len(b: &[u8]) -> Option<usize> {
    let p = prefixes(b);
    let rest = b.get(p.len..)?;
    let op = *rest.first()?;
    let len = if matches!(op, 0xc4 | 0xc5 | 0x62) {
        p.len + vector(rest)?
    } else {
        let (head, (modrm, constant)) = match (op, rest.get(1)) {
            (0x0f, Some(0x38)) => (3, (true, 0)),
            (0x0f, Some(0x3a)) => (3, (true, 1)),
            (0x0f, Some(&second)) => (2, two_byte(second)?),
            (0x0f, None) => return None,
            (_, next) => (1, one_byte(op, next.copied(), &p)?),
        };
        let address = if modrm { modrm_len(rest.get(head..)?)? } else { 0 };
        p.len + head + address + constant
    };
    (len <= LONGEST && len <= b.len()).then_some(len)
}

/// Whether the instructions from `start` on step over `at` without one beginning there. `None` when
/// they lead to bytes that are no instruction.
fn steps_over(code: &[u8], start: usize, at: usize) -> Option<bool> {
    let mut pos = start;
    while pos < at {
        let len = instruction_len(&code[pos..])?;
        // `f3 0f 05` is a trap too: its prefix is not where the opcode begins.
        let opcode = pos + prefixes(&code[pos..]).len;
        if opcode == at {
            return Some(false);
        }
        pos += len;
    }
    Some(pos != at)
}

/// Whether an instruction may begin at `at`. In doubt it may.
pub fn may_begin(code: &[u8], at: usize) -> bool {
    let last = at.saturating_sub(RUN_UP);
    let first = last.saturating_sub(LONGEST - 1);
    let mut proven = false;
    for start in first..=last {
        match steps_over(code, start, at) {
            Some(false) => return true,
            Some(true) => proven = true,
            None => {}
        }
    }
    !proven
}

#[cfg(test)]
mod tests {
    use super::*;

    fn lens(code: &[u8]) -> Vec<usize> {
        let (mut pos, mut out) = (0, Vec::new());
        while pos < code.len() {
            let len = instruction_len(&code[pos..]).expect("an instruction");
            out.push(len);
            pos += len;
        }
        out
    }

    #[test]
    fn knows_where_instructions_end() {
        // push rbp; mov rbp,rsp; movabs rax,imm64; mov word [rax],imm16; lea rdi,[rip+x]; ret
        let plain = [
            &[0x55][..],
            &[0x48, 0x89, 0xe5],
            &[0x48, 0xb8, 1, 2, 3, 4, 5, 6, 7, 8],
            &[0x66, 0xc7, 0x00, 1, 2],
            &[0x48, 0x8d, 0x3d, 1, 2, 3, 4],
            &[0xc3],
        ];
        assert_eq!(lens(&plain.concat()), [1, 3, 10, 5, 7, 1]);
        // vzeroupper; vpshufd ymm,ymm,imm8; EVEX vmovdqu64 zmm,[rsp+disp8]; pshufb; palignr
        let vector = [
            &[0xc5, 0xf8, 0x77][..],
            &[0xc5, 0xfd, 0x70, 0xc0, 0x4e],
            &[0x62, 0xf1, 0xfe, 0x48, 0x6f, 0x44, 0x24, 0x01],
            &[0x66, 0x0f, 0x38, 0x00, 0xc1],
            &[0x66, 0x0f, 0x3a, 0x0f, 0xc1, 0x08],
        ];
        assert_eq!(lens(&vector.concat()), [3, 5, 8, 5, 6]);
    }

    #[test]
    fn tells_a_trap_from_an_address() {
        let mut code = vec![0x90; 200];
        code.extend([0xe8, 0x0f, 0x34, 0x00, 0x00, 0x0f, 0x34, 0xf3, 0x0f, 0x05, 0xc3]);
        assert!(!may_begin(&code, 201));
        assert!(may_begin(&code, 205));
        assert!(may_begin(&code, 208));
    }

    #[test]
    fn counts_what_it_cannot_decode() {
        // 0x06 is no 64-bit instruction, so nothing proves what comes after it.
        let mut code = vec![0x06; 200];
        code.extend([0x0f, 0x34]);
        assert!(may_begin(&code, 200));
    }
}
