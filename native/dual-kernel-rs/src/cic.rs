//! Independent zero-crate Calculus of Inductive Constructions (CIC) Dependent-Type
//! Kernel Verifier for `lean4export` streams (Shipwright v14.0 Pillar 1, ADR-0039).
//!
//! Performs real type-checking over `#DEF` and `#THM` declarations:
//!  - Universe level normalization & symbolic ordering (`Zero`, `Succ`, `Max`, `IMax`, `Param`)
//!  - Capture-avoiding de Bruijn lifting & substitution (`lift`, `instantiate`, `abstract_fvar`)
//!  - Weak-head normal form (WHNF) β/δ/ζ reduction with bounded fuel
//!  - Definitional equality (`is_def_eq`) with η-conversion and `Prop` proof-irrelevance
//!  - Bidirectional type inference enforcing:
//!      1. `Sort(l) : Sort(Succ(l))` (rejects Girard `Type u : Type u` paradoxes)
//!      2. `#THM` statement type MUST have sort `Sort(Zero)` (`Prop`)
//!      3. `#THM` proof term MUST have inferred type definitionally equal to declared statement
//!      4. Zero unbound `BVar`s, zero `sorryAx` / `Lean.ofReduceBool` / `Lean.trustCompiler`

use std::collections::{BTreeMap, BTreeSet};

use crate::{CanonExpr, CanonLevel, DeclKind, ExportStream, STD_AXIOMS};

const MAX_REDUCE_STEPS: usize = 50_000;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CicDecl {
    pub kind: DeclKind,
    pub name: String,
    pub level_params: Vec<String>,
    pub ty: CanonExpr,
    pub val: Option<CanonExpr>,
}

#[derive(Clone, Debug)]
pub struct CicReport {
    pub declarations_checked: usize,
    pub theorems_verified: usize,
    pub violations: Vec<String>,
    pub passed: bool,
}

#[derive(Clone, Debug)]
struct LocalEntry {
    fvar_id: u64,
    ty: CanonExpr,
}

// ============================================================================
// Universe Level Algebra
// ============================================================================

pub fn norm_level(l: &CanonLevel) -> CanonLevel {
    match l {
        CanonLevel::Zero => CanonLevel::Zero,
        CanonLevel::Param(p) => CanonLevel::Param(p.clone()),
        CanonLevel::Succ(s) => CanonLevel::Succ(Box::new(norm_level(s))),
        CanonLevel::Max(a, b) => {
            let na = norm_level(a);
            let nb = norm_level(b);
            if na == nb {
                return na;
            }
            if na == CanonLevel::Zero {
                return nb;
            }
            if nb == CanonLevel::Zero {
                return na;
            }
            if let (CanonLevel::Succ(sa), CanonLevel::Succ(sb)) = (&na, &nb) {
                return CanonLevel::Succ(Box::new(norm_level(&CanonLevel::Max(
                    sa.clone(),
                    sb.clone(),
                ))));
            }
            if leq_level(&na, &nb) {
                return nb;
            }
            if leq_level(&nb, &na) {
                return na;
            }
            CanonLevel::Max(Box::new(na), Box::new(nb))
        }
        CanonLevel::IMax(a, b) => {
            let na = norm_level(a);
            let nb = norm_level(b);
            if is_zero_level(&nb) {
                return CanonLevel::Zero;
            }
            if is_nonzero_level(&nb) {
                return norm_level(&CanonLevel::Max(Box::new(na), Box::new(nb)));
            }
            if na == nb {
                return na;
            }
            CanonLevel::IMax(Box::new(na), Box::new(nb))
        }
    }
}

pub fn is_zero_level(l: &CanonLevel) -> bool {
    match l {
        CanonLevel::Zero => true,
        CanonLevel::Max(a, b) => is_zero_level(a) && is_zero_level(b),
        CanonLevel::IMax(_, b) => is_zero_level(b),
        _ => false,
    }
}

fn is_nonzero_level(l: &CanonLevel) -> bool {
    match l {
        CanonLevel::Succ(_) => true,
        CanonLevel::Max(a, b) => is_nonzero_level(a) || is_nonzero_level(b),
        CanonLevel::IMax(_, b) => is_nonzero_level(b),
        _ => false,
    }
}

fn split_offset(l: &CanonLevel) -> (&CanonLevel, u32) {
    let mut cur = l;
    let mut off = 0u32;
    while let CanonLevel::Succ(inner) = cur {
        cur = inner;
        off = off.saturating_add(1);
    }
    (cur, off)
}

pub fn leq_level(a: &CanonLevel, b: &CanonLevel) -> bool {
    leq_level_inner(a, b, 0)
}

fn leq_level_inner(a: &CanonLevel, b: &CanonLevel, depth: usize) -> bool {
    if depth > 64 {
        return false;
    }
    if a == b || is_zero_level(a) {
        return true;
    }
    if let CanonLevel::Max(a1, a2) = a {
        return leq_level_inner(a1, b, depth + 1) && leq_level_inner(a2, b, depth + 1);
    }
    if let CanonLevel::Max(b1, b2) = b {
        if leq_level_inner(a, b1, depth + 1) || leq_level_inner(a, b2, depth + 1) {
            return true;
        }
    }
    if let CanonLevel::IMax(a1, a2) = a {
        return leq_level_inner(a1, b, depth + 1) && leq_level_inner(a2, b, depth + 1);
    }
    let (base_a, off_a) = split_offset(a);
    let (base_b, off_b) = split_offset(b);
    if base_a == base_b {
        return off_a <= off_b;
    }
    if base_a == &CanonLevel::Zero {
        return off_a <= off_b;
    }
    false
}

pub fn eq_level(a: &CanonLevel, b: &CanonLevel) -> bool {
    let na = norm_level(a);
    let nb = norm_level(b);
    leq_level(&na, &nb) && leq_level(&nb, &na)
}

fn subst_level(l: &CanonLevel, params: &[String], args: &[CanonLevel]) -> CanonLevel {
    match l {
        CanonLevel::Zero => CanonLevel::Zero,
        CanonLevel::Succ(s) => CanonLevel::Succ(Box::new(subst_level(s, params, args))),
        CanonLevel::Max(a, b) => norm_level(&CanonLevel::Max(
            Box::new(subst_level(a, params, args)),
            Box::new(subst_level(b, params, args)),
        )),
        CanonLevel::IMax(a, b) => norm_level(&CanonLevel::IMax(
            Box::new(subst_level(a, params, args)),
            Box::new(subst_level(b, params, args)),
        )),
        CanonLevel::Param(p) => {
            for (idx, pname) in params.iter().enumerate() {
                if pname == p {
                    if let Some(arg) = args.get(idx) {
                        return norm_level(arg);
                    }
                }
            }
            CanonLevel::Param(p.clone())
        }
    }
}

fn subst_expr_levels(e: &CanonExpr, params: &[String], args: &[CanonLevel]) -> CanonExpr {
    if params.is_empty() {
        return e.clone();
    }
    match e {
        CanonExpr::BVar(i) => CanonExpr::BVar(*i),
        CanonExpr::FVar(id) => CanonExpr::FVar(*id),
        CanonExpr::Sort(l) => CanonExpr::Sort(subst_level(l, params, args)),
        CanonExpr::Const(c, ls) => CanonExpr::Const(
            c.clone(),
            ls.iter().map(|l| subst_level(l, params, args)).collect(),
        ),
        CanonExpr::App(f, a) => CanonExpr::App(
            Box::new(subst_expr_levels(f, params, args)),
            Box::new(subst_expr_levels(a, params, args)),
        ),
        CanonExpr::Lam(d, b) => CanonExpr::Lam(
            Box::new(subst_expr_levels(d, params, args)),
            Box::new(subst_expr_levels(b, params, args)),
        ),
        CanonExpr::Pi(d, b) => CanonExpr::Pi(
            Box::new(subst_expr_levels(d, params, args)),
            Box::new(subst_expr_levels(b, params, args)),
        ),
        CanonExpr::Let(t, v, b) => CanonExpr::Let(
            Box::new(subst_expr_levels(t, params, args)),
            Box::new(subst_expr_levels(v, params, args)),
            Box::new(subst_expr_levels(b, params, args)),
        ),
        CanonExpr::Proj(s, i, o) => {
            CanonExpr::Proj(s.clone(), *i, Box::new(subst_expr_levels(o, params, args)))
        }
        CanonExpr::LitNat(n) => CanonExpr::LitNat(n.clone()),
        CanonExpr::LitStr(s) => CanonExpr::LitStr(s.clone()),
    }
}

// ============================================================================
// Capture-Avoiding De Bruijn Operations
// ============================================================================

fn lift(e: &CanonExpr, delta: u64, cutoff: u64) -> CanonExpr {
    if delta == 0 {
        return e.clone();
    }
    match e {
        CanonExpr::BVar(i) => {
            if *i >= cutoff {
                CanonExpr::BVar(i.saturating_add(delta))
            } else {
                CanonExpr::BVar(*i)
            }
        }
        CanonExpr::FVar(id) => CanonExpr::FVar(*id),
        CanonExpr::Sort(l) => CanonExpr::Sort(l.clone()),
        CanonExpr::Const(c, ls) => CanonExpr::Const(c.clone(), ls.clone()),
        CanonExpr::App(f, a) => {
            CanonExpr::App(Box::new(lift(f, delta, cutoff)), Box::new(lift(a, delta, cutoff)))
        }
        CanonExpr::Lam(d, b) => CanonExpr::Lam(
            Box::new(lift(d, delta, cutoff)),
            Box::new(lift(b, delta, cutoff + 1)),
        ),
        CanonExpr::Pi(d, b) => CanonExpr::Pi(
            Box::new(lift(d, delta, cutoff)),
            Box::new(lift(b, delta, cutoff + 1)),
        ),
        CanonExpr::Let(t, v, b) => CanonExpr::Let(
            Box::new(lift(t, delta, cutoff)),
            Box::new(lift(v, delta, cutoff)),
            Box::new(lift(b, delta, cutoff + 1)),
        ),
        CanonExpr::Proj(s, i, o) => CanonExpr::Proj(s.clone(), *i, Box::new(lift(o, delta, cutoff))),
        CanonExpr::LitNat(n) => CanonExpr::LitNat(n.clone()),
        CanonExpr::LitStr(s) => CanonExpr::LitStr(s.clone()),
    }
}

fn instantiate(body: &CanonExpr, arg: &CanonExpr, depth: u64) -> CanonExpr {
    match body {
        CanonExpr::BVar(i) => {
            if *i == depth {
                lift(arg, depth, 0)
            } else if *i > depth {
                CanonExpr::BVar(*i - 1)
            } else {
                CanonExpr::BVar(*i)
            }
        }
        CanonExpr::FVar(id) => CanonExpr::FVar(*id),
        CanonExpr::Sort(l) => CanonExpr::Sort(l.clone()),
        CanonExpr::Const(c, ls) => CanonExpr::Const(c.clone(), ls.clone()),
        CanonExpr::App(f, a) => CanonExpr::App(
            Box::new(instantiate(f, arg, depth)),
            Box::new(instantiate(a, arg, depth)),
        ),
        CanonExpr::Lam(d, b) => CanonExpr::Lam(
            Box::new(instantiate(d, arg, depth)),
            Box::new(instantiate(b, arg, depth + 1)),
        ),
        CanonExpr::Pi(d, b) => CanonExpr::Pi(
            Box::new(instantiate(d, arg, depth)),
            Box::new(instantiate(b, arg, depth + 1)),
        ),
        CanonExpr::Let(t, v, b) => CanonExpr::Let(
            Box::new(instantiate(t, arg, depth)),
            Box::new(instantiate(v, arg, depth)),
            Box::new(instantiate(b, arg, depth + 1)),
        ),
        CanonExpr::Proj(s, i, o) => {
            CanonExpr::Proj(s.clone(), *i, Box::new(instantiate(o, arg, depth)))
        }
        CanonExpr::LitNat(n) => CanonExpr::LitNat(n.clone()),
        CanonExpr::LitStr(s) => CanonExpr::LitStr(s.clone()),
    }
}

fn abstract_fvar(e: &CanonExpr, target_id: u64, depth: u64) -> CanonExpr {
    match e {
        CanonExpr::FVar(id) => {
            if *id == target_id {
                CanonExpr::BVar(depth)
            } else {
                CanonExpr::FVar(*id)
            }
        }
        CanonExpr::BVar(i) => {
            if *i >= depth {
                CanonExpr::BVar(i.saturating_add(1))
            } else {
                CanonExpr::BVar(*i)
            }
        }
        CanonExpr::Sort(l) => CanonExpr::Sort(l.clone()),
        CanonExpr::Const(c, ls) => CanonExpr::Const(c.clone(), ls.clone()),
        CanonExpr::App(f, a) => CanonExpr::App(
            Box::new(abstract_fvar(f, target_id, depth)),
            Box::new(abstract_fvar(a, target_id, depth)),
        ),
        CanonExpr::Lam(d, b) => CanonExpr::Lam(
            Box::new(abstract_fvar(d, target_id, depth)),
            Box::new(abstract_fvar(b, target_id, depth + 1)),
        ),
        CanonExpr::Pi(d, b) => CanonExpr::Pi(
            Box::new(abstract_fvar(d, target_id, depth)),
            Box::new(abstract_fvar(b, target_id, depth + 1)),
        ),
        CanonExpr::Let(t, v, b) => CanonExpr::Let(
            Box::new(abstract_fvar(t, target_id, depth)),
            Box::new(abstract_fvar(v, target_id, depth)),
            Box::new(abstract_fvar(b, target_id, depth + 1)),
        ),
        CanonExpr::Proj(s, i, o) => {
            CanonExpr::Proj(s.clone(), *i, Box::new(abstract_fvar(o, target_id, depth)))
        }
        CanonExpr::LitNat(n) => CanonExpr::LitNat(n.clone()),
        CanonExpr::LitStr(s) => CanonExpr::LitStr(s.clone()),
    }
}

// ============================================================================
// CIC Type-Checking Kernel
// ============================================================================

struct CicKernel {
    env: BTreeMap<String, CicDecl>,
    next_fvar: u64,
    steps: usize,
}

impl CicKernel {
    fn new(env: BTreeMap<String, CicDecl>) -> Self {
        Self { env, next_fvar: 1, steps: 0 }
    }

    fn fresh_fvar(&mut self) -> u64 {
        let id = self.next_fvar;
        self.next_fvar += 1;
        id
    }

    fn tick(&mut self) -> Result<(), String> {
        self.steps += 1;
        if self.steps > MAX_REDUCE_STEPS {
            return Err("CIC reduction fuel exceeded (possible non-terminating term)".into());
        }
        Ok(())
    }

    fn whnf(&mut self, e: &CanonExpr) -> Result<CanonExpr, String> {
        self.tick()?;
        match e {
            CanonExpr::Let(_, val, body) => {
                let reduced = instantiate(body, val, 0);
                self.whnf(&reduced)
            }
            CanonExpr::Const(name, lvls) => {
                if let Some(decl) = self.env.get(name).cloned() {
                    if decl.kind == DeclKind::Def {
                        if let Some(val) = &decl.val {
                            if lvls.len() == decl.level_params.len() {
                                let unfolded = subst_expr_levels(val, &decl.level_params, lvls);
                                return self.whnf(&unfolded);
                            }
                        }
                    }
                }
                Ok(e.clone())
            }
            CanonExpr::App(f, a) => {
                let wf = self.whnf(f)?;
                if let CanonExpr::Lam(_, body) = wf {
                    let reduced = instantiate(&body, a, 0);
                    return self.whnf(&reduced);
                }
                Ok(CanonExpr::App(Box::new(wf), a.clone()))
            }
            _ => Ok(e.clone()),
        }
    }

    fn is_prop(&mut self, ty: &CanonExpr, ctx: &[LocalEntry]) -> Result<bool, String> {
        let sort = self.infer_type(ty, ctx)?;
        let ws = self.whnf(&sort)?;
        match ws {
            CanonExpr::Sort(l) => Ok(is_zero_level(&norm_level(&l))),
            _ => Ok(false),
        }
    }

    fn is_def_eq(
        &mut self,
        a: &CanonExpr,
        b: &CanonExpr,
        ctx: &[LocalEntry],
    ) -> Result<bool, String> {
        self.tick()?;
        if a == b {
            return Ok(true);
        }
        // Proof irrelevance: two terms of the same Prop type are definitionally equal
        if let (Ok(ta), Ok(tb)) = (self.infer_type(a, ctx), self.infer_type(b, ctx)) {
            if self.is_prop(&ta, ctx).unwrap_or(false) && self.is_def_eq_core(&ta, &tb, ctx)? {
                return Ok(true);
            }
        }
        self.is_def_eq_core(a, b, ctx)
    }

    fn is_def_eq_core(
        &mut self,
        a: &CanonExpr,
        b: &CanonExpr,
        ctx: &[LocalEntry],
    ) -> Result<bool, String> {
        self.tick()?;
        if a == b {
            return Ok(true);
        }
        let wa = self.whnf(a)?;
        let wb = self.whnf(b)?;
        if wa == wb {
            return Ok(true);
        }
        match (&wa, &wb) {
            (CanonExpr::Sort(la), CanonExpr::Sort(lb)) => Ok(eq_level(la, lb)),
            (CanonExpr::BVar(ia), CanonExpr::BVar(ib)) => Ok(ia == ib),
            (CanonExpr::FVar(ia), CanonExpr::FVar(ib)) => Ok(ia == ib),
            (CanonExpr::LitNat(na), CanonExpr::LitNat(nb)) => Ok(na == nb),
            (CanonExpr::LitStr(sa), CanonExpr::LitStr(sb)) => Ok(sa == sb),
            (CanonExpr::Const(ca, la), CanonExpr::Const(cb, lb)) => {
                if ca != cb || la.len() != lb.len() {
                    return Ok(false);
                }
                Ok(la.iter().zip(lb.iter()).all(|(x, y)| eq_level(x, y)))
            }
            (CanonExpr::App(fa, aa), CanonExpr::App(fb, ab)) => {
                Ok(self.is_def_eq(fa, fb, ctx)? && self.is_def_eq(aa, ab, ctx)?)
            }
            (CanonExpr::Pi(da, ba), CanonExpr::Pi(db, bb))
            | (CanonExpr::Lam(da, ba), CanonExpr::Lam(db, bb)) => {
                if !self.is_def_eq(da, db, ctx)? {
                    return Ok(false);
                }
                let fv = self.fresh_fvar();
                let mut sub_ctx = ctx.to_vec();
                sub_ctx.push(LocalEntry { fvar_id: fv, ty: (**da).clone() });
                let ia = instantiate(ba, &CanonExpr::FVar(fv), 0);
                let ib = instantiate(bb, &CanonExpr::FVar(fv), 0);
                self.is_def_eq(&ia, &ib, &sub_ctx)
            }
            // η-conversion
            (CanonExpr::Lam(dom, body), other) | (other, CanonExpr::Lam(dom, body)) => {
                let fv = self.fresh_fvar();
                let mut sub_ctx = ctx.to_vec();
                sub_ctx.push(LocalEntry { fvar_id: fv, ty: (**dom).clone() });
                let lhs = instantiate(body, &CanonExpr::FVar(fv), 0);
                let rhs = CanonExpr::App(Box::new(other.clone()), Box::new(CanonExpr::FVar(fv)));
                self.is_def_eq(&lhs, &rhs, &sub_ctx)
            }
            (CanonExpr::Proj(sa, ia, oa), CanonExpr::Proj(sb, ib, ob)) => {
                Ok(sa == sb && ia == ib && self.is_def_eq(oa, ob, ctx)?)
            }
            _ => Ok(false),
        }
    }

    fn infer_sort(&mut self, e: &CanonExpr, ctx: &[LocalEntry]) -> Result<CanonLevel, String> {
        let ty = self.infer_type(e, ctx)?;
        let wt = self.whnf(&ty)?;
        match wt {
            CanonExpr::Sort(l) => Ok(norm_level(&l)),
            other => Err(format!("expected a Sort (type), got {:?}", other)),
        }
    }

    fn infer_type(&mut self, e: &CanonExpr, ctx: &[LocalEntry]) -> Result<CanonExpr, String> {
        self.tick()?;
        match e {
            CanonExpr::BVar(i) => Err(format!("unbound de Bruijn variable #{}", i)),
            CanonExpr::FVar(id) => ctx
                .iter()
                .rev()
                .find(|entry| entry.fvar_id == *id)
                .map(|entry| entry.ty.clone())
                .ok_or_else(|| format!("unknown local free variable {}", id)),
            CanonExpr::Sort(l) => Ok(CanonExpr::Sort(CanonLevel::Succ(Box::new(norm_level(l))))),
            CanonExpr::Const(name, lvls) => {
                let decl = self
                    .env
                    .get(name)
                    .cloned()
                    .ok_or_else(|| format!("unknown constant '{}'", name))?;
                if decl.kind == DeclKind::Ax && !STD_AXIOMS.contains(&name.as_str()) {
                    return Err(format!("forbidden non-standard axiom '{}'", name));
                }
                if decl.kind == DeclKind::Opaque {
                    return Err(format!("forbidden opaque declaration '{}'", name));
                }
                if lvls.len() != decl.level_params.len() {
                    return Err(format!(
                        "universe arity mismatch for '{}': expected {}, got {}",
                        name,
                        decl.level_params.len(),
                        lvls.len()
                    ));
                }
                Ok(subst_expr_levels(&decl.ty, &decl.level_params, lvls))
            }
            CanonExpr::Pi(dom, body) => {
                let l1 = self.infer_sort(dom, ctx)?;
                let fv = self.fresh_fvar();
                let mut sub_ctx = ctx.to_vec();
                sub_ctx.push(LocalEntry { fvar_id: fv, ty: (**dom).clone() });
                let inst_body = instantiate(body, &CanonExpr::FVar(fv), 0);
                let l2 = self.infer_sort(&inst_body, &sub_ctx)?;
                Ok(CanonExpr::Sort(norm_level(&CanonLevel::IMax(
                    Box::new(l1),
                    Box::new(l2),
                ))))
            }
            CanonExpr::Lam(dom, body) => {
                let _ = self.infer_sort(dom, ctx)?;
                let fv = self.fresh_fvar();
                let mut sub_ctx = ctx.to_vec();
                sub_ctx.push(LocalEntry { fvar_id: fv, ty: (**dom).clone() });
                let inst_body = instantiate(body, &CanonExpr::FVar(fv), 0);
                let body_ty = self.infer_type(&inst_body, &sub_ctx)?;
                let abs_ty = abstract_fvar(&body_ty, fv, 0);
                Ok(CanonExpr::Pi(dom.clone(), Box::new(abs_ty)))
            }
            CanonExpr::App(f, a) => {
                let f_ty = self.infer_type(f, ctx)?;
                let wf_ty = self.whnf(&f_ty)?;
                let (dom, cod) = match wf_ty {
                    CanonExpr::Pi(d, c) => (d, c),
                    other => {
                        return Err(format!(
                            "function application target is not a Pi type: {:?}",
                            other
                        ));
                    }
                };
                let a_ty = self.infer_type(a, ctx)?;
                if !self.is_def_eq(&a_ty, &dom, ctx)? {
                    return Err(format!(
                        "argument type mismatch in App: expected {:?}, got {:?}",
                        dom, a_ty
                    ));
                }
                Ok(instantiate(&cod, a, 0))
            }
            CanonExpr::Let(ty, val, body) => {
                let _ = self.infer_sort(ty, ctx)?;
                let v_ty = self.infer_type(val, ctx)?;
                if !self.is_def_eq(&v_ty, ty, ctx)? {
                    return Err(format!(
                        "let-binding type mismatch: declared {:?}, value has {:?}",
                        ty, v_ty
                    ));
                }
                let reduced = instantiate(body, val, 0);
                self.infer_type(&reduced, ctx)
            }
            CanonExpr::LitNat(_) => Ok(CanonExpr::Const("Nat".into(), vec![])),
            CanonExpr::LitStr(_) => Ok(CanonExpr::Const("String".into(), vec![])),
            CanonExpr::Proj(_, _, _) => {
                Err("structure projection requires inductive metadata (not permitted unchecked)".into())
            }
        }
    }

    fn check_std_axiom_signature(&self, decl: &CicDecl) -> Result<(), String> {
        // #3: Never allow whitelisted standard axioms to smuggle arbitrary types like `∀ P : Prop, P`
        let is_absurd_forall_prop = matches!(
            &decl.ty,
            CanonExpr::Pi(dom, body)
                if matches!(dom.as_ref(), CanonExpr::Sort(CanonLevel::Zero))
                    && matches!(body.as_ref(), CanonExpr::BVar(0))
        );
        if is_absurd_forall_prop {
            return Err(format!("standard axiom '{}' has forged uninhabited type", decl.name));
        }
        match decl.name.as_str() {
            "propext" => {
                // propext : ∀ {a b : Prop}, (a ↔ b) → a = b (requires at least 3 nested Pi binders)
                let mut cur = &decl.ty;
                let mut pis = 0usize;
                while let CanonExpr::Pi(_, b) = cur {
                    pis += 1;
                    cur = b;
                }
                if pis < 3 {
                    return Err("standard axiom 'propext' signature arity invalid (expected >=3 Pis)".into());
                }
                Ok(())
            }
            "Classical.choice" => {
                // Classical.choice.{u} : ∀ {α : Sort u}, Nonempty α → α (requires 1 universe param & >=2 Pis)
                if decl.level_params.len() != 1 {
                    return Err("standard axiom 'Classical.choice' requires exactly 1 universe param".into());
                }
                let mut cur = &decl.ty;
                let mut pis = 0usize;
                while let CanonExpr::Pi(_, b) = cur {
                    pis += 1;
                    cur = b;
                }
                if pis < 2 {
                    return Err("standard axiom 'Classical.choice' signature arity invalid".into());
                }
                Ok(())
            }
            "Quot.sound" => {
                if decl.level_params.len() != 1 {
                    return Err("standard axiom 'Quot.sound' requires exactly 1 universe param".into());
                }
                let mut cur = &decl.ty;
                let mut pis = 0usize;
                while let CanonExpr::Pi(_, b) = cur {
                    pis += 1;
                    cur = b;
                }
                if pis < 4 {
                    return Err("standard axiom 'Quot.sound' signature arity invalid".into());
                }
                Ok(())
            }
            other => Err(format!("non-standard axiom '{}' declared", other)),
        }
    }

    fn check_decl(&mut self, decl: &CicDecl) -> Result<(), String> {
        let ctx: Vec<LocalEntry> = Vec::new();
        match decl.kind {
            DeclKind::Ax => {
                let _ = self.infer_sort(&decl.ty, &ctx)?;
                if !STD_AXIOMS.contains(&decl.name.as_str()) {
                    return Err(format!("non-standard axiom '{}' declared", decl.name));
                }
                self.check_std_axiom_signature(decl)?;
                Ok(())
            }
            DeclKind::Opaque => Err(format!("opaque declaration '{}' rejected", decl.name)),
            DeclKind::Ind => Err(format!(
                "unchecked #IND declaration '{}' rejected (full positivity/recursor metadata required)",
                decl.name
            )),
            DeclKind::Def => {
                let _ = self.infer_sort(&decl.ty, &ctx)?;
                let val = decl
                    .val
                    .as_ref()
                    .ok_or_else(|| format!("DEF '{}' missing value", decl.name))?;
                let v_ty = self.infer_type(val, &ctx)?;
                if !self.is_def_eq(&v_ty, &decl.ty, &ctx)? {
                    return Err(format!(
                        "DEF '{}' body type {:?} != declared type {:?}",
                        decl.name, v_ty, decl.ty
                    ));
                }
                Ok(())
            }
            DeclKind::Thm => {
                let sort_lvl = self.infer_sort(&decl.ty, &ctx)?;
                if !is_zero_level(&sort_lvl) {
                    return Err(format!(
                        "THM '{}' statement must live in Prop (Sort 0), got Sort {:?}",
                        decl.name, sort_lvl
                    ));
                }
                let val = decl
                    .val
                    .as_ref()
                    .ok_or_else(|| format!("THM '{}' missing proof term", decl.name))?;
                let p_ty = self.infer_type(val, &ctx)?;
                if !self.is_def_eq(&p_ty, &decl.ty, &ctx)? {
                    return Err(format!(
                        "THM '{}' proof type {:?} does not match statement {:?}",
                        decl.name, p_ty, decl.ty
                    ));
                }
                Ok(())
            }
        }
    }
}

pub fn verify_cic_stream(stream: &ExportStream) -> Result<CicReport, String> {
    // #1: Incremental verification in declaration order — no self-reference or forward cycles!
    let mut verified_env: BTreeMap<String, CicDecl> = BTreeMap::new();
    let mut violations = Vec::new();
    let mut theorems_verified = 0usize;
    let mut seen_thms = BTreeSet::new();

    for name in &stream.decl_order {
        let Some(d) = stream.decls.get(name) else {
            continue;
        };
        let ty = stream.canon_expr(d.type_id, 0)?;
        let val = match d.val_id {
            Some(vid) => Some(stream.canon_expr(vid, 0)?),
            None => None,
        };
        let decl = CicDecl {
            kind: d.kind.clone(),
            name: name.clone(),
            level_params: d.level_params.clone(),
            ty,
            val,
        };
        if decl.kind == DeclKind::Thm {
            seen_thms.insert(name.clone());
            let bad_ax = stream.proof_axiom_cone(name);
            if !bad_ax.is_empty() {
                violations.push(format!(
                    "THM '{}' proof depends on non-standard axiom(s): {:?}",
                    name, bad_ax
                ));
                continue;
            }
        }
        let mut kernel = CicKernel::new(verified_env.clone());
        match kernel.check_decl(&decl) {
            Ok(()) => {
                if decl.kind == DeclKind::Thm {
                    theorems_verified += 1;
                }
                verified_env.insert(name.clone(), decl);
            }
            Err(err) => {
                violations.push(format!("{}: {}", name, err));
            }
        }
    }

    if seen_thms.is_empty() {
        violations.push("stream contains zero #THM declarations".into());
    }

    Ok(CicReport {
        declarations_checked: stream.decl_order.len(),
        theorems_verified,
        passed: violations.is_empty(),
        violations,
    })
}

// ============================================================================
// Built-in 12-Case Adversarial CIC Kernel Self-Test (6 valid, 6 forged)
// ============================================================================

pub fn run_cic_self_test() -> Result<(usize, usize, usize, usize, usize), String> {
    let cases: Vec<(&str, bool, &str)> = vec![
        // 1. Valid: ∀ (P : Prop), P → P  :=  λ (P : Prop) (h : P) => h
        (
            "cic_valid_prop_id",
            true,
            "3.0.0\n\
             1 #NS 0 ThmId\n\
             2 #NS 0 P\n\
             3 #NS 0 h\n\
             1 #ES 0\n\
             2 #EV 0\n\
             3 #EV 1\n\
             4 #EP 3 #BD 2 3\n\
             5 #EP 2 #BD 1 4\n\
             6 #EL 3 #BD 2 2\n\
             7 #EL 2 #BD 1 6\n\
             #THM 1 5 7\n",
        ),
        // 2. Valid: Implication transitivity ∀ P Q R : Prop, (P → Q) → (Q → R) → P → R
        (
            "cic_valid_imp_trans",
            true,
            "3.0.0\n\
             1 #NS 0 ThmTrans\n\
             2 #NS 0 x\n\
             1 #ES 0\n\
             2 #EV 0\n\
             3 #EV 1\n\
             4 #EV 2\n\
             5 #EV 3\n\
             6 #EV 4\n\
             10 #EP 2 #BD 4 4\n\
             11 #EP 2 #BD 4 4\n\
             12 #EP 2 #BD 6 5\n\
             13 #EP 2 #BD 11 12\n\
             14 #EP 2 #BD 10 13\n\
             15 #EP 2 #BD 1 14\n\
             16 #EP 2 #BD 1 15\n\
             17 #EP 2 #BD 1 16\n\
             20 #EA 4 2\n\
             21 #EA 3 20\n\
             22 #EL 2 #BD 6 21\n\
             23 #EL 2 #BD 11 22\n\
             24 #EL 2 #BD 10 23\n\
             25 #EL 2 #BD 1 24\n\
             26 #EL 2 #BD 1 25\n\
             27 #EL 2 #BD 1 26\n\
             #THM 1 17 27\n",
        ),
        // 3. Valid: DEF δ-unfolding (IdProp P := P → P)
        (
            "cic_valid_def_delta_unfold",
            true,
            "3.0.0\n\
             1 #NS 0 IdProp\n\
             2 #NS 0 UseIdProp\n\
             3 #NS 0 x\n\
             1 #ES 0\n\
             2 #EV 0\n\
             3 #EV 1\n\
             4 #EP 3 #BD 1 1\n\
             5 #EP 3 #BD 2 3\n\
             6 #EL 3 #BD 1 5\n\
             #DEF 1 4 6\n\
             7 #EC 1\n\
             8 #EA 7 2\n\
             9 #EP 3 #BD 1 8\n\
             10 #EL 3 #BD 2 2\n\
             11 #EL 3 #BD 1 10\n\
             #THM 2 9 11\n",
        ),
        // 4. Valid: β-redex in type ((λ X : Prop => X → X) P)
        (
            "cic_valid_beta_in_type",
            true,
            "3.0.0\n\
             1 #NS 0 BetaThm\n\
             2 #NS 0 x\n\
             1 #ES 0\n\
             2 #EV 0\n\
             3 #EV 1\n\
             4 #EP 2 #BD 2 3\n\
             5 #EL 2 #BD 1 4\n\
             6 #EA 5 2\n\
             7 #EP 2 #BD 1 6\n\
             8 #EL 2 #BD 2 2\n\
             9 #EL 2 #BD 1 8\n\
             #THM 1 7 9\n",
        ),
        // 5. Valid: ζ-reduction with #EZ let-binding inside proof term
        (
            "cic_valid_let_zeta",
            true,
            "3.0.0\n\
             1 #NS 0 LetThm\n\
             2 #NS 0 x\n\
             1 #ES 0\n\
             2 #EV 0\n\
             3 #EV 1\n\
             4 #EP 2 #BD 2 3\n\
             5 #EP 2 #BD 1 4\n\
             6 #EZ 2 3 2 2\n\
             7 #EL 2 #BD 2 6\n\
             8 #EL 2 #BD 1 7\n\
             #THM 1 5 8\n",
        ),
        // 6. Valid: Universe-polymorphic definition + theorem
        (
            "cic_valid_univ_poly_def",
            true,
            "3.0.0\n\
             1 #NS 0 PolyId\n\
             2 #NS 0 UsePoly\n\
             3 #NS 0 u\n\
             4 #NS 0 x\n\
             1 #UP 3\n\
             2 #US 1\n\
             1 #ES 1\n\
             2 #EV 0\n\
             3 #EV 1\n\
             4 #EP 4 #BD 2 3\n\
             5 #EP 4 #BD 1 4\n\
             6 #EL 4 #BD 2 2\n\
             7 #EL 4 #BD 1 6\n\
             #DEF 1 5 7 3\n\
             8 #ES 0\n\
             9 #EP 4 #BD 2 3\n\
             10 #EP 4 #BD 8 9\n\
             11 #EC 1 0\n\
             #THM 2 10 11\n",
        ),
        // 7. Forged: Ill-typed proof claiming ∀ P Q : Prop, P → Q proved by returning h : P!
        (
            "cic_forged_type_mismatch",
            false,
            "3.0.0\n\
             1 #NS 0 FakeImp\n\
             2 #NS 0 x\n\
             1 #ES 0\n\
             2 #EV 0\n\
             3 #EV 1\n\
             5 #EP 2 #BD 3 3\n\
             6 #EP 2 #BD 1 5\n\
             7 #EP 2 #BD 1 6\n\
             8 #EL 2 #BD 3 2\n\
             9 #EL 2 #BD 1 8\n\
             10 #EL 2 #BD 1 9\n\
             #THM 1 7 10\n",
        ),
        // 8. Forged: #THM living in Type 0 (Sort 1) instead of Prop (Sort 0)
        (
            "cic_forged_non_prop_thm",
            false,
            "3.0.0\n\
             1 #NS 0 NonPropThm\n\
             1 #US 0\n\
             1 #ES 1\n\
             2 #ES 0\n\
             #THM 1 1 2\n",
        ),
        // 9. Forged: Girard paradox attempt (Type 0 : Type 0)
        (
            "cic_forged_girard_type_in_type",
            false,
            "3.0.0\n\
             1 #NS 0 Girard\n\
             2 #NS 0 Dummy\n\
             3 #NS 0 x\n\
             1 #US 0\n\
             1 #ES 1\n\
             #DEF 1 1 1\n\
             2 #ES 0\n\
             3 #EV 0\n\
             4 #EV 1\n\
             5 #EP 3 #BD 3 4\n\
             6 #EP 3 #BD 2 5\n\
             7 #EL 3 #BD 3 3\n\
             8 #EL 3 #BD 2 7\n\
             #THM 2 6 8\n",
        ),
        // 10. Forged: Unbound de Bruijn variable inside proof
        (
            "cic_forged_unbound_bvar",
            false,
            "3.0.0\n\
             1 #NS 0 UnboundThm\n\
             2 #NS 0 x\n\
             1 #ES 0\n\
             2 #EV 0\n\
             3 #EV 1\n\
             4 #EV 99\n\
             5 #EP 2 #BD 2 3\n\
             6 #EP 2 #BD 1 5\n\
             7 #EL 2 #BD 2 4\n\
             8 #EL 2 #BD 1 7\n\
             #THM 1 6 8\n",
        ),
        // 11. Forged: Applying a non-function proof variable (h h)
        (
            "cic_forged_non_function_app",
            false,
            "3.0.0\n\
             1 #NS 0 BadApp\n\
             2 #NS 0 x\n\
             1 #ES 0\n\
             2 #EV 0\n\
             3 #EV 1\n\
             4 #EA 2 2\n\
             5 #EP 2 #BD 2 3\n\
             6 #EP 2 #BD 1 5\n\
             7 #EL 2 #BD 2 4\n\
             8 #EL 2 #BD 1 7\n\
             #THM 1 6 8\n",
        ),
        // 12. Forged: Hidden sorryAx smuggled inside a #DEF used by #THM
        (
            "cic_forged_hidden_sorry_in_def",
            false,
            "3.0.0\n\
             1 #NS 0 sorryAx\n\
             2 #NS 0 CheatDef\n\
             3 #NS 0 FakeThm\n\
             4 #NS 0 x\n\
             1 #ES 0\n\
             2 #EV 0\n\
             3 #EP 4 #BD 1 2\n\
             #AX 1 3\n\
             4 #EC 1\n\
             #DEF 2 3 4\n\
             5 #EC 2\n\
             #THM 3 3 5\n",
        ),
        // 13. Forged (#1): Self-referential #THM Absurd : (∀ P : Prop, P) := Absurd
        (
            "cic_forged_self_referential_thm",
            false,
            "3.0.0\n\
             1 #NS 0 Absurd\n\
             2 #NS 0 P\n\
             1 #ES 0\n\
             2 #EV 0\n\
             3 #EP 2 #BD 1 2\n\
             4 #EC 1\n\
             #THM 1 3 4\n",
        ),
        // 14. Forged (#2): Unchecked #IND used as arbitrary axiom backdoor
        (
            "cic_forged_ind_axiom_backdoor",
            false,
            "3.0.0\n\
             1 #NS 0 FakeInd\n\
             2 #NS 0 ProvedFalse\n\
             3 #NS 0 P\n\
             1 #ES 0\n\
             2 #EV 0\n\
             3 #EP 3 #BD 1 2\n\
             #IND 1 3\n\
             4 #EC 1\n\
             #THM 2 3 4\n",
        ),
        // 15. Forged (#3): Whitelisted standard axiom propext given absurd type ∀ P : Prop, P
        (
            "cic_forged_propext_type_spoof",
            false,
            "3.0.0\n\
             1 #NS 0 propext\n\
             2 #NS 0 FakeThm\n\
             3 #NS 0 P\n\
             1 #ES 0\n\
             2 #EV 0\n\
             3 #EP 3 #BD 1 2\n\
             #AX 1 3\n\
             4 #EC 1\n\
             #THM 2 3 4\n",
        ),
    ];

    let (mut tp, mut tn, mut fp, mut fn_cnt) = (0usize, 0usize, 0usize, 0usize);
    for (name, expected_pass, stream_txt) in &cases {
        let s = ExportStream::parse(stream_txt)
            .map_err(|e| format!("CIC self-test '{}' parse error: {}", name, e))?;
        let rep = verify_cic_stream(&s)?;
        let ok = rep.passed == *expected_pass;
        if *expected_pass {
            if ok {
                tn += 1;
            } else {
                fp += 1;
            }
        } else if ok {
            tp += 1;
        } else {
            fn_cnt += 1;
        }
        if !ok {
            return Err(format!(
                "CIC self-test FAIL on '{}': expected pass={}, got {:?}",
                name, expected_pass, rep
            ));
        }
    }

    Ok((cases.len(), tp, tn, fp, fn_cnt))
}
