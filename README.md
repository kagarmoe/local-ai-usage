# local-ai-usage

Weekly Claude Code, Codex, and OpenCode token use, from local logs, tracked with [swamp](https://swamp-club.com).

- `public/summary.json`: the public, redacted weekly summary (schema in `docs/superpowers/specs/2026-10-09-local-ai-usage-design.md`). Claude Code and Codex costs are estimates at API list price; OpenCode uses its reported cost.
- Runs on swamp serve on Boudicca (`swamp-serve-local-ai-usage`, port 9444), which schedules `local-ai-usage-weekly`; the scans run on hippolyta's worker, where the logs are. Secrets come from the `oikos-serve` 1Password vault.
- Scans read the chat archive on Boudicca (`~/ai-transcripts-archive`), which oikos chat-logs fills nightly from every machine and which keeps what Claude Code prunes. A rescan of the last two weeks replaces a week only when the archive holds more calls.
- Costs are API list price estimates. Claude rates are fitted from Claude Code's own `cost-state` records. Codex calls are priced at OpenAI's list price (Standard, short context) for the month they were made: `codexByMonth` in `prices.yaml`, refreshed weekly from https://developers.openai.com/api/docs/pricing.md by the `openai-prices-weekly` workflow, and for past months from the Wayback Machine capture nearest the 1st. `codex` holds hand-entered rates, which win: `codex-auto-review` is not on OpenAI's page and is priced like gpt-5.6-luna ($0.20 input, $1.20 output per million). Weeks already priced keep their cost; `codex reprice` prices weeks stored without one, exactly from logs where they still exist, otherwise estimated from per-day model totals (marked `repriced`).
- `data/apps.json`: app chats (ChatGPT, Claude.ai, Claude Design, Muse) per week from the monthly data exports in the archive. Messages are counted; tokens are an estimate (characters / 4) and are not comparable to the measured coding-tool tokens.
- OpenCode usage is read from the archived `opencode.db` files. Token usage and cost are the values OpenCode records; the dashboard keeps project and session details private.
- History from before 2026-12 was seeded from the published dashboard data with `claude-code seed` and `codex seed`, and then restored from a backup of the earlier datastore (`claude-code restore`, `codex restore`), which brought back their private project detail.
- Tests: `deno task test`.
