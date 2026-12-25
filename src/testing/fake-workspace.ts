/** A WorkspaceStore in memory: files, answers of programs, and what was started. */
import type { ProcessResult, WorkspaceStore } from "../shared/kernel/ports";
import type { RunEvent } from "../shared/kernel/run-history";

export type FakeAnswer = Partial<ProcessResult> | undefined;

export interface FakeWorkspaceOptions {
  readonly files?: Readonly<Record<string, string>>;
  readonly env?: Readonly<Record<string, string>>;
  readonly events?: readonly RunEvent[];
  /** What a program answers. Without an answer it fails, as a missing program does. */
  readonly answer?: (argv: readonly string[]) => FakeAnswer;
}

function recorder() {
  const said: string[] = [];
  const complained: string[] = [];
  const io = {
    out: (line: string) => void said.push(line),
    err: (line: string) => void complained.push(line),
    sleep: async () => {},
  };
  /** What was printed since the last call. */
  const output = () => said.splice(0).join("\n");
  const errors = () => complained.splice(0).join("\n");
  return { io, output, errors };
}

export function fakeWorkspace(options: FakeWorkspaceOptions = {}) {
  const files = new Map(Object.entries(options.files ?? {}));
  const ran: (readonly string[])[] = [];
  const spawned: (readonly string[])[] = [];
  const under = (dir: string) => {
    const paths = [...files.keys()].filter((path) => path.startsWith(`${dir}/`));
    return [...new Set(paths.map((path) => path.slice(dir.length + 1).split("/")[0] ?? ""))];
  };
  const ws: WorkspaceStore = {
    home: "/home",
    cwd: "/repo",
    packageRoot: "/pkg",
    env: options.env ?? {},
    runEvents: async () => options.events ?? [],
    readText: async (path) => files.get(path) ?? null,
    writeText: async (path, text) => void files.set(path, text),
    appendText: async (path, text) => void files.set(path, (files.get(path) ?? "") + text),
    exists: async (path) => files.has(path) || under(path).length > 0,
    listDir: async (dir) => under(dir).sort((a, b) => a.localeCompare(b)),
    remove: async (path) => void files.delete(path),
    run: async (argv) => {
      ran.push(argv);
      const answer = options.answer?.(argv) ?? { exitCode: 127, stderr: `${argv[0]}: not found` };
      return { exitCode: 0, stdout: "", stderr: "", timedOut: false, ...answer };
    },
    spawnDetached: async (argv) => {
      spawned.push(argv);
      return 4242;
    },
  };
  return { ws, files, ran, spawned, ...recorder() };
}
