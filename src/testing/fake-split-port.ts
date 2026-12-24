import type { RunCost, SplitIssue, SplitPort } from "../contexts/planning";
import type { AdapterError } from "../shared/kernel/ports";
import { err, ok, type Result } from "../shared/kernel/result";

/** A GitHub with a few issues, for split issues. `failOn` names the write that is refused. */
export class FakeSplitPort implements SplitPort {
  readonly issues = new Map<number, SplitIssue>();
  readonly comments: string[] = [];
  readonly runs = new Map<number, string[]>();
  costs: RunCost[] = [];
  intake: string | null = null;
  failOn: (write: string) => boolean = () => false;
  private next = 100;

  constructor(...issues: readonly (Partial<SplitIssue> & { readonly number: number })[]) {
    for (const i of issues) this.put({ ...i });
  }

  put(i: Partial<SplitIssue> & { readonly number: number }): void {
    const blank = { title: "A big thing", body: "", open: true, completed: false, labels: [] };
    this.issues.set(i.number, { ...blank, ...this.issues.get(i.number), ...i });
  }

  /** What GitHub does when the pull request that closes the issue is merged. */
  merge(number: number, costUsd = 2): void {
    this.put({ number, open: false, completed: true });
    this.ran(number, costUsd);
  }

  /** One announced run of the pipeline; without a cost nobody recorded it. */
  ran(number: number, costUsd?: number, waiting = false): void {
    const runId = String(5000 + [...this.runs.values()].flat().length);
    this.runs.set(number, [...(this.runs.get(number) ?? []), runId]);
    if (costUsd !== undefined) this.costs.push({ issue: number, runId, costUsd, waiting });
  }

  labels = (number: number): readonly string[] => this.issues.get(number)?.labels ?? [];

  private write<T>(name: string, act: () => T): Promise<Result<T, AdapterError>> {
    if (this.failOn(name))
      return Promise.resolve(err({ kind: "transient", message: `${name} refused` }));
    return Promise.resolve(ok(act()));
  }

  async issue(number: number): Promise<Result<SplitIssue, AdapterError>> {
    const found = this.issues.get(number);
    return found ? ok(found) : err({ kind: "not_found", message: `no issue #${number}` });
  }
  labelled(label: string) {
    return this.write(`list ${label}`, () =>
      [...this.issues.values()].filter((i) => i.labels.includes(label)).reverse(),
    );
  }
  announcedRuns(issue: number) {
    return this.write("runs", () => this.runs.get(issue) ?? []);
  }
  runCosts = async (): Promise<readonly RunCost[]> => this.costs;
  refusedByIntake() {
    return this.write("intake", () => this.intake);
  }
  ensureLabels() {
    return this.write("ensure labels", () => undefined);
  }
  createIssue(title: string, body: string, labels: readonly string[]) {
    return this.write(`create ${this.next}`, () => {
      const number = this.next++;
      this.put({ number, title, body, labels });
      return number;
    });
  }
  relabel(issue: number, add: readonly string[], remove: readonly string[]) {
    return this.write(`relabel ${issue}`, () => {
      const kept = this.labels(issue).filter((l) => !remove.includes(l) && !add.includes(l));
      this.put({ number: issue, labels: [...kept, ...add] });
    });
  }
  comment(issue: number, body: string) {
    return this.write(`comment ${issue}`, () => {
      this.comments.push(`#${issue} ${body}`);
    });
  }
  close(issue: number, comment: string) {
    return this.write(`close ${issue}`, () => {
      this.comments.push(`#${issue} ${comment}`);
      this.put({ number: issue, open: false, completed: true });
    });
  }
}
