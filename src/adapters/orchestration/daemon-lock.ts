import { existsSync, linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ProcessRunner } from "../../shared/kernel/ports";
import { runOrFail } from "../process/run-or-fail";

/** Who holds the lock. The start time tells it from a later process that got the same id. */
interface Holder {
  readonly pid: number;
  readonly startedAt: string;
}

const remove = (path: string): void => {
  try {
    unlinkSync(path);
  } catch {
    // already gone
  }
};

/** One daemon per state directory. A lock whose holder died (crash, power loss) is taken over. */
export class DaemonLock {
  private readonly path: string;

  constructor(
    private readonly runner: ProcessRunner,
    private readonly stateDir: string,
  ) {
    this.path = join(stateDir, "daemon.lock");
  }

  private async startTime(pid: number): Promise<string> {
    const argv = ["ps", "-o", "lstart=", "-p", String(pid)];
    const r = await runOrFail(this.runner, { argv, timeoutMs: 5_000 });
    return r.exitCode === 0 ? r.stdout.trim() : "";
  }

  private readHolder(): Holder | null {
    if (!existsSync(this.path)) return null;
    const [pid = "", startedAt = ""] = readFileSync(this.path, "utf8").split("\n");
    return { pid: Number.parseInt(pid, 10), startedAt: startedAt.trim() };
  }

  private async isAlive({ pid, startedAt }: Holder): Promise<boolean> {
    if (!Number.isSafeInteger(pid) || pid <= 0) return false;
    try {
      process.kill(pid, 0);
    } catch {
      return false;
    }
    const now = startedAt && (await this.startTime(pid));
    return !now || now === startedAt;
  }

  /** The lock is there, but the daemon that took it is not. */
  async isStale(): Promise<boolean> {
    const holder = this.readHolder();
    return holder !== null && !(await this.isAlive(holder));
  }

  /** Takes the lock and returns how to release it, or null when a living daemon holds it. */
  async acquire(): Promise<(() => void) | null> {
    mkdirSync(this.stateDir, { recursive: true });
    if (await this.isStale()) remove(this.path);
    // Written in full under another name first: nobody can read a lock without its holder.
    const mine = `${this.path}.${process.pid}`;
    writeFileSync(mine, `${process.pid}\n${await this.startTime(process.pid)}\n`);
    try {
      linkSync(mine, this.path);
    } catch {
      return null;
    } finally {
      remove(mine);
    }
    return () => remove(this.path);
  }
}
