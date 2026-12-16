# Reconciled fix plan: local-ai-usage (2026-12-16)

Sources:

- **Review A**: the better-interfaces review and its four-part addendum (Claude, 2026-12-15).
  It covers 15 UI findings, a check that the two tools' data compare like with like, a
  proposal for the lost Claude Code logs, a chart audit and a UI sweep.
- **Review B**: the modern-web-practices review, 2026-12-16 overnight. It is in
  `docs/superpowers/reviews/2026-12-16-modern-web-practices.md`, which includes its own
  read-only reconciliation table.

Plans go through Capture (`local-ai-usage-capture`). Builds go through the stagecraft factory
`local-ai-usage-fixes`. Tonight Claude approves, and no ticket is assigned to kagarmoe before
08:00 PT.

## Reconciliation rules

1. **Duplicate findings.** When both reviews flag the same line for the same problem, it is one
   item. Keep the stronger severity and the more specific fix.
2. **Conflicting fixes.** WCAG conformance and data correctness win over pattern modernity. If
   Review B proposes a newer API (for example View Transitions, container queries or
   `@starting-style`) that touches the same component as a Review A fix, the Review A fix lands
   first and the modern pattern goes on top in a later item.
3. **New Review B findings** go into the batch that touches the same files (R1 for `site/src`
   UI, R2 for data shaping). If no batch touches those files, they become a new Capture request.
4. **Fix only what is broken.** No retheme and no chart-palette hue change without Kimberly,
   and no chart removals without Kimberly.

## Batches

| Id | Capture | Scope | Risk | Tonight |
|---|---|---|---|---|
| R1 | Safe UI and accessibility fixes | `site/src` only, no change to data meaning | low | build, PR, no merge |
| R2 | Per-tool week status | `summary.ts`, `shape.ts`, the scan's completeness; ends the combined status that hides 44K Claude Code calls | medium | build, PR, no merge |
| R3 | Alert that does not depend on the vault, plus a freshness alarm | the weekly workflow and a notify step | medium | spec only: deploying needs Boudicca serve |
| R4 | Site hardening from Review B | CI site job, strict TS, security headers, share metadata, Dependabot, data-loading resilience | low | spec; build after R1 and R2 |
| B0 | Restore the 1Password service-account token file | Boudicca ops | — | **hard blocker**: a raw secret; Kimberly does it after 08:00 |

### R1: Safe UI and accessibility fixes (Review A numbering)

- 1: give the both-tools chart grid `min-w-0`. Today it clips at 320px.
- 2: a visible focus outline that reaches 3:1 (`index.css:134`).
- 3: an event marker label that isn't clipped at 320px or at 1280px.
- 4: an error message with a way to recover (a Reload action).
- 5: scroll regions that can take focus (heatmap and tables).
- 6: unique disclosure labels ("Show data table: <chart>").
- 8: `document.title` follows the view.
- 9: `tabular-nums` and right alignment in numeric table cells.
- 10: heatmap text at 12px or larger, in rem.
- 11: a persistent `role="status"` live region.
- 12: correct plurals, and "Data as of" given in Pacific time.
- 13: no abbreviations, and clear empty states.
- 14: no hover on read-only rows; a hint on clickable bars.
- 15: remove the unused shadcn scaffolding.
- Sweep: a stale-data notice when `generatedAt` is more than 2 days old.
- Held for Kimberly: 7, the palette contrast. The fix is either darker light-theme steps or
  segment separators, and that is a colour decision.

### R2: Per-tool week status

- Each tool-week carries its own status, and the combined status is no longer used to hide
  the other tool's weeks.
- Completeness comes from the calls' own timestamps, not from file birthtimes, which the
  2026-11-29 archive rebuild reset.
- The false notice on `?week=2026-W48` goes, and W45, W47 and W48 appear in the week list.
- Remove the dead `projectsDirs` entry
  (`machines/hippolyta/ai-transcripts-archive/raw/claude_code`).
- Held for Kimberly: the `lost` state band (B6), the baseline choice (B7) and the
  cost-series labels.

### R3: An alert that does not depend on the vault, plus a freshness alarm

- When a step fails, the alert must not need the same vault as the upload. It should have a
  local fallback, at least a log file.
- Alarm when any machine's newest archived file is more than 7 days old.

### R4: Site hardening from Review B

Review B findings 1 (the remainder after the factory's verify gate), 2, 4 (headers, but not CSP),
5 (the client side), 6 and 8. These touch files no other batch covers, so under rule 3 they form
a new request. Finding 5's Reload action is already covered by R1 AC-06. Finding 3 (bundle
splitting) stays deferred, as in the 2026-10-10 design. Finding 7 (GTM protocol) and the CSP
both need a GTM check by Kimberly.

## Decisions waiting for Kimberly (after 08:00 PT)

- B0: restore the token file. This is a raw secret, so no agent handles it.
- A1: `cleanupPeriodDays` across machines (managed settings).
- B6 and B7: the `lost` band and the baseline source.
- Chart audit cuts: from 26 cards down to about 12.
- Palette contrast (finding 7).
- GTM: consent, event protocol and CSP (Review B findings 4 and 7).
- C8 and C9: recovering the lost logs from backups or the Console export. Agents never touch
  the backup drive.
