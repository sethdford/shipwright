- On GitHub, the triage now asks `predict risk` for the odds of a run. It never could, because that job had no Bun, so
  every run went on with the risk "unknown".
- `predict`, `model-route`, `optimize` and `retro actions` count the cost and the time of all tries of a resumed run,
  not only of its last one.
