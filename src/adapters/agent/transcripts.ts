import { mkdirSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { redactTranscript } from "../../contexts/quality";
import { isMessageStream } from "./spend-meter";

type Env = Readonly<Record<string, string | undefined>>;
export type KeepTranscript = (stream: string) => void;

const SECRET_NAME = /TOKEN|SECRET|PASSW|KEY|CREDENTIAL/i;
const ON = /^(?:1|true|on|yes)$/i;
const OFF = /^(?:0|false|off|no)?$/i;

/** Where `SHIPWRIGHT_TRANSCRIPTS` asks for transcripts, or null. They are off until somebody asks. */
export function transcriptFolder(env: Env): string | null {
  const asked = (env.SHIPWRIGHT_TRANSCRIPTS ?? "").trim();
  if (OFF.test(asked)) return null;
  if (isAbsolute(asked)) return asked;
  if (ON.test(asked) && env.HOME) return join(env.HOME, ".shipwright", "transcripts");
  throw new Error(
    `SHIPWRIGHT_TRANSCRIPTS is on, off or the full path of a folder, and not "${asked}"`,
  );
}

/**
 * Keeps what each agent call printed, without secrets, in a file that only this user can read (ADR-0098).
 * Undefined when nobody asked. A disk that is full must not end a run, so a failure only says so.
 */
export function transcriptKeeper(
  env: Env,
  warn: (line: string) => void = console.error,
): KeepTranscript | undefined {
  const folder = transcriptFolder(env);
  if (!folder) return undefined;
  const secrets = Object.entries(env).flatMap(([k, v]) => (v && SECRET_NAME.test(k) ? [v] : []));
  return (stream) => {
    if (!isMessageStream(stream)) return;
    try {
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      const at = new Date().toISOString().replace(/[:.]/g, "-");
      const name = `${at}-${crypto.randomUUID().slice(0, 8)}.jsonl`;
      writeFileSync(join(folder, name), redactTranscript(stream, secrets), { mode: 0o600 });
    } catch (cause) {
      warn(`  ⚠ The transcript of an agent call was not kept: ${String(cause)}`);
    }
  };
}
