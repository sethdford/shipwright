/-
  Shipwright v15.0 Pillar 1 (ADR-0040): Real Lean 4.37.1 -> `lean4export` v3.0 Kernel Exporter.

  Imports the compiled `ShipwrightKernel.CicExportable` `.olean` via Lean 4's real
  `Lean.Environment` kernel API, serializes its actual `Name`, `Level`, `Expr`, `#DEF`,
  and `#THM` AST nodes into a genuine `lean4export` v3.0 wire stream, and prints it to
  stdout for independent re-typechecking by `native/dual-kernel-rs --cic-check`.
-/
import Lean

open Lean

namespace ShipwrightKernel.ExportCic

structure ExportState where
  nextName : Nat := 1
  nextLevel : Nat := 1
  nextExpr : Nat := 1
  nameIds : Std.HashMap Name Nat := {}
  levelIds : Std.HashMap Level Nat := {}
  exprIds : Std.HashMap Expr Nat := {}
  lines : Array String := #["3.0.0"]

abbrev ExportM := StateT ExportState IO

def emit (line : String) : ExportM Unit :=
  modify fun st => { st with lines := st.lines.push line }

partial def exportName (n : Name) : ExportM Nat := do
  match n with
  | .anonymous => return 0
  | _ =>
    if let some id := (← get).nameIds.get? n then
      return id
    match n with
    | .str parent s =>
      let pid ← exportName parent
      let id ← modifyGet fun st => (st.nextName, { st with nextName := st.nextName + 1 })
      emit s!"{id} #NS {pid} {s}"
      modify fun st => { st with nameIds := st.nameIds.insert n id }
      return id
    | .num parent k =>
      let pid ← exportName parent
      let id ← modifyGet fun st => (st.nextName, { st with nextName := st.nextName + 1 })
      emit s!"{id} #NI {pid} {k}"
      modify fun st => { st with nameIds := st.nameIds.insert n id }
      return id
    | .anonymous => return 0

partial def exportLevel (l : Level) : ExportM Nat := do
  match l with
  | .zero => return 0
  | _ =>
    if let some id := (← get).levelIds.get? l then
      return id
    let line ← match l with
      | .succ sub =>
        let sid ← exportLevel sub
        pure s!"#US {sid}"
      | .max a b =>
        let aid ← exportLevel a
        let bid ← exportLevel b
        pure s!"#UM {aid} {bid}"
      | .imax a b =>
        let aid ← exportLevel a
        let bid ← exportLevel b
        pure s!"#UIM {aid} {bid}"
      | .param n =>
        let nid ← exportName n
        pure s!"#UP {nid}"
      | _ => throw <| IO.userError s!"unsupported kernel level: {l}"
    let id ← modifyGet fun st => (st.nextLevel, { st with nextLevel := st.nextLevel + 1 })
    emit s!"{id} {line}"
    modify fun st => { st with levelIds := st.levelIds.insert l id }
    return id

partial def exportExpr (e : Expr) : ExportM Nat := do
  let e := e.consumeMData
  if let some id := (← get).exprIds.get? e then
    return id
  let line ← match e with
    | .bvar idx => pure s!"#EV {idx}"
    | .sort lvl =>
      let lid ← exportLevel lvl
      pure s!"#ES {lid}"
    | .const name lvls =>
      let nid ← exportName name
      let lids ← lvls.mapM exportLevel
      let lstr := String.intercalate " " (lids.map toString)
      pure (if lstr.isEmpty then s!"#EC {nid}" else s!"#EC {nid} {lstr}")
    | .app f a =>
      let fid ← exportExpr f
      let aid ← exportExpr a
      pure s!"#EA {fid} {aid}"
    | .lam bName dom body _ =>
      let bnid ← exportName bName
      let did ← exportExpr dom
      let bid ← exportExpr body
      pure s!"#EL {bnid} #BD {did} {bid}"
    | .forallE bName dom body _ =>
      let bnid ← exportName bName
      let did ← exportExpr dom
      let bid ← exportExpr body
      pure s!"#EP {bnid} #BD {did} {bid}"
    | .letE bName ty val body _ =>
      let bnid ← exportName bName
      let tid ← exportExpr ty
      let vid ← exportExpr val
      let bid ← exportExpr body
      pure s!"#EZ {bnid} {tid} {vid} {bid}"
    | _ => throw <| IO.userError s!"unsupported kernel expr in pure-CIC export: {e}"
  let id ← modifyGet fun st => (st.nextExpr, { st with nextExpr := st.nextExpr + 1 })
  emit s!"{id} {line}"
  modify fun st => { st with exprIds := st.exprIds.insert e id }
  return id

def exportDecl (env : Environment) (name : Name) : ExportM Unit := do
  let some ci := env.find? name
    | throw <| IO.userError s!"declaration not found in Lean 4 kernel env: {name}"
  let nid ← exportName name
  let tid ← exportExpr ci.type
  let lpIds ← ci.levelParams.mapM exportName
  let lpStr := String.intercalate " " (lpIds.map toString)
  let lpSuffix := if lpStr.isEmpty then "" else s!" {lpStr}"
  match ci with
  | .thmInfo info =>
    let vid ← exportExpr info.value
    emit s!"#THM {nid} {tid} {vid}{lpSuffix}"
  | .defnInfo info =>
    let vid ← exportExpr info.value
    emit s!"#DEF {nid} {tid} {vid}{lpSuffix}"
  | _ => throw <| IO.userError s!"unsupported declaration kind for {name}"

def targetDecls : List Name := [
  `ShipwrightKernel.CicExportable.fence_live_epoch_refl,
  `ShipwrightKernel.CicExportable.fence_leibniz_refl,
  `ShipwrightKernel.CicExportable.ifc_lattice_trans,
  `ShipwrightKernel.CicExportable.ifc_non_interference_contra,
  `ShipwrightKernel.CicExportable.pcc_conjunctive_merge_sound,
  `ShipwrightKernel.CicExportable.lrat_rup_chain_unsat,
  `ShipwrightKernel.CicExportable.tcb_zeta_let_preservation,
  `ShipwrightKernel.CicExportable.dual_kernel_poly_compose,
  `ShipwrightKernel.CicExportable.ifc_composed_via_def
]

def runExport : IO Unit := do
  initSearchPath (← findSysroot)
  let env ← importModules #[{ module := `ShipwrightKernel.CicExportable }] {} (trustLevel := 0)
  let (_, st) ← (targetDecls.forM (exportDecl env)).run {}
  for ln in st.lines do
    IO.println ln

end ShipwrightKernel.ExportCic

#eval ShipwrightKernel.ExportCic.runExport
