# local-ai-usage

Weekly Claude Code and Codex token use, from local logs, tracked with [swamp](https://swamp-club.com).

- `public/summary.json`: the public, redacted weekly summary (schema in `docs/superpowers/specs/2026-10-09-local-ai-usage-design.md`). Costs are estimates at API list price.
- Runs on swamp serve on Boudicca (`swamp-serve-local-ai-usage`, port 9444), which schedules `local-ai-usage-weekly`; the scans run on hippolyta's worker, where the logs are. Secrets come from the `oikos-serve` 1Password vault.
- History from before 2026-12 was seeded from the published dashboard data with `claude-code seed` and `codex seed`, so those weeks have no private project detail.
- Tests: `deno task test`.
