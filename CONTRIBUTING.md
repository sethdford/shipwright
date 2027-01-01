# Contributing to Shipwright

Thanks for contributing! Shipwright is a strict **TypeScript-on-Bun modular monolith** organized into **11 Clean Architecture / DDD bounded contexts** (71 CLI commands), enforced by executable fitness functions (`bun run arch`).

## Prerequisites

- [Bun](https://bun.sh) 1.2.19+
- `git`, `jq`, `tmux`
- Optional (for live formal verification tests): `z3` (`sudo apt-get install z3` or `brew install z3`)

## Repository Layout

```text
src/
├── contexts/<ctx>/domain/       # Pure logic — ZERO I/O, zero Node/Bun built-ins (F1)
├── contexts/<ctx>/application/  # Use cases — depend on ports only, never adapters/cli (F2)
├── contexts/<ctx>/index.ts      # Sole public import boundary for each context (F3)
├── shared/kernel/               # Result<T, E>, shared ports, durability contracts (types only)
├── adapters/                    # Only layer allowed to touch FS, processes, SQLite/Postgres, HTTP, git, Claude SDK (F5, F6)
└── cli/                         # Thin CLI subcommands wired in src/main.ts (71 commands)
dashboard/                       # Control Plane Studio frontend (dashboard/src/) + modular server routes (dashboard/routes/)
tools/arch/                      # Executable fitness rules (F1–F12), ast-grep rules, size ratchet
docs/                            # Architecture docs, ADRs (ADR-0001 to ADR-0104), switches, generated CLI reference
website/                         # Astro + Starlight documentation site & llms.txt generator
```

## Development Workflow

```bash
bun install

# Fast inner-loop verification (~15s)
bun run check:fast

# Full verification before opening a PR (mirrors CI)
bun run check
bun run dashboard:test
bun run pack:verify   # Clean-room tarball + packaged dashboard + Z3 6/6 E2E
./scripts/sw demo     # Live checks of Shipwright itself, no API key
```

### Formatting & Linting

- Format/lint `src/` and `tools/` with Biome: `./node_modules/.bin/biome check --write src tools`
- Never run Biome on `dashboard/` (it has its own TypeScript/Vite build via `bun run dashboard:build`).
- Keep Biome at **0 errors, 0 warnings, 0 infos**.

### Architecture & Safety Rules (`F1–F12`)

`bun run arch` enforces all 12 fitness rules automatically (zero baseline debt, never suppress a rule in place):

- **F1–F4:** Pure `domain/` (no I/O), `application/` never imports `adapters/` or `cli/`, contexts only import each other through `index.ts`, zero cycles.
- **F5–F6:** I/O only in `src/adapters/`, `src/main.ts`, `src/cli.ts`, `src/testing/`; Agent SDK only in `src/adapters/agent/`.
- **F7:** Keep TypeScript files `<= 300` lines and functions `<= 40` lines.
- **F8:** Tests must be hermetic using `createTestEnv()` — never touch real `$HOME`, `~/.shipwright`, or live tmux servers.
- **F9–F10:** Agents never receive GitHub tokens or permission bypasses; all GitHub mutations go through `src/adapters/github/gh-github-writer.ts` with a `FenceToken` and `IdempotencyKey`.
- **F11–F12:** No `${{ }}` inside GitHub Actions `run:` scripts (use `env:`); never build shell command strings from untrusted data.

## Documentation & Reference Sync

A change that affects what the README, the docs or the website say updates them in the same pull request. `bun run docs:check` (part of `bun run check`) catches part of this: wrong versions and counts, commands missing from the reference pages, and a release that the README or the website guides don't cover. It can't judge prose, so read the page for the feature you changed.

When adding or changing CLI flags, environment switches, website pages, or ADRs:

1. Regenerate the reference pages, the numbers in the docs, and `llms.txt`: `bun run docs:gen`
2. Document any new environment variable in [`docs/reference/switches.md`](docs/reference/switches.md) and [`website/src/content/docs/reference/configuration.mdx`](website/src/content/docs/reference/configuration.mdx)
3. Register new ADRs in both [`docs/adr/README.md`](docs/adr/README.md) and [`docs/architecture.md`](docs/architecture.md)
4. Describe what a user notices in a new file in [`changelog.d/`](changelog.d/README.md), not in `CHANGELOG.md`
5. For a new release, run `bun run changelog <version>`, add a row to "What's New" in the README and a guide to `website/src/content/docs/guides/`, with a link in `website/astro.config.mjs`

## Pull Request Checklist

- [ ] Atomic, focused change with unit/integration tests
- [ ] `bun run check` passes (`typecheck`, `lint`, `arch`, `test:ts`, `docs:check`, `port:check`, `parity`)
- [ ] `bun run dashboard:test` passes (if touching `dashboard/`)
- [ ] `bash scripts/check-version-consistency.sh` passes
- [ ] New switches, events (`config/event-schema.json`), or ADRs documented in the same PR
