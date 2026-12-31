# What changed since the last release

One file for each change, so that two changes never meet in the same place.

- Name it `<group>-<short-name>.md`. The groups are `added`, `changed`, `deprecated`, `removed`, `fixed` and `security`.
- Write each entry as a line that starts with `- `, in words a user understands.
- Don't edit `CHANGELOG.md`. At a release, `bun run changelog 21.0.0` writes these files into it and deletes them.

`bun run docs:check` tells you when a file is not well formed.
