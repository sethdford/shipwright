import { findCorrections, findRules, type MinedRules, renderRule } from "../../contexts/governance";
import type { CommandContext } from "../command";
import { adapterFailure } from "../shared";
import type { GovFlags } from "./governance-flags";

const FOLDER = ".shipwright/standards";

function show(ctx: CommandContext, found: MinedRules, none: string): void {
  for (const r of found.rules) {
    ctx.io.out(`✓ ${r.title}\n    ${r.rule}`);
    for (const line of r.evidence.slice(0, 5)) ctx.io.out(`    · ${line}`);
    if (r.exceptions.length > 0) ctx.io.out(`    · exceptions: ${r.exceptions.join(", ")}`);
  }
  for (const r of found.refused) ctx.io.out(`✗ ${r.title}: not proposed, because ${r.why}`);
  if (found.rules.length === 0) ctx.io.out(none);
}

/** `shipwright governance rules`: what the repository shows to be a rule (ADR-0101). */
export async function rules(ctx: CommandContext, flags: GovFlags): Promise<number> {
  const root = flags.values["--root"] ?? ".";
  const source = { root, ref: flags.values["--ref"] ?? "HEAD" };
  const [docs, history] = [ctx.repoDocs(), ctx.repoHistory()];
  const fromReviews = flags.switches.has("--from-reviews");
  const found = fromReviews
    ? await findCorrections({ docs, history, reviews: ctx.reviewCorrections() }, source)
    : await findRules(docs, history, source);
  if (!found.ok) return adapterFailure(ctx.io, "the repository's rules", found.error);
  if (flags.switches.has("--json")) ctx.io.out(JSON.stringify(found.value));
  else {
    const none = fromReviews
      ? "No correction in the latest reviews makes a rule."
      : "No rule that this repository keeps was found.";
    show(ctx, found.value, none);
  }
  if (!flags.switches.has("--write")) return 0;
  const ws = ctx.workspace();
  for (const r of found.value.rules) {
    const path = `${root}/${FOLDER}/${r.id}.md`;
    if (await ws.exists(path)) {
      ctx.io.err(`Kept ${path}, which is there already`);
      continue;
    }
    await ws.writeText(path, renderRule(r));
    ctx.io.err(`Wrote ${path}: read it, and merge it if it is right`);
  }
  return 0;
}
