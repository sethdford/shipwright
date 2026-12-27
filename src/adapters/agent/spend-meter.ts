import { z } from "zod";
import {
  CACHE_READ_SHARE,
  CACHE_WRITE_SHARE,
  calculateTokenCost,
  longPromptFactor,
  resolveModelTier,
} from "../../contexts/intelligence";
import type { AgentUsage } from "../../shared/kernel/ports";
import { ZERO_USAGE } from "./agent-failure";

const tokens = z.number().nonnegative().catch(0);
const AssistantMessage = z.object({
  type: z.literal("assistant"),
  message: z.object({
    id: z.string(),
    model: z.string().catch(""),
    content: z.array(z.record(z.string(), z.unknown())).catch([]),
    usage: z.object({
      input_tokens: tokens,
      output_tokens: tokens,
      cache_creation_input_tokens: tokens,
      cache_read_input_tokens: tokens,
    }),
  }),
});
type Message = z.infer<typeof AssistantMessage>["message"];

const CHARS_PER_TOKEN = 4;

interface Seen extends Omit<Message, "content"> {
  readonly chars: number;
}

function charsOf(block: Record<string, unknown>): number {
  if (typeof block.text === "string") return block.text.length;
  if (typeof block.thinking === "string") return block.thinking.length;
  return block.input === undefined ? 0 : JSON.stringify(block.input).length;
}

/**
 * Adds up what a call has used while it runs. Only the last message of a call says what it cost,
 * and a call that is stopped never sends it, although every answer until then is paid for.
 *
 * It is an estimate, from list prices. An answer that was still being written is not in it. Claude
 * Code sends each content block with the count from the start of the answer, so output is measured
 * by its length.
 */
export class SpendMeter {
  private readonly seen = new Map<string, Seen>();

  add(raw: unknown): void {
    const parsed = AssistantMessage.safeParse(raw);
    if (!parsed.success) return;
    const { content, ...message } = parsed.data.message;
    const before = this.seen.get(message.id)?.chars ?? 0;
    const chars = before + content.reduce((sum, block) => sum + charsOf(block), 0);
    this.seen.set(message.id, { ...message, chars });
  }

  /** How full the context window got, when the last message of the call says how large it is. */
  context(models: Readonly<Record<string, { contextWindow?: number }>> = {}) {
    let [cachedTokens, contextPct] = [0, 0];
    for (const { model, usage } of this.seen.values()) {
      const { cache_read_input_tokens: read, cache_creation_input_tokens: written } = usage;
      const window = models[model]?.contextWindow;
      const held = usage.input_tokens + read + written;
      cachedTokens += read;
      if (window) contextPct = Math.max(contextPct, (held / window) * 100);
    }
    const pct = Math.round(contextPct * 10) / 10;
    return { cachedTokens, ...(pct > 0 ? { contextPct: pct } : {}) };
  }

  spent(): AgentUsage {
    let total = ZERO_USAGE;
    for (const { model, usage, chars } of this.seen.values()) {
      const { input_tokens: fresh } = usage;
      const [written, read] = [usage.cache_creation_input_tokens, usage.cache_read_input_tokens];
      const output = Math.max(usage.output_tokens, Math.ceil(chars / CHARS_PER_TOKEN));
      const tier = resolveModelTier(model);
      const billed = fresh + written * CACHE_WRITE_SHARE + read * CACHE_READ_SHARE[tier];
      const factor = longPromptFactor(tier, fresh + written + read);
      total = {
        ...total,
        costUsd: total.costUsd + calculateTokenCost(billed, output, model) * factor,
        inputTokens: total.inputTokens + fresh + written + read,
        outputTokens: total.outputTokens + output,
      };
    }
    return total;
  }
}

/** The messages that `--output-format=stream-json` printed, one per line. */
export function meterStream(stdout: string): SpendMeter {
  const meter = new SpendMeter();
  for (const line of stdout.split("\n")) {
    if (!line.includes('"assistant"')) continue;
    try {
      meter.add(JSON.parse(line));
    } catch {
      // The last line of a call that was stopped can be cut off.
    }
  }
  return meter;
}

/** Whether claude printed its messages, and not a plain text error. */
export const isMessageStream = (stdout: string): boolean => /^\{"type":"\w/m.test(stdout);
