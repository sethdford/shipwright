/** Port definitions for `shipwright launchd` process supervision. */
import type { SupervisorOs, SupervisorServicePaths } from "./domain/launchd";

export interface SupervisorPort {
  detectOs(): { readonly os: SupervisorOs; readonly rawOs: string };
  paths(): SupervisorServicePaths;
  resolveSwBinary(): Promise<string | null>;
  resolveBunBinary(): Promise<string>;
  fileExists(path: string): boolean;
  ensureDir(path: string): void;
  writeServiceFile(path: string, content: string): void;
  removeFile(path: string): void;
  launchctlLoad(plistPath: string): Promise<boolean>;
  launchctlUnload(plistPath: string): Promise<boolean>;
  launchctlList(): Promise<string>;
  systemctlUser(args: readonly string[]): Promise<boolean>;
  hasJournalctl(): Promise<boolean>;
  recentJournalLines(service: string, lines: number): Promise<readonly string[]>;
  tailJournal(service: string): Promise<number>;
  tailFileLines(path: string, lines: number): readonly string[];
  recordEvent(type: string, details: Readonly<Record<string, string>>): Promise<void>;
}

export interface LaunchdIO {
  out(text: string): void;
  err(text: string): void;
}
