# Contributing

Stub: the project is private and at its first slice.

- Write every change from public documentation only, and record each public document you used (URL and date read) in `docs/SOURCES.md`. Do not copy or mirror any earlier integration, even for reference.
- Run `npm ci && npm run ci` before you open a pull request. All gates must pass.
- Test mode only: no live keys, no real card data, no secrets in files, logs, fixtures or issues.
- The knowledge bundle in `okf/` is draft and carries a `stale_after` date. When that date passes, `npm run okf:check` fails on main until a human has reviewed the pages and renewed the date. That is intended.
