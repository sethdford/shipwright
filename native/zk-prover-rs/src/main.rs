//! Shipwright v18.1 (ADR-0043 Hardened): Zero-Crate Rust secp256k1 Arithmetic Zero-Knowledge
//! Prover & Verifier (Rust TCB Binary #6).
//!
//! Cryptographic properties (zero external crates, pure std):
//!   - Prime-order elliptic curve secp256k1: y^2 = x^3 + 7 (mod p), prime order N, cofactor h = 1
//!     (immune to finite-field NFS and small-subgroup attacks; 128-bit classical security).
//!   - Nothing-up-my-sleeve independent generator H = HashToCurve("shipwright:secp256k1:pedersen:H:v1:").
//!   - OS CSPRNG (/dev/urandom) blinding factors and Schnorr nonces (zero static seeds).
//!   - Full per-commitment 24-bit CDS 1-out-of-2 OR bit-range proofs serialized & verified inside
//!     every `--prove-balance` / `--verify` proof (preventing mod-N negative money minting).
//!   - Standalone `--prove-slo` / `--verify-slo` serialized CDS range proofs.
//!   - Strict recursive-descent JSON parser rejecting duplicate keys, trailing garbage, and
//!     non-canonical scalars (>= N) or off-curve points.

use std::collections::BTreeMap;
use std::env;
use std::fs::{self, File};
use std::io::Read;
use std::process;

const RANGE_BITS: usize = 24;
const MAX_RANGE_VAL: u64 = (1u64 << RANGE_BITS) - 1;

// secp256k1 field prime p = 2^256 - 2^32 - 977 (little-endian 64-bit limbs)
const P: U256 = U256([
    0xFFFF_FFFE_FFFF_FC2F,
    0xFFFF_FFFF_FFFF_FFFF,
    0xFFFF_FFFF_FFFF_FFFF,
    0xFFFF_FFFF_FFFF_FFFF,
]);
// (p + 1) / 4 for square root mod p (since p == 3 mod 4)
const P_PLUS_1_DIV_4: U256 = U256([
    0xFFFF_FFFF_BFFF_FF0C,
    0xFFFF_FFFF_FFFF_FFFF,
    0xFFFF_FFFF_FFFF_FFFF,
    0x3FFF_FFFF_FFFF_FFFF,
]);
// secp256k1 prime group order n (cofactor h = 1)
const N: U256 = U256([
    0xBFD2_5E8C_D036_4141,
    0xBAAE_DCE6_AF48_A03B,
    0xFFFF_FFFF_FFFF_FFFE,
    0xFFFF_FFFF_FFFF_FFFF,
]);
// Standard secp256k1 generator G
const GX: U256 = U256([
    0x59F2_815B_16F8_1798,
    0x029B_FCDB_2DCE_28D9,
    0x55A0_6295_CE87_0B07,
    0x79BE_667E_F9DC_BBAC,
]);
const GY: U256 = U256([
    0x9C47_D08F_FB10_D4B8,
    0xFD17_B448_A685_5419,
    0x5DA4_FBFC_0E11_08A8,
    0x483A_DA77_26A3_C465,
]);

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
struct U256([u64; 4]);

impl U256 {
    const ZERO: Self = Self([0, 0, 0, 0]);
    const ONE: Self = Self([1, 0, 0, 0]);

    fn from_u64(v: u64) -> Self {
        Self([v, 0, 0, 0])
    }

    fn is_zero(&self) -> bool {
        self.0 == [0, 0, 0, 0]
    }

    fn bit(&self, i: usize) -> bool {
        ((self.0[i / 64] >> (i % 64)) & 1) == 1
    }

    fn ge(&self, o: &Self) -> bool {
        for i in (0..4).rev() {
            if self.0[i] != o.0[i] {
                return self.0[i] > o.0[i];
            }
        }
        true
    }

    fn add_carry(self, o: Self) -> (Self, bool) {
        let mut out = [0u64; 4];
        let mut c = 0u128;
        for i in 0..4 {
            let s = (self.0[i] as u128) + (o.0[i] as u128) + c;
            out[i] = s as u64;
            c = s >> 64;
        }
        (Self(out), c != 0)
    }

    fn sub_borrow(self, o: Self) -> (Self, bool) {
        let mut out = [0u64; 4];
        let mut b = 0u128;
        for i in 0..4 {
            let a = self.0[i] as u128;
            let rhs = (o.0[i] as u128) + b;
            if a >= rhs {
                out[i] = (a - rhs) as u64;
                b = 0;
            } else {
                out[i] = ((1u128 << 64) + a - rhs) as u64;
                b = 1;
            }
        }
        (Self(out), b != 0)
    }

    fn add_mod(self, o: Self, m: Self) -> Self {
        let (sum, carry) = self.add_carry(o);
        if carry || sum.ge(&m) {
            sum.sub_borrow(m).0
        } else {
            sum
        }
    }

    fn sub_mod(self, o: Self, m: Self) -> Self {
        let (diff, borrow) = self.sub_borrow(o);
        if borrow {
            diff.add_carry(m).0
        } else {
            diff
        }
    }

    /// Exact 512-bit schoolbook multiply followed by secp256k1 fast reduction (2^256 == 0x1000003D1 mod P).
    fn mul_mod_p(self, o: Self) -> Self {
        let mut t = [0u64; 8];
        for i in 0..4 {
            let mut carry = 0u128;
            for j in 0..4 {
                let prod = (self.0[i] as u128) * (o.0[j] as u128) + (t[i + j] as u128) + carry;
                t[i + j] = prod as u64;
                carry = prod >> 64;
            }
            t[i + 4] = carry as u64;
        }
        const C: u128 = 0x1_0000_03D1;
        let mut acc = [0u64; 5];
        let mut carry = 0u128;
        for i in 0..4 {
            let v = (t[i] as u128) + (t[i + 4] as u128) * C + carry;
            acc[i] = v as u64;
            carry = v >> 64;
        }
        acc[4] = carry as u64;
        let mut res = [0u64; 4];
        let mut c2 = (acc[4] as u128) * C;
        for i in 0..4 {
            let v = (acc[i] as u128) + c2;
            res[i] = v as u64;
            c2 = v >> 64;
        }
        let mut out = U256(res);
        if c2 != 0 {
            let (s, cy) = out.add_carry(U256([(c2 * C) as u64, ((c2 * C) >> 64) as u64, 0, 0]));
            out = if cy || s.ge(&P) { s.sub_borrow(P).0 } else { s };
        }
        while out.ge(&P) {
            out = out.sub_borrow(P).0;
        }
        out
    }

    fn sq_mod_p(self) -> Self {
        self.mul_mod_p(self)
    }

    fn pow_mod_p(mut self, exp: Self) -> Self {
        let mut res = Self::ONE;
        for i in 0..256 {
            if exp.bit(i) {
                res = res.mul_mod_p(self);
            }
            self = self.sq_mod_p();
        }
        res
    }

    fn inv_mod_p(self) -> Self {
        let p_minus_2 = P.sub_borrow(U256::from_u64(2)).0;
        self.pow_mod_p(p_minus_2)
    }

    fn mul_mod_n(self, o: Self) -> Self {
        let mut acc = Self::ZERO;
        let mut base = if self.ge(&N) { self.sub_borrow(N).0 } else { self };
        for i in 0..256 {
            if o.bit(i) {
                acc = acc.add_mod(base, N);
            }
            base = base.add_mod(base, N);
        }
        acc
    }

    fn from_be_bytes_exact(bytes: &[u8; 32]) -> Self {
        let mut limbs = [0u64; 4];
        for i in 0..4 {
            let off = (3 - i) * 8;
            limbs[i] = u64::from_be_bytes([
                bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3],
                bytes[off + 4], bytes[off + 5], bytes[off + 6], bytes[off + 7],
            ]);
        }
        Self(limbs)
    }

    /// Wide 512-bit reduction mod N (zero modular bias: < 2^-256 statistical distance).
    fn from_wide_hash_mod_n(hi: &[u8; 32], lo: &[u8; 32]) -> Self {
        let a = Self::from_be_bytes_exact(hi);
        let b = Self::from_be_bytes_exact(lo);
        // 2^256 mod N = 2^256 - N
        let two256_mod_n = Self::ZERO.sub_borrow(N).0;
        let a_red = if a.ge(&N) { a.sub_borrow(N).0 } else { a };
        let b_red = if b.ge(&N) { b.sub_borrow(N).0 } else { b };
        a_red.mul_mod_n(two256_mod_n).add_mod(b_red, N)
    }

    fn to_hex(&self) -> String {
        let mut out = String::with_capacity(64);
        for i in (0..4).rev() {
            out.push_str(&format!("{:016x}", self.0[i]));
        }
        out
    }

    fn from_strict_hex(s: &str) -> Result<Self, String> {
        if s.len() != 64 || !s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
            return Err("invalid lowercase 64-hex scalar".into());
        }
        let mut limbs = [0u64; 4];
        for i in 0..4 {
            let start = (3 - i) * 16;
            limbs[i] = u64::from_str_radix(&s[start..start + 16], 16)
                .map_err(|_| "invalid hex limb".to_string())?;
        }
        Ok(Self(limbs))
    }
}

/// Affine point on secp256k1 (infinity represented by `inf = true`).
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
struct Point {
    x: U256,
    y: U256,
    inf: bool,
}

/// Jacobian projective point (X : Y : Z) representing affine (X/Z^2, Y/Z^3).
#[derive(Clone, Copy, Debug)]
struct JacPoint {
    x: U256,
    y: U256,
    z: U256,
}

impl JacPoint {
    const INF: Self = Self { x: U256::ONE, y: U256::ONE, z: U256::ZERO };

    fn from_affine(p: Point) -> Self {
        if p.inf {
            Self::INF
        } else {
            Self { x: p.x, y: p.y, z: U256::ONE }
        }
    }

    fn to_affine(self) -> Point {
        if self.z.is_zero() {
            return Point::INF;
        }
        let z_inv = self.z.inv_mod_p();
        let z2 = z_inv.sq_mod_p();
        let z3 = z2.mul_mod_p(z_inv);
        Point { x: self.x.mul_mod_p(z2), y: self.y.mul_mod_p(z3), inf: false }
    }

    /// secp256k1 doubling (a = 0): 3M + 4S.
    fn double(self) -> Self {
        if self.z.is_zero() || self.y.is_zero() {
            return Self::INF;
        }
        let a = self.x.sq_mod_p();
        let b = self.y.sq_mod_p();
        let c = b.sq_mod_p();
        let xb = self.x.add_mod(b, P).sq_mod_p().sub_mod(a, P).sub_mod(c, P);
        let d = xb.add_mod(xb, P);
        let e = a.add_mod(a, P).add_mod(a, P);
        let f = e.sq_mod_p();
        let x3 = f.sub_mod(d.add_mod(d, P), P);
        let c8 = {
            let c2 = c.add_mod(c, P);
            let c4 = c2.add_mod(c2, P);
            c4.add_mod(c4, P)
        };
        let y3 = e.mul_mod_p(d.sub_mod(x3, P)).sub_mod(c8, P);
        let yz = self.y.mul_mod_p(self.z);
        let z3 = yz.add_mod(yz, P);
        Self { x: x3, y: y3, z: z3 }
    }

    fn add(self, o: Self) -> Self {
        if self.z.is_zero() {
            return o;
        }
        if o.z.is_zero() {
            return self;
        }
        let z1z1 = self.z.sq_mod_p();
        let z2z2 = o.z.sq_mod_p();
        let u1 = self.x.mul_mod_p(z2z2);
        let u2 = o.x.mul_mod_p(z1z1);
        let s1 = self.y.mul_mod_p(o.z).mul_mod_p(z2z2);
        let s2 = o.y.mul_mod_p(self.z).mul_mod_p(z1z1);
        if u1 == u2 {
            return if s1 == s2 { self.double() } else { Self::INF };
        }
        let h = u2.sub_mod(u1, P);
        let i = h.add_mod(h, P).sq_mod_p();
        let j = h.mul_mod_p(i);
        let r_half = s2.sub_mod(s1, P);
        let r = r_half.add_mod(r_half, P);
        let v = u1.mul_mod_p(i);
        let x3 = r.sq_mod_p().sub_mod(j, P).sub_mod(v.add_mod(v, P), P);
        let s1j = s1.mul_mod_p(j);
        let y3 = r.mul_mod_p(v.sub_mod(x3, P)).sub_mod(s1j.add_mod(s1j, P), P);
        let z3 = self.z.add_mod(o.z, P).sq_mod_p().sub_mod(z1z1, P).sub_mod(z2z2, P).mul_mod_p(h);
        Self { x: x3, y: y3, z: z3 }
    }

    fn scalar_mul(self, s: U256) -> Self {
        let mut acc = Self::INF;
        let mut cur = self;
        for i in 0..256 {
            if s.bit(i) {
                acc = acc.add(cur);
            }
            cur = cur.double();
        }
        acc
    }
}

impl Point {
    const INF: Self = Self { x: U256::ZERO, y: U256::ZERO, inf: true };
    const G: Self = Self { x: GX, y: GY, inf: false };

    fn neg(self) -> Self {
        if self.inf || self.y.is_zero() {
            self
        } else {
            Self { x: self.x, y: P.sub_borrow(self.y).0, inf: false }
        }
    }

    fn is_on_curve(&self) -> bool {
        if self.inf || self.x.ge(&P) || self.y.ge(&P) {
            return false;
        }
        let lhs = self.y.sq_mod_p();
        let rhs = self.x.sq_mod_p().mul_mod_p(self.x).add_mod(U256::from_u64(7), P);
        lhs == rhs
    }

    fn to_compressed_hex(&self) -> String {
        if self.inf {
            return "00".repeat(33);
        }
        let prefix = if (self.y.0[0] & 1) == 0 { "02" } else { "03" };
        format!("{}{}", prefix, self.x.to_hex())
    }

    fn from_compressed_hex(s: &str) -> Result<Self, String> {
        if s.len() != 66 || !s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')) {
            return Err("invalid 66-hex compressed secp256k1 point".into());
        }
        let odd = match &s[0..2] {
            "02" => false,
            "03" => true,
            _ => return Err("point prefix must be 02 or 03 (infinity rejected)".into()),
        };
        let x = U256::from_strict_hex(&s[2..66])?;
        if x.ge(&P) {
            return Err("point x-coordinate >= P".into());
        }
        let rhs = x.sq_mod_p().mul_mod_p(x).add_mod(U256::from_u64(7), P);
        let mut y = rhs.pow_mod_p(P_PLUS_1_DIV_4);
        if y.sq_mod_p() != rhs {
            return Err("point not on secp256k1 curve".into());
        }
        if ((y.0[0] & 1) == 1) != odd {
            y = P.sub_borrow(y).0;
        }
        let pt = Point { x, y, inf: false };
        if !pt.is_on_curve() {
            return Err("point failed curve equation".into());
        }
        Ok(pt)
    }

    fn add(self, o: Self) -> Self {
        JacPoint::from_affine(self).add(JacPoint::from_affine(o)).to_affine()
    }

    fn sub(self, o: Self) -> Self {
        self.add(o.neg())
    }

    fn mul(self, s: U256) -> Self {
        JacPoint::from_affine(self).scalar_mul(s).to_affine()
    }
}

// ── FIPS 180-4 SHA-256 ──────────────────────────────────────────────────────
const SHA_K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

fn sha256(data: &[u8]) -> [u8; 32] {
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
            let t1 = hh.wrapping_add(s1).wrapping_add(ch).wrapping_add(SHA_K[i]).wrapping_add(w[i]);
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
    let mut out = [0u8; 32];
    for (i, word) in h.iter().enumerate() {
        out[4 * i..4 * i + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

/// Nothing-up-my-sleeve try-and-increment HashToCurve for independent Pedersen generator H.
fn derive_generator_h() -> Point {
    for ctr in 0u32..1024 {
        let mut msg = b"shipwright:secp256k1:pedersen:H:v1:".to_vec();
        msg.extend_from_slice(&ctr.to_be_bytes());
        let h = sha256(&msg);
        let x = U256::from_be_bytes_exact(&h);
        if x.ge(&P) {
            continue;
        }
        let rhs = x.sq_mod_p().mul_mod_p(x).add_mod(U256::from_u64(7), P);
        let y = rhs.pow_mod_p(P_PLUS_1_DIV_4);
        if y.sq_mod_p() == rhs {
            let pt = Point { x, y, inf: false };
            if pt.is_on_curve() && pt != Point::G {
                return pt;
            }
        }
    }
    unreachable!("secp256k1 HashToCurve always succeeds within 1024 tries")
}

/// Unbiased 512-bit Fiat-Shamir scalar hash into [1, N-1].
fn hash_to_scalar(domain: &[u8], payload: &[u8]) -> U256 {
    let mut b0 = Vec::with_capacity(domain.len() + payload.len() + 4);
    b0.extend_from_slice(domain);
    b0.extend_from_slice(b":0:");
    b0.extend_from_slice(payload);
    let mut b1 = Vec::with_capacity(domain.len() + payload.len() + 4);
    b1.extend_from_slice(domain);
    b1.extend_from_slice(b":1:");
    b1.extend_from_slice(payload);
    let s = U256::from_wide_hash_mod_n(&sha256(&b0), &sha256(&b1));
    if s.is_zero() { U256::ONE } else { s }
}

/// Cryptographically secure random scalar in [1, N-1] from OS CSPRNG (/dev/urandom).
fn random_scalar() -> Result<U256, String> {
    let mut f = File::open("/dev/urandom").map_err(|e| format!("CSPRNG open failed: {}", e))?;
    let mut buf = [0u8; 64];
    f.read_exact(&mut buf).map_err(|e| format!("CSPRNG read failed: {}", e))?;
    let hi: [u8; 32] = buf[0..32].try_into().unwrap();
    let lo: [u8; 32] = buf[32..64].try_into().unwrap();
    let s = U256::from_wide_hash_mod_n(&hi, &lo);
    Ok(if s.is_zero() { U256::ONE } else { s })
}

fn pedersen_commit(h_gen: Point, v: U256, r: U256) -> Point {
    Point::G.mul(v).add(h_gen.mul(r))
}

// ── CDS 1-out-of-2 OR Bit Proof & 24-Bit Range Proof ───────────────────────
#[derive(Clone)]
struct BitProof {
    commit: Point,
    a0: Point,
    a1: Point,
    e0: U256,
    e1: U256,
    z0: U256,
    z1: U256,
}

fn bit_challenge(ctx: &[u8], commit: Point, a0: Point, a1: Point) -> U256 {
    let mut t = Vec::new();
    t.extend_from_slice(ctx);
    t.extend_from_slice(commit.to_compressed_hex().as_bytes());
    t.extend_from_slice(a0.to_compressed_hex().as_bytes());
    t.extend_from_slice(a1.to_compressed_hex().as_bytes());
    hash_to_scalar(b"shipwright-secp256k1-cds-bit-v2", &t)
}

fn prove_bit(h_gen: Point, ctx: &[u8], bit: u64, r: U256) -> Result<BitProof, String> {
    let commit = pedersen_commit(h_gen, U256::from_u64(bit), r);
    let k = random_scalar()?;
    let sim_e = random_scalar()?;
    let sim_z = random_scalar()?;
    let c_minus_g = commit.sub(Point::G);
    if bit == 0 {
        let a0 = h_gen.mul(k);
        let a1 = h_gen.mul(sim_z).sub(c_minus_g.mul(sim_e));
        let e = bit_challenge(ctx, commit, a0, a1);
        let e0 = e.sub_mod(sim_e, N);
        let z0 = k.add_mod(e0.mul_mod_n(r), N);
        Ok(BitProof { commit, a0, a1, e0, e1: sim_e, z0, z1: sim_z })
    } else {
        let a1 = h_gen.mul(k);
        let a0 = h_gen.mul(sim_z).sub(commit.mul(sim_e));
        let e = bit_challenge(ctx, commit, a0, a1);
        let e1 = e.sub_mod(sim_e, N);
        let z1 = k.add_mod(e1.mul_mod_n(r), N);
        Ok(BitProof { commit, a0, a1, e0: sim_e, e1, z0: sim_z, z1 })
    }
}

fn verify_bit(h_gen: Point, ctx: &[u8], bp: &BitProof) -> bool {
    if !bp.commit.is_on_curve() || !bp.a0.is_on_curve() || !bp.a1.is_on_curve() {
        return false;
    }
    if bp.e0.ge(&N) || bp.e1.ge(&N) || bp.z0.ge(&N) || bp.z1.ge(&N) {
        return false;
    }
    let e = bit_challenge(ctx, bp.commit, bp.a0, bp.a1);
    if bp.e0.add_mod(bp.e1, N) != e {
        return false;
    }
    let lhs0 = h_gen.mul(bp.z0);
    let rhs0 = bp.a0.add(bp.commit.mul(bp.e0));
    let c_minus_g = bp.commit.sub(Point::G);
    let lhs1 = h_gen.mul(bp.z1);
    let rhs1 = bp.a1.add(c_minus_g.mul(bp.e1));
    lhs0 == rhs0 && lhs1 == rhs1
}

#[derive(Clone)]
struct RangeProof {
    commit: Point,
    bits: Vec<BitProof>,
}

fn prove_range(h_gen: Point, label: &str, value: u64) -> Result<(RangeProof, U256), String> {
    if value > MAX_RANGE_VAL {
        return Err(format!("value {} exceeds {}-bit range max {}", value, RANGE_BITS, MAX_RANGE_VAL));
    }
    let mut bits = Vec::with_capacity(RANGE_BITS);
    let mut total_r = U256::ZERO;
    for b in 0..RANGE_BITS {
        let bit = (value >> b) & 1;
        let rb = random_scalar()?;
        let pow2 = U256::from_u64(1u64 << b);
        total_r = total_r.add_mod(rb.mul_mod_n(pow2), N);
        let ctx = format!("{}:bit:{}", label, b);
        bits.push(prove_bit(h_gen, ctx.as_bytes(), bit, rb)?);
    }
    let commit = pedersen_commit(h_gen, U256::from_u64(value), total_r);
    Ok((RangeProof { commit, bits }, total_r))
}

fn verify_range(h_gen: Point, label: &str, rp: &RangeProof) -> bool {
    if !rp.commit.is_on_curve() || rp.bits.len() != RANGE_BITS {
        return false;
    }
    let mut sum_j = JacPoint::INF;
    for (b, bp) in rp.bits.iter().enumerate() {
        let ctx = format!("{}:bit:{}", label, b);
        if !verify_bit(h_gen, ctx.as_bytes(), bp) {
            return false;
        }
        let scaled = JacPoint::from_affine(bp.commit).scalar_mul(U256::from_u64(1u64 << b));
        sum_j = sum_j.add(scaled);
    }
    sum_j.to_affine() == rp.commit
}

// ── Balance Conservation Proof (secp256k1 Pedersen + 24-bit Range Proofs) ──
struct BalanceProof {
    debits: Vec<RangeProof>,
    credits: Vec<RangeProof>,
    delta: Point,
    t_commit: Point,
    z_resp: U256,
}

fn balance_challenge(debits: &[RangeProof], credits: &[RangeProof], delta: Point, t: Point) -> U256 {
    let mut tr = Vec::new();
    tr.extend_from_slice(b"secp256k1:v2:");
    for rp in debits {
        tr.extend_from_slice(rp.commit.to_compressed_hex().as_bytes());
        tr.push(b',');
    }
    tr.push(b'|');
    for rp in credits {
        tr.extend_from_slice(rp.commit.to_compressed_hex().as_bytes());
        tr.push(b',');
    }
    tr.push(b'|');
    tr.extend_from_slice(delta.to_compressed_hex().as_bytes());
    tr.push(b'|');
    tr.extend_from_slice(t.to_compressed_hex().as_bytes());
    hash_to_scalar(b"shipwright-secp256k1-balance-v2", &tr)
}

fn prove_balance(h_gen: Point, debits_v: &[u64], credits_v: &[u64]) -> Result<BalanceProof, String> {
    if debits_v.is_empty() || credits_v.is_empty() {
        return Err("debits and credits must be non-empty".into());
    }
    let mut debits = Vec::with_capacity(debits_v.len());
    let mut credits = Vec::with_capacity(credits_v.len());
    let mut sum_rd = U256::ZERO;
    let mut sum_rc = U256::ZERO;
    let mut sum_cd = JacPoint::INF;
    let mut sum_cc = JacPoint::INF;
    for (i, &v) in debits_v.iter().enumerate() {
        let (rp, r) = prove_range(h_gen, &format!("d:{}", i), v)?;
        sum_cd = sum_cd.add(JacPoint::from_affine(rp.commit));
        sum_rd = sum_rd.add_mod(r, N);
        debits.push(rp);
    }
    for (i, &v) in credits_v.iter().enumerate() {
        let (rp, r) = prove_range(h_gen, &format!("c:{}", i), v)?;
        sum_cc = sum_cc.add(JacPoint::from_affine(rp.commit));
        sum_rc = sum_rc.add_mod(r, N);
        credits.push(rp);
    }
    let delta = sum_cd.to_affine().sub(sum_cc.to_affine());
    let delta_r = sum_rd.sub_mod(sum_rc, N);
    let k = random_scalar()?;
    let t_commit = h_gen.mul(k);
    let e = balance_challenge(&debits, &credits, delta, t_commit);
    let z_resp = k.add_mod(e.mul_mod_n(delta_r), N);
    Ok(BalanceProof { debits, credits, delta, t_commit, z_resp })
}

fn verify_balance(h_gen: Point, proof: &BalanceProof) -> bool {
    if proof.debits.is_empty() || proof.credits.is_empty() {
        return false;
    }
    if !proof.t_commit.is_on_curve() || proof.z_resp.ge(&N) {
        return false;
    }
    let mut sum_cd = JacPoint::INF;
    for (i, rp) in proof.debits.iter().enumerate() {
        if !verify_range(h_gen, &format!("d:{}", i), rp) {
            return false;
        }
        sum_cd = sum_cd.add(JacPoint::from_affine(rp.commit));
    }
    let mut sum_cc = JacPoint::INF;
    for (i, rp) in proof.credits.iter().enumerate() {
        if !verify_range(h_gen, &format!("c:{}", i), rp) {
            return false;
        }
        sum_cc = sum_cc.add(JacPoint::from_affine(rp.commit));
    }
    let recomputed_delta = sum_cd.to_affine().sub(sum_cc.to_affine());
    if recomputed_delta != proof.delta || (!proof.delta.inf && !proof.delta.is_on_curve()) {
        return false;
    }
    let e = balance_challenge(&proof.debits, &proof.credits, proof.delta, proof.t_commit);
    let lhs = h_gen.mul(proof.z_resp);
    let rhs = proof.t_commit.add(proof.delta.mul(e));
    lhs == rhs
}

// ── Serialized SLO Bound Proof (observed <= limit, both >= 0) ──────────────
struct SloProof {
    limit: u64,
    obs_range: RangeProof,
    slack_range: RangeProof,
    t_commit: Point,
    z_resp: U256,
}

fn slo_challenge(limit: u64, obs_c: Point, slack_c: Point, t: Point) -> U256 {
    let payload = format!(
        "slo:v2:{}|{}|{}|{}",
        limit,
        obs_c.to_compressed_hex(),
        slack_c.to_compressed_hex(),
        t.to_compressed_hex()
    );
    hash_to_scalar(b"shipwright-secp256k1-slo-v2", payload.as_bytes())
}

fn prove_slo(h_gen: Point, observed: u64, limit: u64) -> Result<SloProof, String> {
    if observed > limit {
        return Err(format!("SLO breach: observed {} > limit {}", observed, limit));
    }
    let slack = limit - observed;
    let (obs_range, r_obs) = prove_range(h_gen, "slo:obs", observed)?;
    let (slack_range, r_slack) = prove_range(h_gen, "slo:slack", slack)?;
    let r_sum = r_obs.add_mod(r_slack, N);
    let k = random_scalar()?;
    let t_commit = h_gen.mul(k);
    let e = slo_challenge(limit, obs_range.commit, slack_range.commit, t_commit);
    let z_resp = k.add_mod(e.mul_mod_n(r_sum), N);
    Ok(SloProof { limit, obs_range, slack_range, t_commit, z_resp })
}

fn verify_slo(h_gen: Point, p: &SloProof) -> bool {
    if p.limit > MAX_RANGE_VAL || !p.t_commit.is_on_curve() || p.z_resp.ge(&N) {
        return false;
    }
    if !verify_range(h_gen, "slo:obs", &p.obs_range) || !verify_range(h_gen, "slo:slack", &p.slack_range) {
        return false;
    }
    // Check C_obs + C_slack - limit*G == (r_obs + r_slack)*H via Schnorr PoK
    let diff = p.obs_range.commit.add(p.slack_range.commit).sub(Point::G.mul(U256::from_u64(p.limit)));
    let e = slo_challenge(p.limit, p.obs_range.commit, p.slack_range.commit, p.t_commit);
    h_gen.mul(p.z_resp) == p.t_commit.add(diff.mul(e))
}

// ── Strict Recursive-Descent JSON Parser (zero duplicate keys, zero differentials) ─
#[derive(Debug)]
enum JsonVal {
    Num(u64),
    Str(String),
    Arr(Vec<JsonVal>),
    Obj(BTreeMap<String, JsonVal>),
}

struct JsonParser<'a> {
    b: &'a [u8],
    pos: usize,
}

impl<'a> JsonParser<'a> {
    fn skip_ws(&mut self) {
        while self.pos < self.b.len() && matches!(self.b[self.pos], b' ' | b'\n' | b'\r' | b'\t') {
            self.pos += 1;
        }
    }

    fn parse_str(&mut self) -> Result<String, String> {
        self.skip_ws();
        if self.b.get(self.pos) != Some(&b'"') {
            return Err("expected '\"'".into());
        }
        self.pos += 1;
        let mut s = String::new();
        while self.pos < self.b.len() {
            let c = self.b[self.pos];
            self.pos += 1;
            if c == b'"' {
                return Ok(s);
            }
            if c == b'\\' || c < 0x20 {
                return Err("disallowed escape or control char in JSON string".into());
            }
            s.push(c as char);
        }
        Err("unterminated JSON string".into())
    }

    fn parse_val(&mut self) -> Result<JsonVal, String> {
        self.skip_ws();
        match self.b.get(self.pos) {
            Some(b'"') => Ok(JsonVal::Str(self.parse_str()?)),
            Some(b'[') => {
                self.pos += 1;
                let mut arr = Vec::new();
                self.skip_ws();
                if self.b.get(self.pos) == Some(&b']') {
                    self.pos += 1;
                    return Ok(JsonVal::Arr(arr));
                }
                loop {
                    arr.push(self.parse_val()?);
                    self.skip_ws();
                    match self.b.get(self.pos) {
                        Some(b',') => self.pos += 1,
                        Some(b']') => { self.pos += 1; break; }
                        _ => return Err("expected ',' or ']'".into()),
                    }
                }
                Ok(JsonVal::Arr(arr))
            }
            Some(b'{') => {
                self.pos += 1;
                let mut map = BTreeMap::new();
                self.skip_ws();
                if self.b.get(self.pos) == Some(&b'}') {
                    self.pos += 1;
                    return Ok(JsonVal::Obj(map));
                }
                loop {
                    let k = self.parse_str()?;
                    if map.contains_key(&k) {
                        return Err(format!("duplicate JSON key '{}'", k));
                    }
                    self.skip_ws();
                    if self.b.get(self.pos) != Some(&b':') {
                        return Err("expected ':'".into());
                    }
                    self.pos += 1;
                    let v = self.parse_val()?;
                    map.insert(k, v);
                    self.skip_ws();
                    match self.b.get(self.pos) {
                        Some(b',') => self.pos += 1,
                        Some(b'}') => { self.pos += 1; break; }
                        _ => return Err("expected ',' or '}'".into()),
                    }
                }
                Ok(JsonVal::Obj(map))
            }
            Some(b'0'..=b'9') => {
                let start = self.pos;
                while self.pos < self.b.len() && self.b[self.pos].is_ascii_digit() {
                    self.pos += 1;
                }
                let txt = std::str::from_utf8(&self.b[start..self.pos]).map_err(|_| "utf8")?;
                let n = txt.parse::<u64>().map_err(|_| "u64 overflow".to_string())?;
                Ok(JsonVal::Num(n))
            }
            _ => Err(format!("unexpected JSON byte at {}", self.pos)),
        }
    }
}

fn parse_json(raw: &str) -> Result<JsonVal, String> {
    let mut p = JsonParser { b: raw.as_bytes(), pos: 0 };
    let v = p.parse_val()?;
    p.skip_ws();
    if p.pos != p.b.len() {
        return Err("trailing bytes after JSON value".into());
    }
    Ok(v)
}

fn serialize_bit_proof(bp: &BitProof) -> String {
    format!(
        r#"{{"c":"{}","a0":"{}","a1":"{}","e0":"{}","e1":"{}","z0":"{}","z1":"{}"}}"#,
        bp.commit.to_compressed_hex(),
        bp.a0.to_compressed_hex(),
        bp.a1.to_compressed_hex(),
        bp.e0.to_hex(),
        bp.e1.to_hex(),
        bp.z0.to_hex(),
        bp.z1.to_hex()
    )
}

fn serialize_range_proof(rp: &RangeProof) -> String {
    let bits: Vec<String> = rp.bits.iter().map(serialize_bit_proof).collect();
    format!(r#"{{"commit":"{}","bits":[{}]}}"#, rp.commit.to_compressed_hex(), bits.join(","))
}

fn serialize_balance_proof(p: &BalanceProof) -> String {
    let ds: Vec<String> = p.debits.iter().map(serialize_range_proof).collect();
    let cs: Vec<String> = p.credits.iter().map(serialize_range_proof).collect();
    let d_hex = if p.delta.inf { "00".repeat(33) } else { p.delta.to_compressed_hex() };
    format!(
        r#"{{"schema":"zk-secp256k1-balance-v2","curve":"secp256k1","groupBits":256,"rangeBits":{},"debits":[{}],"credits":[{}],"delta":"{}","tCommit":"{}","zResp":"{}"}}"#,
        RANGE_BITS,
        ds.join(","),
        cs.join(","),
        d_hex,
        p.t_commit.to_compressed_hex(),
        p.z_resp.to_hex()
    )
}

fn serialize_slo_proof(p: &SloProof) -> String {
    format!(
        r#"{{"schema":"zk-secp256k1-slo-v2","curve":"secp256k1","groupBits":256,"rangeBits":{},"limit":{},"obsRange":{},"slackRange":{},"tCommit":"{}","zResp":"{}"}}"#,
        RANGE_BITS,
        p.limit,
        serialize_range_proof(&p.obs_range),
        serialize_range_proof(&p.slack_range),
        p.t_commit.to_compressed_hex(),
        p.z_resp.to_hex()
    )
}

fn get_obj<'a>(v: &'a JsonVal) -> Result<&'a BTreeMap<String, JsonVal>, String> {
    match v { JsonVal::Obj(m) => Ok(m), _ => Err("expected JSON object".into()) }
}
fn get_str<'a>(m: &'a BTreeMap<String, JsonVal>, k: &str) -> Result<&'a str, String> {
    match m.get(k) { Some(JsonVal::Str(s)) => Ok(s.as_str()), _ => Err(format!("missing string '{}'", k)) }
}
fn get_num(m: &BTreeMap<String, JsonVal>, k: &str) -> Result<u64, String> {
    match m.get(k) { Some(JsonVal::Num(n)) => Ok(*n), _ => Err(format!("missing number '{}'", k)) }
}
fn get_arr<'a>(m: &'a BTreeMap<String, JsonVal>, k: &str) -> Result<&'a [JsonVal], String> {
    match m.get(k) { Some(JsonVal::Arr(a)) => Ok(a.as_slice()), _ => Err(format!("missing array '{}'", k)) }
}

fn decode_bit_proof(v: &JsonVal) -> Result<BitProof, String> {
    let m = get_obj(v)?;
    Ok(BitProof {
        commit: Point::from_compressed_hex(get_str(m, "c")?)?,
        a0: Point::from_compressed_hex(get_str(m, "a0")?)?,
        a1: Point::from_compressed_hex(get_str(m, "a1")?)?,
        e0: U256::from_strict_hex(get_str(m, "e0")?)?,
        e1: U256::from_strict_hex(get_str(m, "e1")?)?,
        z0: U256::from_strict_hex(get_str(m, "z0")?)?,
        z1: U256::from_strict_hex(get_str(m, "z1")?)?,
    })
}

fn decode_range_proof(v: &JsonVal) -> Result<RangeProof, String> {
    let m = get_obj(v)?;
    let commit = Point::from_compressed_hex(get_str(m, "commit")?)?;
    let bits_arr = get_arr(m, "bits")?;
    let mut bits = Vec::with_capacity(bits_arr.len());
    for item in bits_arr {
        bits.push(decode_bit_proof(item)?);
    }
    Ok(RangeProof { commit, bits })
}

fn decode_balance_proof(raw: &str) -> Result<BalanceProof, String> {
    let root = parse_json(raw)?;
    let m = get_obj(&root)?;
    if get_str(m, "schema")? != "zk-secp256k1-balance-v2" || get_str(m, "curve")? != "secp256k1" {
        return Err("unsupported proof schema or curve".into());
    }
    if get_num(m, "groupBits")? != 256 || get_num(m, "rangeBits")? != RANGE_BITS as u64 {
        return Err("groupBits/rangeBits mismatch".into());
    }
    let mut debits = Vec::new();
    for item in get_arr(m, "debits")? { debits.push(decode_range_proof(item)?); }
    let mut credits = Vec::new();
    for item in get_arr(m, "credits")? { credits.push(decode_range_proof(item)?); }
    let d_str = get_str(m, "delta")?;
    let delta = if d_str == "00".repeat(33) { Point::INF } else { Point::from_compressed_hex(d_str)? };
    Ok(BalanceProof {
        debits,
        credits,
        delta,
        t_commit: Point::from_compressed_hex(get_str(m, "tCommit")?)?,
        z_resp: U256::from_strict_hex(get_str(m, "zResp")?)?,
    })
}

fn decode_slo_proof(raw: &str) -> Result<SloProof, String> {
    let root = parse_json(raw)?;
    let m = get_obj(&root)?;
    if get_str(m, "schema")? != "zk-secp256k1-slo-v2" || get_str(m, "curve")? != "secp256k1" {
        return Err("unsupported SLO proof schema".into());
    }
    if get_num(m, "groupBits")? != 256 || get_num(m, "rangeBits")? != RANGE_BITS as u64 {
        return Err("groupBits/rangeBits mismatch".into());
    }
    let obs_v = m.get("obsRange").ok_or("missing obsRange")?;
    let slack_v = m.get("slackRange").ok_or("missing slackRange")?;
    Ok(SloProof {
        limit: get_num(m, "limit")?,
        obs_range: decode_range_proof(obs_v)?,
        slack_range: decode_range_proof(slack_v)?,
        t_commit: Point::from_compressed_hex(get_str(m, "tCommit")?)?,
        z_resp: U256::from_strict_hex(get_str(m, "zResp")?)?,
    })
}

fn parse_u64_list(s: &str) -> Result<Vec<u64>, String> {
    let parts: Vec<&str> = s.split(',').collect();
    if parts.is_empty() || s.trim().is_empty() {
        return Err("empty integer list".into());
    }
    let mut out = Vec::with_capacity(parts.len());
    for part in parts {
        let trimmed = part.trim();
        if trimmed.is_empty() || !trimmed.bytes().all(|b| b.is_ascii_digit()) {
            return Err(format!("invalid non-negative integer '{}'", part));
        }
        let val = trimmed.parse::<u64>().map_err(|_| format!("integer overflow '{}'", trimmed))?;
        if val > MAX_RANGE_VAL {
            return Err(format!("value {} exceeds {}-bit range max {}", val, RANGE_BITS, MAX_RANGE_VAL));
        }
        out.push(val);
    }
    Ok(out)
}

fn flag_val(args: &[String], flag: &str) -> Option<String> {
    args.iter().position(|a| a == flag).and_then(|i| args.get(i + 1)).cloned()
}

fn run_self_test(h_gen: Point) -> i32 {
    let curve_ok = Point::G.is_on_curve() && h_gen.is_on_curve() && h_gen != Point::G
        && Point::G.mul(N).inf && h_gen.mul(N).inf;
    let Ok(p_ok) = prove_balance(h_gen, &[1500, 2500, 1000], &[3000, 2000]) else { return 2; };
    let bal_ok = verify_balance(h_gen, &p_ok);
    let ser = serialize_balance_proof(&p_ok);
    let roundtrip_ok = decode_balance_proof(&ser).map(|d| verify_balance(h_gen, &d)).unwrap_or(false);
    let Ok(p_bad) = prove_balance(h_gen, &[1500, 2500], &[3000, 999]) else { return 2; };
    let unbal_rejected = !verify_balance(h_gen, &p_bad);
    let mut tampered = p_ok;
    tampered.z_resp = tampered.z_resp.add_mod(U256::ONE, N);
    let tamper_rejected = !verify_balance(h_gen, &tampered);
    let off_curve_rejected = Point::from_compressed_hex(&format!("02{}", "00".repeat(32))).is_err();
    let Ok(slo_ok_p) = prove_slo(h_gen, 118, 250) else { return 2; };
    let slo_ok = verify_slo(h_gen, &slo_ok_p)
        && decode_slo_proof(&serialize_slo_proof(&slo_ok_p)).map(|d| verify_slo(h_gen, &d)).unwrap_or(false);
    let slo_breach_rejected = prove_slo(h_gen, 310, 250).is_err();
    let pass = curve_ok && bal_ok && roundtrip_ok && unbal_rejected && tamper_rejected
        && off_curve_rejected && slo_ok && slo_breach_rejected;
    println!(
        r#"{{"PASS":{},"curve":"secp256k1","groupBits":256,"rangeBits":{},"csprng":true,"zeroExternalCrates":true,"pedersenBalanceProved":{},"rangeRoundtripProved":{},"unbalancedRejected":{},"tamperRejected":{},"offCurveRejected":{},"cdsBitRangeSloProved":{},"sloBreachRejected":{}}}"#,
        pass, RANGE_BITS, bal_ok, roundtrip_ok, unbal_rejected, tamper_rejected, off_curve_rejected, slo_ok, slo_breach_rejected
    );
    if pass { 0 } else { 2 }
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    let h_gen = derive_generator_h();
    let code = match args.first().map(String::as_str) {
        Some("--self-test") => run_self_test(h_gen),
        Some("--prove-balance") => {
            let ds = flag_val(&args, "--debits").ok_or_else(|| "missing --debits".to_string()).and_then(|s| parse_u64_list(&s));
            let cs = flag_val(&args, "--credits").ok_or_else(|| "missing --credits".to_string()).and_then(|s| parse_u64_list(&s));
            match (ds, cs) {
                (Ok(d), Ok(c)) => match prove_balance(h_gen, &d, &c) {
                    Ok(proof) => {
                        let ok = verify_balance(h_gen, &proof);
                        let json = serialize_balance_proof(&proof);
                        if ok {
                            if let Some(out) = flag_val(&args, "--out") {
                                if let Err(e) = fs::write(&out, &json) {
                                    println!(r#"{{"PASS":false,"error":"write failed: {}"}}"#, e);
                                    process::exit(2);
                                }
                            }
                        }
                        println!(r#"{{"PASS":{},"verified":{},"curve":"secp256k1","groupBits":256,"rangeBits":{},"proof":{}}}"#, ok, ok, RANGE_BITS, json);
                        if ok { 0 } else { 2 }
                    }
                    Err(e) => { println!(r#"{{"PASS":false,"error":"{}"}}"#, e); 2 }
                },
                (Err(e), _) | (_, Err(e)) => { println!(r#"{{"PASS":false,"error":"{}"}}"#, e); 2 }
            }
        }
        Some("--verify") => match args.get(1) {
            Some(path) => match fs::read_to_string(path).map_err(|e| e.to_string()).and_then(|s| decode_balance_proof(&s)) {
                Ok(p) => {
                    let ok = verify_balance(h_gen, &p);
                    println!(r#"{{"PASS":{},"verified":{},"curve":"secp256k1","groupBits":256,"rangeBits":{}}}"#, ok, ok, RANGE_BITS);
                    if ok { 0 } else { 2 }
                }
                Err(e) => { println!(r#"{{"PASS":false,"verified":false,"error":"{}"}}"#, e); 2 }
            },
            None => { println!(r#"{{"PASS":false,"error":"missing proof path"}}"#); 2 }
        },
        Some("--prove-slo") => {
            let obs = flag_val(&args, "--observed").and_then(|s| s.parse::<u64>().ok());
            let lim = flag_val(&args, "--limit").and_then(|s| s.parse::<u64>().ok());
            match (obs, lim) {
                (Some(o), Some(l)) => match prove_slo(h_gen, o, l) {
                    Ok(proof) => {
                        let ok = verify_slo(h_gen, &proof);
                        let json = serialize_slo_proof(&proof);
                        if ok {
                            if let Some(out) = flag_val(&args, "--out") {
                                if let Err(e) = fs::write(&out, &json) {
                                    println!(r#"{{"PASS":false,"error":"write failed: {}"}}"#, e);
                                    process::exit(2);
                                }
                            }
                        }
                        println!(r#"{{"PASS":{},"verified":{},"curve":"secp256k1","proof":{}}}"#, ok, ok, json);
                        if ok { 0 } else { 2 }
                    }
                    Err(e) => { println!(r#"{{"PASS":false,"error":"{}"}}"#, e); 2 }
                },
                _ => { println!(r#"{{"PASS":false,"error":"missing valid --observed and --limit"}}"#); 2 }
            }
        }
        Some("--verify-slo") => match args.get(1) {
            Some(path) => match fs::read_to_string(path).map_err(|e| e.to_string()).and_then(|s| decode_slo_proof(&s)) {
                Ok(p) => {
                    let ok = verify_slo(h_gen, &p);
                    println!(r#"{{"PASS":{},"verified":{},"curve":"secp256k1","limit":{}}}"#, ok, ok, p.limit);
                    if ok { 0 } else { 2 }
                }
                Err(e) => { println!(r#"{{"PASS":false,"verified":false,"error":"{}"}}"#, e); 2 }
            },
            None => { println!(r#"{{"PASS":false,"error":"missing SLO proof path"}}"#); 2 }
        },
        _ => {
            eprintln!("Usage: zk-prover-rs <--self-test | --prove-balance --debits a,b --credits c,d [--out file] | --verify <file> | --prove-slo --observed X --limit L [--out file] | --verify-slo <file>>");
            2
        }
    };
    process::exit(code);
}
