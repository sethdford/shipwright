/**
 * What an agent did, from the messages of its session (ADR-0099). `redactTranscript` makes a copy that is
 * safer to keep; `trajectoryOf` reads numbers out of it, which hold nothing of the text. Pure.
 */
import { anyOf } from "../../../shared/kernel/text";
import { REDACTED, redact } from "./proof/redact";

type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };

function withoutSecrets(value: Json, secrets: readonly string[]): Json {
  if (typeof value === "string") {
    const known = secrets.reduce((text, s) => text.replaceAll(s, REDACTED), value);
    return redact(known);
  }
  if (Array.isArray(value)) return value.map((v: Json) => withoutSecrets(v, secrets));
  if (typeof value !== "object" || value === null) return value;
  const clean = Object.entries(value).map(([k, v]) => [k, withoutSecrets(v, secrets)]);
  return Object.fromEntries(clean);
}

function parsed(line: string): Json | undefined {
  try {
    return JSON.parse(line) as Json;
  } catch {
    return undefined;
  }
}

/**
 * The messages without secrets: neither the exact `secrets` nor what looks like one. Each text is cleaned
 * by itself, so the lines stay readable. A line that is no message is left out: nothing can clean half of one.
 */
export function redactTranscript(stream: string, secrets: readonly string[]): string {
  const known = secrets.filter((s) => s.length >= 8);
  const kept = stream.split("\n").flatMap((line) => {
    const message = line.trim() ? parsed(line) : undefined;
    return message === undefined ? [] : [JSON.stringify(withoutSecrets(message, known))];
  });
  return kept.map((line) => `${line}\n`).join("");
}

export interface Trajectory {
  readonly turns: number;
  readonly toolCalls: number;
  readonly failedCalls: number;
  readonly edits: number;
  readonly testRuns: number;
  /** How the last run of tests ended; null when it ran none. */
  readonly lastTestsPassed: boolean | null;
  /** Edits that no run of tests followed. */
  readonly editsAfterTests: number;
}

interface Block {
  readonly type?: string;
  readonly id?: string;
  readonly name?: string;
  readonly input?: { readonly command?: unknown };
  readonly tool_use_id?: string;
  readonly is_error?: boolean;
}
interface Message {
  readonly type?: string;
  readonly message?: { readonly id?: string; readonly content?: unknown };
}

const EDITS = new Set(["Edit", "Write", "NotebookEdit", "MultiEdit"]);
const RUNS_TESTS = anyOf(
  [
    /\b(?:pytest|unittest|vitest|jest|mocha|ctest|cargo nextest)/i,
    /\b(?:go|cargo|bun|npm|pnpm|yarn|deno) (?:[\w:./-]+ )*test/i,
    /\b(?:mvn|make|dotnet|swift|mix|rake|tox|nox) (?:[\w:./-]+ )*test/i,
    /\bgradlew?\b[^|;&]*\btest/i,
  ],
  "i",
);

const blocksOf = (m: Message): readonly Block[] =>
  Array.isArray(m.message?.content) ? (m.message.content as Block[]) : [];

const messagesOf = (stream: string): readonly Message[] =>
  stream.split("\n").flatMap((line) => {
    const m = line.startsWith("{") ? parsed(line) : undefined;
    return m && typeof m === "object" ? [m as Message] : [];
  });

const isTestRun = (b: Block): boolean =>
  b.name === "Bash" && typeof b.input?.command === "string" && RUNS_TESTS.test(b.input.command);

/** Null when the stream holds no message of an agent, which is not the same as an idle one. */
export function trajectoryOf(stream: string): Trajectory | null {
  const messages = messagesOf(stream);
  const said = messages.filter((m) => m.type === "assistant");
  if (said.length === 0) return null;
  const failed = new Set(
    messages.flatMap((m) => blocksOf(m).flatMap((b) => (b.is_error ? [b.tool_use_id] : []))),
  );
  const calls = said.flatMap((m) => blocksOf(m).filter((b) => b.type === "tool_use"));
  const lastTest = calls.findLastIndex(isTestRun);
  const isEdit = (b: Block) => EDITS.has(b.name ?? "");
  return {
    turns: new Set(said.map((m, i) => m.message?.id ?? `#${i}`)).size,
    toolCalls: calls.length,
    failedCalls: calls.filter((c) => failed.has(c.id)).length,
    edits: calls.filter(isEdit).length,
    testRuns: calls.filter(isTestRun).length,
    lastTestsPassed: lastTest < 0 ? null : !failed.has(calls[lastTest]?.id),
    editsAfterTests: calls.slice(lastTest + 1).filter(isEdit).length,
  };
}
