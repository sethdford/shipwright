# 0065. The dashboard asks shipwright for the runs

Status: accepted
Date: 2026-12-24

## Context

The web dashboard read the files of the bash daemon: `daemon-state.json`, `costs.json`, `budget.json` and
`events.jsonl`. The TypeScript daemon writes none of them. So the page said that the daemon was stopped, with
no runs, no cost and no budget, while `shipwright status` showed all of it. The emergency brake and the
buttons of a run found nothing to stop, and they would also have refused the process, because they knew only
the command line of the bash pipeline. Webhook notifications were never sent.

The dashboard may not import `src/` (F3), and a second reader of the run journal in it had already drifted
from the first: it saw one stream of the journal and missed the stages and the ledger.

## Decision

1. **One reader.** `shipwright dashboard feed` prints what the page needs about runs, as JSON, from the same run
   history as every other command. The dashboard has no reader of the journal of its own.
2. The page keeps the last answer, shows it at once, and asks for a newer one when it is over three seconds
   old and someone looks. A failed read keeps the last answer and is written to the dashboard's log.
3. **Stopping asks again first.** The emergency brake and the pause, resume and stop of a run wait for a fresh
   answer, so that they see a run that has just started.
4. The files of the bash daemon count only where the feed has nothing to say.

## Consequences

- A change of where run state lives needs no change in the dashboard.
- An open page starts one short process every three seconds or so; a closed one starts none, unless webhook
  notifications are on, which look every ten seconds.
