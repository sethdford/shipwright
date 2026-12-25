import type { Durability, JournalEntry } from "../../../shared/kernel/durability";
import { ok } from "../../../shared/kernel/result";
import { DAEMON_EVENTS_STREAM } from "./daemon-journal";

/** The names of one repository's work: its queues, its issues and the orders to its daemon. */
const OWN = /^(?:issue[-:]\d|daemon:(?:issues|priority|approved|control)\b)/;
/** Claude's usage limit is one for the whole account, so every daemon goes by it. */
const ABOUT_ALL = /^daemon\.usage_limit/;

/**
 * The store as the daemon of one repository sees it when daemons of several share it. Issue #5 of
 * one repository then never meets issue #5 of another: queues, runs and orders carry the name of
 * the repository. The daemons' events stay in one stream, where each says its repository, so that
 * every view still finds them; this daemon reads only its own.
 */
export function repoScoped({ queue, journal, signals, sideEffects }: Durability, repo: string) {
  const suffix = `#${repo}`;
  const named = (name: string): string =>
    OWN.test(name) && !name.endsWith(suffix) ? `${name}${suffix}` : name;
  const mine = ({ type, data }: JournalEntry) => data.repo === repo || ABOUT_ALL.test(type);
  const scoped: Durability = {
    queue: {
      enqueue: (item) =>
        queue.enqueue({
          ...item,
          pool: named(item.pool),
          runId: named(item.runId),
          dedupeKey: named(item.dedupeKey),
          payload: { ...item.payload, repo },
        }),
      claim: (pool, workerId, leaseMs, limits) =>
        queue.claim(named(pool), workerId, leaseMs, limits),
      heartbeat: (fence, leaseMs) => queue.heartbeat(fence, leaseMs),
      complete: (fence, outcome) => queue.complete(fence, outcome),
      outcome: (workId) => queue.outcome(workId),
    },
    journal: {
      append: (fence, entry) => journal.append(fence, { ...entry, data: { ...entry.data, repo } }),
      read: async (runId, afterSeq) => {
        const rows = await journal.read(named(runId), afterSeq);
        return rows.ok && runId === DAEMON_EVENTS_STREAM ? ok(rows.value.filter(mine)) : rows;
      },
    },
    signals: {
      send: (signal) => signals.send({ ...signal, runId: named(signal.runId) }),
      take: (runId, name) => signals.take(named(runId), name),
    },
    sideEffects,
  };
  return scoped;
}
