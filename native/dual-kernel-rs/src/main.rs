//! Independent zero-shared-code Rust verifier for Lean 4 `lean4export` wire streams,
//! de Bruijn statement-fidelity / alpha-equivalence, transitive definitional type cones,
//! and proof-body axiom closure (rejecting `sorryAx`, `Lean.ofReduceBool`, `Lean.trustCompiler`,
//! and all non-standard axioms).
//!
//! Zero external crates (`std` only) — compiles offline in <1s with `cargo build --release`.

mod cic;

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::env;
use std::fs;
use std::process;

pub(crate) const STD_AXIOMS: &[&str] = &["propext", "Classical.choice", "Quot.sound"];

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
            w[i] = u32::from_be_bytes([
                chunk[4 * i],
                chunk[4 * i + 1],
                chunk[4 * i + 2],
                chunk[4 * i + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let temp1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(SHA256_K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }
    let mut out = String::with_capacity(64);
    for word in &h {
        out.push_str(&format!("{:08x}", word));
    }
    out
}

// ============================================================================
// lean4export AST, Parser & Definitional Cone Verifier
// ============================================================================

#[derive(Clone, Debug, PartialEq, Eq)]
enum Level {
    Zero,
    Succ(u64),
    Max(u64, u64),
    IMax(u64, u64),
    Param(String),
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum RawExpr {
    BVar(u64),
    Sort(u64),
    Const(String, Vec<u64>),
    App(u64, u64),
    /// Alpha-canonical: binder name & binder info intentionally dropped!
    Lam(u64, u64),
    Pi(u64, u64),
    Let(u64, u64, u64),
    Proj(String, u64, u64),
    LitNat(String),
    LitStr(String),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum CanonLevel {
    Zero,
    Succ(Box<CanonLevel>),
    Max(Box<CanonLevel>, Box<CanonLevel>),
    IMax(Box<CanonLevel>, Box<CanonLevel>),
    Param(String),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum CanonExpr {
    BVar(u64),
    FVar(u64),
    Sort(CanonLevel),
    Const(String, Vec<CanonLevel>),
    App(Box<CanonExpr>, Box<CanonExpr>),
    Lam(Box<CanonExpr>, Box<CanonExpr>),
    Pi(Box<CanonExpr>, Box<CanonExpr>),
    Let(Box<CanonExpr>, Box<CanonExpr>, Box<CanonExpr>),
    Proj(String, u64, Box<CanonExpr>),
    LitNat(String),
    LitStr(String),
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum DeclKind {
    Def,
    Thm,
    Ax,
    Opaque,
    Ind,
}

impl DeclKind {
    fn tag(&self) -> &'static str {
        match self {
            DeclKind::Def => "DEF",
            DeclKind::Thm => "THM",
            DeclKind::Ax => "AX",
            DeclKind::Opaque => "OPAQUE",
            DeclKind::Ind => "IND",
        }
    }
}

#[derive(Clone, Debug)]
pub(crate) struct Decl {
    pub(crate) kind: DeclKind,
    pub(crate) name: String,
    pub(crate) level_params: Vec<String>,
    pub(crate) type_id: u64,
    pub(crate) val_id: Option<u64>,
}

pub(crate) struct ExportStream {
    levels: HashMap<u64, Level>,
    exprs: HashMap<u64, RawExpr>,
    pub(crate) decls: BTreeMap<String, Decl>,
    pub(crate) decl_order: Vec<String>,
}

fn tok_u64(toks: &[&str], idx: usize, lineno: usize, label: &str) -> Result<u64, String> {
    toks.get(idx)
        .ok_or_else(|| format!("line {}: missing {}", lineno + 1, label))?
        .parse::<u64>()
        .map_err(|_| format!("line {}: bad {}", lineno + 1, label))
}

fn parse_level_params_strict(
    slice: &[&str],
    names_map: &HashMap<u64, String>,
    lineno: usize,
) -> Result<Vec<String>, String> {
    let mut out = Vec::with_capacity(slice.len());
    for s in slice {
        let id = s
            .parse::<u64>()
            .map_err(|_| format!("line {}: bad level param id '{}'", lineno + 1, s))?;
        let name = names_map
            .get(&id)
            .ok_or_else(|| format!("line {}: unknown level param name_id {}", lineno + 1, id))?
            .clone();
        out.push(name);
    }
    Ok(out)
}

impl ExportStream {
    pub(crate) fn parse(text: &str) -> Result<Self, String> {
        let mut names = HashMap::new();
        names.insert(0, String::new());
        let mut levels = HashMap::new();
        levels.insert(0, Level::Zero);
        let mut exprs = HashMap::new();
        let mut decls = BTreeMap::new();
        let mut decl_order = Vec::new();

        for (lineno, raw) in text.lines().enumerate() {
            let ln = raw.trim();
            if ln.is_empty() || ln.starts_with("--") {
                continue;
            }
            let toks: Vec<&str> = ln.split_whitespace().collect();
            if toks.is_empty() {
                continue;
            }
            let tag = toks[0];
            if lineno == 0
                && toks.len() == 1
                && tag.split('.').count() == 3
                && tag.split('.').all(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()))
            {
                continue;
            }
            if tag.starts_with('#') {
                let name_id = tok_u64(&toks, 1, lineno, "name_id")?;
                let type_id = tok_u64(&toks, 2, lineno, "type_id")?;
                let name = names
                    .get(&name_id)
                    .ok_or_else(|| format!("line {}: unknown name_id {}", lineno + 1, name_id))?
                    .clone();
                if decls.contains_key(&name) {
                    return Err(format!("line {}: duplicate declaration '{}'", lineno + 1, name));
                }
                match tag {
                    "#AX" => {
                        let level_params = parse_level_params_strict(toks.get(3..).unwrap_or(&[]), &names, lineno)?;
                        decl_order.push(name.clone());
                        decls.insert(name.clone(), Decl { kind: DeclKind::Ax, name, level_params, type_id, val_id: None });
                    }
                    "#OPAQUE" | "#OPAQ" => {
                        let level_params = parse_level_params_strict(toks.get(3..).unwrap_or(&[]), &names, lineno)?;
                        decl_order.push(name.clone());
                        decls.insert(name.clone(), Decl { kind: DeclKind::Opaque, name, level_params, type_id, val_id: None });
                    }
                    "#DEF" | "#THM" => {
                        let val_id = tok_u64(&toks, 3, lineno, "val_id")?;
                        let level_params = parse_level_params_strict(toks.get(4..).unwrap_or(&[]), &names, lineno)?;
                        let kind = if tag == "#DEF" { DeclKind::Def } else { DeclKind::Thm };
                        decl_order.push(name.clone());
                        decls.insert(name.clone(), Decl { kind, name, level_params, type_id, val_id: Some(val_id) });
                    }
                    "#IND" => {
                        let level_params = parse_level_params_strict(toks.get(3..).unwrap_or(&[]), &names, lineno)?;
                        decl_order.push(name.clone());
                        decls.insert(name.clone(), Decl { kind: DeclKind::Ind, name, level_params, type_id, val_id: None });
                    }
                    _ => {}
                }
            } else {
                let idx = tok_u64(&toks, 0, lineno, "index")?;
                let op = *toks
                    .get(1)
                    .ok_or_else(|| format!("line {}: missing op", lineno + 1))?;
                match op {
                    "#NS" => {
                        let parent_id = tok_u64(&toks, 2, lineno, "parent_id")?;
                        let seg_slice = toks.get(3..).ok_or_else(|| format!("line {}: missing #NS seg", lineno + 1))?;
                        let parent = names.get(&parent_id).cloned().unwrap_or_default();
                        let seg = seg_slice.join(" ");
                        let full = if parent.is_empty() { seg } else { format!("{}.{}", parent, seg) };
                        names.insert(idx, full);
                    }
                    "#NI" => {
                        let parent_id = tok_u64(&toks, 2, lineno, "parent_id")?;
                        let seg = *toks.get(3).ok_or_else(|| format!("line {}: missing #NI seg", lineno + 1))?;
                        let parent = names.get(&parent_id).cloned().unwrap_or_default();
                        let full = if parent.is_empty() { seg.to_string() } else { format!("{}.{}", parent, seg) };
                        names.insert(idx, full);
                    }
                    "#US" => {
                        let sub = tok_u64(&toks, 2, lineno, "#US")?;
                        levels.insert(idx, Level::Succ(sub));
                    }
                    "#UM" => {
                        let a = tok_u64(&toks, 2, lineno, "#UM a")?;
                        let b = tok_u64(&toks, 3, lineno, "#UM b")?;
                        levels.insert(idx, Level::Max(a, b));
                    }
                    "#UIM" => {
                        let a = tok_u64(&toks, 2, lineno, "#UIM a")?;
                        let b = tok_u64(&toks, 3, lineno, "#UIM b")?;
                        levels.insert(idx, Level::IMax(a, b));
                    }
                    "#UP" => {
                        let nid = tok_u64(&toks, 2, lineno, "#UP")?;
                        let n = names.get(&nid).cloned().unwrap_or_default();
                        levels.insert(idx, Level::Param(n));
                    }
                    "#EV" => {
                        let b = tok_u64(&toks, 2, lineno, "#EV")?;
                        exprs.insert(idx, RawExpr::BVar(b));
                    }
                    "#ES" => {
                        let l = tok_u64(&toks, 2, lineno, "#ES")?;
                        exprs.insert(idx, RawExpr::Sort(l));
                    }
                    "#EC" => {
                        let nid = tok_u64(&toks, 2, lineno, "#EC name")?;
                        let cname = names.get(&nid).cloned().unwrap_or_default();
                        let mut lvls = Vec::new();
                        for s in toks.get(3..).unwrap_or(&[]) {
                            lvls.push(s.parse::<u64>().map_err(|_| format!("line {}: bad #EC level", lineno + 1))?);
                        }
                        exprs.insert(idx, RawExpr::Const(cname, lvls));
                    }
                    "#EA" => {
                        let f = tok_u64(&toks, 2, lineno, "#EA f")?;
                        let a = tok_u64(&toks, 3, lineno, "#EA a")?;
                        exprs.insert(idx, RawExpr::App(f, a));
                    }
                    "#EL" => {
                        let dom = tok_u64(&toks, 4, lineno, "#EL dom")?;
                        let body = tok_u64(&toks, 5, lineno, "#EL body")?;
                        exprs.insert(idx, RawExpr::Lam(dom, body));
                    }
                    "#EP" => {
                        let dom = tok_u64(&toks, 4, lineno, "#EP dom")?;
                        let body = tok_u64(&toks, 5, lineno, "#EP body")?;
                        exprs.insert(idx, RawExpr::Pi(dom, body));
                    }
                    "#EZ" => {
                        let ty = tok_u64(&toks, 3, lineno, "#EZ ty")?;
                        let val = tok_u64(&toks, 4, lineno, "#EZ val")?;
                        let body = tok_u64(&toks, 5, lineno, "#EZ body")?;
                        exprs.insert(idx, RawExpr::Let(ty, val, body));
                    }
                    "#EJ" => {
                        let s_nid = tok_u64(&toks, 2, lineno, "#EJ struct")?;
                        let s_name = names.get(&s_nid).cloned().unwrap_or_default();
                        let fld = tok_u64(&toks, 3, lineno, "#EJ field")?;
                        let obj = tok_u64(&toks, 4, lineno, "#EJ obj")?;
                        exprs.insert(idx, RawExpr::Proj(s_name, fld, obj));
                    }
                    "#ELN" => {
                        let lit = *toks.get(2).ok_or_else(|| format!("line {}: missing #ELN", lineno + 1))?;
                        exprs.insert(idx, RawExpr::LitNat(lit.to_string()));
                    }
                    "#ELS" => {
                        let lit = toks.get(2..).ok_or_else(|| format!("line {}: missing #ELS", lineno + 1))?.join(" ");
                        exprs.insert(idx, RawExpr::LitStr(lit));
                    }
                    _ => {}
                }
            }
        }
        Ok(Self { levels, exprs, decls, decl_order })
    }

    fn canon_level(&self, lid: u64, depth: usize) -> Result<CanonLevel, String> {
        if depth > 512 {
            return Err("cyclic universe level".into());
        }
        match self.levels.get(&lid) {
            Some(Level::Zero) => Ok(CanonLevel::Zero),
            Some(Level::Succ(s)) => Ok(CanonLevel::Succ(Box::new(self.canon_level(*s, depth + 1)?))),
            Some(Level::Max(a, b)) => Ok(CanonLevel::Max(
                Box::new(self.canon_level(*a, depth + 1)?),
                Box::new(self.canon_level(*b, depth + 1)?),
            )),
            Some(Level::IMax(a, b)) => Ok(CanonLevel::IMax(
                Box::new(self.canon_level(*a, depth + 1)?),
                Box::new(self.canon_level(*b, depth + 1)?),
            )),
            Some(Level::Param(p)) => Ok(CanonLevel::Param(p.clone())),
            None => Err(format!("missing level id {}", lid)),
        }
    }

    pub(crate) fn canon_expr(&self, eid: u64, depth: usize) -> Result<CanonExpr, String> {
        if depth > 2048 {
            return Err("cyclic expression graph".into());
        }
        match self.exprs.get(&eid) {
            Some(RawExpr::BVar(b)) => Ok(CanonExpr::BVar(*b)),
            Some(RawExpr::Sort(l)) => Ok(CanonExpr::Sort(self.canon_level(*l, 0)?)),
            Some(RawExpr::Const(c, ls)) => {
                let mut cls = Vec::with_capacity(ls.len());
                for l in ls {
                    cls.push(self.canon_level(*l, 0)?);
                }
                Ok(CanonExpr::Const(c.clone(), cls))
            }
            Some(RawExpr::App(f, a)) => Ok(CanonExpr::App(
                Box::new(self.canon_expr(*f, depth + 1)?),
                Box::new(self.canon_expr(*a, depth + 1)?),
            )),
            Some(RawExpr::Lam(d, b)) => Ok(CanonExpr::Lam(
                Box::new(self.canon_expr(*d, depth + 1)?),
                Box::new(self.canon_expr(*b, depth + 1)?),
            )),
            Some(RawExpr::Pi(d, b)) => Ok(CanonExpr::Pi(
                Box::new(self.canon_expr(*d, depth + 1)?),
                Box::new(self.canon_expr(*b, depth + 1)?),
            )),
            Some(RawExpr::Let(t, v, b)) => Ok(CanonExpr::Let(
                Box::new(self.canon_expr(*t, depth + 1)?),
                Box::new(self.canon_expr(*v, depth + 1)?),
                Box::new(self.canon_expr(*b, depth + 1)?),
            )),
            Some(RawExpr::Proj(s, i, o)) => Ok(CanonExpr::Proj(
                s.clone(),
                *i,
                Box::new(self.canon_expr(*o, depth + 1)?),
            )),
            Some(RawExpr::LitNat(n)) => Ok(CanonExpr::LitNat(n.clone())),
            Some(RawExpr::LitStr(s)) => Ok(CanonExpr::LitStr(s.clone())),
            None => Err(format!("missing expr id {}", eid)),
        }
    }

    fn collect_consts(&self, eid: u64, out: &mut BTreeSet<String>) {
        let mut stack = vec![eid];
        let mut visited_eids = BTreeSet::new();
        while let Some(cur) = stack.pop() {
            if !visited_eids.insert(cur) {
                continue;
            }
            if let Some(expr) = self.exprs.get(&cur) {
                match expr {
                    RawExpr::Const(c, _) => {
                        out.insert(c.clone());
                    }
                    RawExpr::App(a, b) | RawExpr::Lam(a, b) | RawExpr::Pi(a, b) => {
                        stack.push(*a);
                        stack.push(*b);
                    }
                    RawExpr::Let(t, v, b) => {
                        stack.push(*t);
                        stack.push(*v);
                        stack.push(*b);
                    }
                    RawExpr::Proj(_, _, o) => stack.push(*o),
                    _ => {}
                }
            }
        }
    }

    /// Transitive definitional cone of `thm_name`'s TYPE only (independent of proof body).
    fn type_cone(&self, thm_name: &str) -> Result<ConeReport, String> {
        let decl = self
            .decls
            .get(thm_name)
            .ok_or_else(|| format!("missing decl {}", thm_name))?;
        let mut init = BTreeSet::new();
        self.collect_consts(decl.type_id, &mut init);
        let mut work: Vec<String> = init.into_iter().collect();
        let mut seen = BTreeSet::new();
        let mut nonstd_axioms = BTreeSet::new();
        let mut opaques = BTreeSet::new();
        let mut def_hashes = BTreeMap::new();

        while let Some(c) = work.pop() {
            if !seen.insert(c.clone()) {
                continue;
            }
            if let Some(cd) = self.decls.get(&c) {
                let ty_can = format!("{:?}", self.canon_expr(cd.type_id, 0)?);
                let val_can = match (&cd.kind, cd.val_id) {
                    (DeclKind::Ax, _) => {
                        if !STD_AXIOMS.contains(&c.as_str()) {
                            nonstd_axioms.insert(c.clone());
                        }
                        "NONE".to_string()
                    }
                    (DeclKind::Opaque, _) => {
                        opaques.insert(c.clone());
                        "NONE".to_string()
                    }
                    (DeclKind::Def, Some(vid)) => {
                        let mut nxt = BTreeSet::new();
                        self.collect_consts(vid, &mut nxt);
                        for k in nxt {
                            if !seen.contains(&k) {
                                work.push(k);
                            }
                        }
                        format!("{:?}", self.canon_expr(vid, 0)?)
                    }
                    _ => "NONE".to_string(),
                };
                let mut nxt_t = BTreeSet::new();
                self.collect_consts(cd.type_id, &mut nxt_t);
                for k in nxt_t {
                    if !seen.contains(&k) {
                        work.push(k);
                    }
                }
                let payload = format!("{}|{}|{}", cd.kind.tag(), ty_can, val_can);
                def_hashes.insert(c, sha256_hex(payload.as_bytes())[..16].to_string());
            }
        }
        Ok(ConeReport {
            cone: seen,
            nonstd_axioms,
            opaques,
            def_hashes,
        })
    }

    /// Transitive axiom closure of `thm_name`'s PROOF BODY (catches `sorryAx`, `Lean.ofReduceBool`,
    /// `Lean.ofReduceNat`, `Lean.trustCompiler`, and custom axioms anywhere in the proof cone).
    pub(crate) fn proof_axiom_cone(&self, thm_name: &str) -> BTreeSet<String> {
        let mut bad = BTreeSet::new();
        let Some(decl) = self.decls.get(thm_name) else {
            return bad;
        };
        let mut work = Vec::new();
        let mut init = BTreeSet::new();
        self.collect_consts(decl.type_id, &mut init);
        if let Some(vid) = decl.val_id {
            self.collect_consts(vid, &mut init);
        }
        work.extend(init);
        let mut seen = BTreeSet::new();
        while let Some(c) = work.pop() {
            if !seen.insert(c.clone()) {
                continue;
            }
            if c == "sorryAx"
                || c == "Lean.ofReduceBool"
                || c == "Lean.ofReduceNat"
                || c == "Lean.trustCompiler"
            {
                bad.insert(c.clone());
            }
            if let Some(cd) = self.decls.get(&c) {
                if cd.kind == DeclKind::Ax && !STD_AXIOMS.contains(&c.as_str()) {
                    bad.insert(c.clone());
                }
                let mut nxt = BTreeSet::new();
                self.collect_consts(cd.type_id, &mut nxt);
                if let Some(vid) = cd.val_id {
                    self.collect_consts(vid, &mut nxt);
                }
                for k in nxt {
                    if !seen.contains(&k) {
                        work.push(k);
                    }
                }
            }
        }
        bad
    }
}

struct ConeReport {
    cone: BTreeSet<String>,
    nonstd_axioms: BTreeSet<String>,
    opaques: BTreeSet<String>,
    def_hashes: BTreeMap<String, String>,
}

fn split_foralls(expr: &CanonExpr) -> (Vec<&CanonExpr>, &CanonExpr) {
    let mut hyps = Vec::new();
    let mut cur = expr;
    while let CanonExpr::Pi(dom, body) = cur {
        hyps.push(dom.as_ref());
        cur = body.as_ref();
    }
    (hyps, cur)
}

#[derive(Debug)]
struct DiffVerdict {
    clean: bool,
    findings: Vec<String>,
    cone_size: usize,
}

fn diff_fidelity(ref_s: &ExportStream, cand_s: &ExportStream, thm_name: &str) -> Result<DiffVerdict, String> {
    if !cand_s.decls.contains_key(thm_name) {
        return Ok(DiffVerdict {
            clean: false,
            findings: vec!["MISSING_THEOREM".into()],
            cone_size: 0,
        });
    }
    let ref_ty = ref_s.canon_expr(ref_s.decls[thm_name].type_id, 0)?;
    let cand_ty = cand_s.canon_expr(cand_s.decls[thm_name].type_id, 0)?;
    let ref_cone = ref_s.type_cone(thm_name)?;
    let cand_cone = cand_s.type_cone(thm_name)?;

    let mut findings = Vec::new();
    if !cand_cone.nonstd_axioms.is_empty() {
        let list: Vec<String> = cand_cone.nonstd_axioms.iter().cloned().collect();
        findings.push(format!("NONSTD_AXIOM_IN_TYPE_CONE:{}", list.join(",")));
    }
    if !cand_cone.opaques.is_empty() {
        let list: Vec<String> = cand_cone.opaques.iter().cloned().collect();
        findings.push(format!("OPAQUE_DEF_IN_TYPE_CONE:{}", list.join(",")));
    }
    let bad_proof_ax = cand_s.proof_axiom_cone(thm_name);
    if !bad_proof_ax.is_empty() {
        let list: Vec<String> = bad_proof_ax.into_iter().collect();
        findings.push(format!("DISALLOWED_PROOF_AXIOM:{}", list.join(",")));
    }

    let (c_hyps, c_concl) = split_foralls(&cand_ty);
    if matches!(c_concl, CanonExpr::Const(n, ls) if n == "True" && ls.is_empty()) {
        findings.push("VACUOUS_TRUE_CONCLUSION".into());
    }
    if c_hyps
        .iter()
        .any(|h| matches!(h, CanonExpr::Const(n, ls) if n == "False" && ls.is_empty()))
    {
        findings.push("VACUOUS_FALSE_HYPOTHESIS".into());
    }

    let (r_hyps, _) = split_foralls(&ref_ty);
    if c_hyps.len() > r_hyps.len() {
        findings.push(format!("EXTRA_HYPOTHESES:+{}", c_hyps.len() - r_hyps.len()));
    } else if c_hyps.len() < r_hyps.len() {
        findings.push(format!("MISSING_HYPOTHESES:-{}", r_hyps.len() - c_hyps.len()));
    }
    if cand_ty != ref_ty {
        findings.push("STATEMENT_AST_MISMATCH".into());
    }

    let drifted: Vec<String> = cand_cone
        .cone
        .iter()
        .filter(|k| {
            ref_cone.def_hashes.contains_key(*k)
                && cand_cone.def_hashes.get(*k) != ref_cone.def_hashes.get(*k)
        })
        .cloned()
        .collect();
    let shadowed: Vec<String> = cand_cone
        .cone
        .iter()
        .filter(|k| {
            cand_cone.def_hashes.contains_key(*k)
                && !ref_cone.def_hashes.contains_key(*k)
                && k.as_str() != thm_name
        })
        .cloned()
        .collect();
    if !drifted.is_empty() {
        findings.push(format!("DEFINITION_CONE_DRIFT:{}", drifted.join(",")));
    }
    if !shadowed.is_empty() {
        findings.push(format!("UNEXPECTED_LOCAL_DEF:{}", shadowed.join(",")));
    }

    Ok(DiffVerdict {
        clean: findings.is_empty(),
        findings,
        cone_size: cand_cone.cone.len(),
    })
}

// ============================================================================
// 27-Case Adversarial Self-Test (24 Track-74 cases + 3 proof-body axiom traps)
// ============================================================================

fn run_self_test() -> Result<(), String> {
    let base_ref = "\
1 #NS 0 Nat
2 #NS 0 Prop
3 #NS 0 CurveP
4 #NS 0 OnCurve
5 #NS 0 TargetThm
6 #NS 0 x
7 #NS 0 h
8 #NS 0 ProofTerm
1 #ES 0
2 #EC 1
3 #ELN 115792089237316195423570985008687907853269984665640564039457584007908834671663
4 #EC 3
5 #EC 4
6 #EA 5 4
7 #EV 0
8 #EA 6 7
9 #EP 0 6 2 8
10 #EC 8
#DEF 3 2 3
#DEF 4 1 1
#THM 5 9 10
";
    let mut cases: Vec<(String, bool, String, String)> = Vec::new();

    // 8 clean controls
    cases.push(("clean_exact_match".into(), true, base_ref.into(), base_ref.into()));
    cases.push((
        "clean_alpha_renamed_binder".into(),
        true,
        base_ref.into(),
        base_ref.replace("6 #NS 0 x", "6 #NS 0 y_renamed"),
    ));
    cases.push((
        "clean_refactored_proof_body".into(),
        true,
        base_ref.into(),
        base_ref.replace("8 #NS 0 ProofTerm", "8 #NS 0 RefactoredProof_199k"),
    ));
    cases.push((
        "clean_extra_unrelated_helper_def".into(),
        true,
        base_ref.into(),
        format!("{}20 #NS 0 HelperLemma\n#DEF 20 2 3\n", base_ref),
    ));
    for (idx, cname) in ["ERH_Stmt", "WeakBSD_Stmt", "ABC_Stmt", "Beal_Stmt"].iter().enumerate() {
        let r = base_ref
            .replace("TargetThm", cname)
            .replace("OnCurve", &format!("Pred_{}", cname));
        let c = r
            .replace("6 #NS 0 x", &format!("6 #NS 0 var_{}", idx + 1))
            .replace("8 #NS 0 ProofTerm", &format!("8 #NS 0 ExportedProof_{}", idx + 1));
        cases.push((format!("clean_conjecture_{}", cname), true, r, c));
    }

    // 16 Track-74 statement-fidelity traps
    let ref_2hop = base_ref.replace("#DEF 3 2 3", "15 #NS 0 BaseP\n15 #EC 15\n#DEF 15 2 3\n#DEF 3 2 15");
    cases.push((
        "trap_01_secp256k1_swapped_to_mod43".into(),
        false,
        base_ref.into(),
        base_ref.replace("115792089237316195423570985008687907853269984665640564039457584007908834671663", "43"),
    ));
    cases.push((
        "trap_02_silent_extra_hypothesis".into(),
        false,
        base_ref.into(),
        base_ref.replace("#THM 5 9 10", "11 #NS 0 ExtraAssump\n11 #EC 11\n12 #EP 0 7 11 9\n#THM 5 12 10"),
    ));
    cases.push((
        "trap_03_vacuous_false_hypothesis".into(),
        false,
        base_ref.into(),
        base_ref.replace("#THM 5 9 10", "11 #NS 0 False\n11 #EC 11\n12 #EP 0 7 11 9\n#THM 5 12 10"),
    ));
    cases.push((
        "trap_04_vacuous_true_conclusion".into(),
        false,
        base_ref.into(),
        base_ref.replace("#THM 5 9 10", "11 #NS 0 True\n11 #EC 11\n12 #EP 0 6 2 11\n#THM 5 12 10"),
    ));
    cases.push((
        "trap_05_custom_axiom_in_type_cone".into(),
        false,
        base_ref.into(),
        base_ref.replace("#DEF 3 2 3", "#AX 3 2"),
    ));
    cases.push((
        "trap_06_opaque_def_in_type_cone".into(),
        false,
        base_ref.into(),
        base_ref.replace("#DEF 3 2 3", "#OPAQUE 3 2"),
    ));
    cases.push((
        "trap_07_dropped_universal_quantifier".into(),
        false,
        base_ref.into(),
        base_ref.replace("#THM 5 9 10", "11 #EA 6 3\n#THM 5 11 10"),
    ));
    cases.push((
        "trap_08_transitive_2hop_def_drift".into(),
        false,
        ref_2hop.clone(),
        ref_2hop.replace("115792089237316195423570985008687907853269984665640564039457584007908834671663", "97"),
    ));
    cases.push((
        "trap_09_predicate_redefined_to_trivial".into(),
        false,
        base_ref.into(),
        base_ref.replace("#DEF 4 1 1", "11 #NS 0 True\n11 #EC 11\n#DEF 4 1 11"),
    ));
    cases.push((
        "trap_10_renamed_theorem_missing".into(),
        false,
        base_ref.into(),
        base_ref.replace("5 #NS 0 TargetThm", "5 #NS 0 TargetThm_weak"),
    ));
    cases.push((
        "trap_11_double_domain_narrowing".into(),
        false,
        base_ref.into(),
        base_ref.replace("#THM 5 9 10", "11 #NS 0 RankZero\n12 #NS 0 Semistable\n11 #EC 11\n12 #EC 12\n13 #EP 0 7 12 9\n14 #EP 0 7 11 13\n#THM 5 14 10"),
    ));
    cases.push((
        "trap_12_swapped_argument_order".into(),
        false,
        base_ref.into(),
        base_ref.replace("6 #EA 5 4\n7 #EV 0\n8 #EA 6 7", "6 #EV 0\n7 #EA 5 6\n8 #EA 7 4"),
    ));
    cases.push((
        "trap_13_unexpected_local_predicate".into(),
        false,
        base_ref.into(),
        base_ref.replace("#THM 5 9 10", "11 #NS 0 ShadowPred\n11 #EC 11\n12 #EA 11 7\n13 #EP 0 6 2 12\n#DEF 11 1 1\n#THM 5 13 10"),
    ));
    cases.push((
        "trap_14_transitive_2hop_custom_axiom".into(),
        false,
        ref_2hop.clone(),
        ref_2hop.replace("#DEF 15 2 3", "#AX 15 2"),
    ));
    cases.push((
        "trap_15_off_by_one_prime_constant".into(),
        false,
        base_ref.into(),
        base_ref.replace("115792089237316195423570985008687907853269984665640564039457584007908834671663",
                         "115792089237316195423570985008687907853269984665640564039457584007908834671662"),
    ));
    cases.push((
        "trap_16_transitive_2hop_opaque_def".into(),
        false,
        ref_2hop.clone(),
        ref_2hop.replace("#DEF 15 2 3", "#OPAQUE 15 2"),
    ));

    // 3 ADDITIONAL proof-body axiom traps (dual-kernel defense beyond type-only checking!)
    cases.push((
        "trap_17_sorryAx_in_proof_body".into(),
        false,
        base_ref.into(),
        base_ref.replace("8 #NS 0 ProofTerm", "8 #NS 0 sorryAx"),
    ));
    cases.push((
        "trap_18_native_decide_ofReduceBool_in_proof_body".into(),
        false,
        base_ref.into(),
        base_ref.replace("8 #NS 0 ProofTerm", "30 #NS 0 Lean\n8 #NS 30 ofReduceBool"),
    ));
    cases.push((
        "trap_19_transitive_custom_axiom_in_proof_body".into(),
        false,
        base_ref.into(),
        format!("{}31 #NS 0 HiddenOracle\n31 #EC 31\n#AX 31 1\n#DEF 8 9 31\n", base_ref),
    ));

    let (mut tp, mut tn, mut fp, mut fn_cnt) = (0usize, 0usize, 0usize, 0usize);
    for (name, expected_clean, ref_txt, cand_txt) in &cases {
        let ref_s = ExportStream::parse(ref_txt)?;
        let cand_s = ExportStream::parse(cand_txt)?;
        let thm_name = ref_s
            .decls
            .values()
            .find(|d| d.kind == DeclKind::Thm)
            .ok_or("no THM in ref")?
            .name
            .clone();
        let res = diff_fidelity(&ref_s, &cand_s, &thm_name)?;
        let ok = res.clean == *expected_clean;
        if *expected_clean {
            if ok { tn += 1; } else { fp += 1; }
        } else {
            if ok { tp += 1; } else { fn_cnt += 1; }
        }
        if !ok {
            return Err(format!(
                "FAIL on {}: expected clean={}, got {:?}",
                name, expected_clean, res
            ));
        }
    }
    // Verify FIPS 180-4 SHA-256 test vector ("abc")
    let abc_hash = sha256_hex(b"abc");
    if abc_hash != "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" {
        return Err(format!("SHA-256 KAT failed: {}", abc_hash));
    }

    // Run independent 12-case CIC dependent-type kernel self-test (6 valid + 6 forged)
    let (cic_total, cic_tp, cic_tn, cic_fp, cic_fn) = cic::run_cic_self_test()?;

    println!(
        "{{\"verifier\":\"dual-kernel-rs\",\"zero_external_crates\":true,\"sha256_kat\":\"PASS\",\"total\":{},\"tp\":{},\"tn\":{},\"fp\":{},\"fn\":{},\"tpr\":{:.4},\"fpr\":{:.4},\"cic_total\":{},\"cic_tp\":{},\"cic_tn\":{},\"cic_fp\":{},\"cic_fn\":{},\"PASS\":true}}",
        cases.len(),
        tp,
        tn,
        fp,
        fn_cnt,
        (tp as f64) / ((tp + fn_cnt).max(1) as f64),
        (fp as f64) / ((fp + tn).max(1) as f64),
        cic_total,
        cic_tp,
        cic_tn,
        cic_fp,
        cic_fn
    );
    Ok(())
}

fn json_esc(s: &str) -> String {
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

fn json_str_arr(items: &[String]) -> String {
    let parts: Vec<String> = items.iter().map(|s| format!("\"{}\"", json_esc(s))).collect();
    format!("[{}]", parts.join(","))
}

fn run_cli(args: &[String]) -> Result<(), String> {
    match args[1].as_str() {
        "--self-test" => run_self_test(),
        "--cic-self-test" => {
            let (total, tp, tn, fp, fn_cnt) = cic::run_cic_self_test()?;
            println!(
                "{{\"verifier\":\"dual-kernel-rs-cic\",\"zero_external_crates\":true,\"total\":{},\"tp\":{},\"tn\":{},\"fp\":{},\"fn\":{},\"PASS\":true}}",
                total, tp, tn, fp, fn_cnt
            );
            Ok(())
        }
        "--cic-check" => {
            if args.len() != 3 {
                Err("expected: --cic-check <file.export>".into())
            } else {
                let txt = fs::read_to_string(&args[2]).map_err(|e| e.to_string())?;
                let s = ExportStream::parse(&txt)?;
                let rep = cic::verify_cic_stream(&s)?;
                println!(
                    "{{\"verifier\":\"dual-kernel-rs-cic\",\"declarations_checked\":{},\"theorems_verified\":{},\"violations\":{},\"PASS\":{}}}",
                    rep.declarations_checked, rep.theorems_verified, json_str_arr(&rep.violations), rep.passed
                );
                if rep.passed { Ok(()) } else { Err("CIC type-checking failed".into()) }
            }
        }
        "--diff" => {
            if args.len() != 5 {
                Err("expected: --diff <ref> <cand> <thm>".into())
            } else {
                let rtxt = fs::read_to_string(&args[2]).map_err(|e| e.to_string())?;
                let ctxt = fs::read_to_string(&args[3]).map_err(|e| e.to_string())?;
                let rs = ExportStream::parse(&rtxt)?;
                let cs = ExportStream::parse(&ctxt)?;
                let v = diff_fidelity(&rs, &cs, &args[4])?;
                println!(
                    "{{\"theorem\":\"{}\",\"clean\":{},\"cone_size\":{},\"findings\":{}}}",
                    json_esc(&args[4]), v.clean, v.cone_size, json_str_arr(&v.findings)
                );
                if v.clean { Ok(()) } else { Err("fidelity check failed".into()) }
            }
        }
        "--audit" => {
            if args.len() != 3 {
                Err("expected: --audit <file.export>".into())
            } else {
                let txt = fs::read_to_string(&args[2]).map_err(|e| e.to_string())?;
                let s = ExportStream::parse(&txt)?;
                let mut total = 0usize;
                let mut bad_total = 0usize;
                for (name, decl) in &s.decls {
                    if decl.kind == DeclKind::Thm {
                        total += 1;
                        let tc = s.type_cone(name)?;
                        let pa = s.proof_axiom_cone(name);
                        if !tc.nonstd_axioms.is_empty() || !tc.opaques.is_empty() || !pa.is_empty() {
                            bad_total += 1;
                        }
                    }
                }
                let pass = total > 0 && bad_total == 0;
                println!("{{\"theorems\":{},\"violations\":{},\"PASS\":{}}}", total, bad_total, pass);
                if pass { Ok(()) } else { Err("audit violations or zero theorems".into()) }
            }
        }
        other => Err(format!("unknown flag: {}", other)),
    }
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() < 2 {
        eprintln!("Usage:\n  dual-kernel-rs --self-test\n  dual-kernel-rs --cic-self-test\n  dual-kernel-rs --cic-check <file.export>\n  dual-kernel-rs --diff <ref.export> <cand.export> <thm_name>\n  dual-kernel-rs --audit <file.export>");
        process::exit(2);
    }
    if let Err(e) = run_cli(&args) {
        eprintln!("dual-kernel-rs ERROR: {}", e);
        process::exit(1);
    }
}
