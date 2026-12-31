/** Port interfaces for `shipwright doctor`. */

import type { RunDatabase } from "./application/db";

export interface DoctorIO {
  out(line: string): void;
  err(line: string): void;
}

export interface DoctorCmdResult {
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
}

export interface DoctorPort {
  home(): string;
  cwd(): string;
  env(name: string): string | undefined;
  platform(): string;
  nowIso(): string;
  nowLocal(): string;
  nowEpoch(): number;
  commandExists(name: string): boolean;
  commandPath(name: string): string | null;
  runCommand(cmd: string, args: readonly string[]): Promise<DoctorCmdResult>;
  fileExists(path: string): boolean;
  dirExists(path: string): boolean;
  isExecutable(path: string): boolean;
  isWritable(path: string): boolean;
  readTextFile(path: string): string | null;
  fileModeOctal(path: string): string | null;
  fileSizeBytes(path: string): number | null;
  listDirFiles(dir: string, suffix?: string): readonly string[];
  listSubdirs(dir: string): readonly string[];
  resolveRealDir(filePath: string): string | null;
  repoRoot(): string | null;
  scriptsDir(): string | null;
  mkdirp(dir: string): boolean;
  chmodExec(path: string): boolean;
  writeTextAtomic(path: string, content: string): boolean;
  copyFile(src: string, dest: string): boolean;
  appendText(path: string, line: string): boolean;
  pidAlive(pid: number): boolean;
  /** The database that runs write to. */
  runDatabase(): RunDatabase;
  emitEventLine(
    type: string,
    fields: Readonly<Record<string, string>>,
    line: string,
  ): Promise<void>;
}
