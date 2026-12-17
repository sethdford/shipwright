import {
  type PsPane,
  type PsStore,
  parseTmuxPaneLines,
  TMUX_PS_FORMAT,
} from "../../contexts/observability";
import type { ProcessRunner } from "../../shared/kernel/ports";

/** Reads running tmux pane metadata for `shipwright ps` via ProcessRunner (argv array, never shell). */
export class TmuxPsStore implements PsStore {
  constructor(
    private readonly runner: ProcessRunner,
    private readonly clock: () => Date = () => new Date(),
  ) {}

  async listPanes(): Promise<readonly PsPane[]> {
    try {
      const res = await this.runner.run({
        argv: ["tmux", "list-panes", "-a", "-F", TMUX_PS_FORMAT],
        timeoutMs: 5_000,
      });
      if (res.exitCode !== 0 || !res.stdout) return [];
      return parseTmuxPaneLines(res.stdout);
    } catch {
      return [];
    }
  }

  now(): Date {
    return this.clock();
  }
}
