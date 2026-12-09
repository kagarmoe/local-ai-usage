# local-ai-usage

Weekly Claude Code and Codex token use, from local logs, tracked with [swamp](https://swamp-club.com).

- `public/summary.json`: the public, redacted weekly summary (schema in `docs/superpowers/specs/2026-10-09-local-ai-usage-design.md`). Costs are estimates at API list price.
- Runs on swamp serve on Boudicca (`swamp-serve-local-ai-usage`, port 9444), which schedules `local-ai-usage-weekly`; the scans run on hippolyta's worker, where the logs are. Secrets come from the `oikos-serve` 1Password vault.
- Scans read the chat archive on Boudicca (`~/ai-transcripts-archive`), which oikos chat-logs fills nightly from every machine and which keeps what Claude Code prunes. A rescan of the last two weeks replaces a week only when the archive holds more calls.
- `data/apps.json`: app chats (ChatGPT, Claude.ai, Claude Design, Muse) per week from the monthly data exports in the archive. Messages are counted; tokens are an estimate (characters / 4) and are not comparable to the measured Claude Code and Codex tokens.
- History from before 2026-12 was seeded from the published dashboard data with `claude-code seed` and `codex seed`, and then restored from a backup of the earlier datastore (`claude-code restore`, `codex restore`), which brought back their private project detail.
- Tests: `deno task test`.
