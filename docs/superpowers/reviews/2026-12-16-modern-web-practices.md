# Overnight review — modern web practices

- **Repo:** `kagarmoe/local-ai-usage` (worktree `/home/kimberly/repos/local-ai-usage`, branch `chore/capture-stagecraft-plan`)
- **Date:** 2026-12-16 (overnight session, PST)
- **Reviewer:** Claude (MiMo-V2.6-Flash Free), Kit overnight task, Kimberly authorized
- **Mode:** read-only audit. No code changes, no installs, no commits/pushes, no tickets assigned to `kagarmoe`.
- **Scope:** the web surface — `site/` (Vite 8 + React 19 + TypeScript SPA), `site/index.html`, `site/vercel.json`, `site/vite.config.ts`, build/test config, `.github/workflows/test.yml`, plus a read-only check of the deployed data endpoints' cache headers. The `better-interface` review is done separately; UI/visual polish issues are out of scope here.
- **Skill note:** the `modern-web-practices` skill was attempted and is **not available** in this environment (`skill(modern-web-practices)` → error). The audit used a standard modern-web-practices checklist instead: performance/bundling, security headers & CSP, third-party/privacy, data resilience, type-safety & lint gates, CI coverage, dependency hygiene, SEO/share metadata.

## Method & evidence

- Read every source file under `site/src/` (App, Nav, Charts, Drill, Heatmap, KpiCards, Section, ui/*, lib/shape|drill|apps|utils, index.css, main.tsx), plus `index.html`, `vite.config.ts`, `vercel.json`, `package.json`, all three tsconfigs, `.oxlintrc.json`, `.npmrc`, `.gitignore`, `deno.json`, `.github/workflows/test.yml`.
- Ran `npm run lint` (oxlint, read-only) — 3 warnings, exit 0.
- Measured the last local build in `site/dist/` (gitignored) with gzip sizes.
- HEAD requests to the three public data endpoints (`meta.json`, `weeks.jsonl`, `apps.json`) on the Vercel Blob host to verify cache headers. No response bodies inspected beyond headers; no secret values handled.
- Codebase graph (codebase-memory-mcp) for architecture/hotspots; `check_index_coverage` on all 19 evidence paths. Caveats: `site/src/index.css` is partially indexed (line 6 — read directly), several files report `unresolved_calls` (React/Recharts/builtin symbols not in the graph registry — all flagged files were read directly from source), `deno.json` is not tracked by the graph (read directly). Conclusions below rest on direct source reads.

## Ranked findings

| # | Severity | Finding |
|---|----------|---------|
| 1 | **High** | Site has no CI verification gate: CI runs only Deno tasks; oxlint never runs anywhere, Playwright is installed but unused, no e2e/component tests |
| 2 | **High** | TypeScript strict mode is off in both tsconfigs, and lint is two rules with no type-aware checking |
| 3 | **Medium** | One eager 618 KB (186 KB gzip) JS bundle: React + Recharts + every chart + all hidden data tables rendered on first paint, no code splitting or bundle budget |
| 4 | **Medium** | No security headers/CSP anywhere in repo config; GTM third-party script loads unconditionally with no consent path; inline script blocks a clean CSP |
| 5 | **Medium-low** | Data loading is fragile: no abort/timeout/retry, no schema or `schemaVersion` validation, one malformed JSONL line kills the dashboard, terminal error state has no retry |
| 6 | **Low** | `index.html` lacks description/canonical/Open Graph/Twitter/theme-color metadata — bare link previews for a public dashboard |
| 7 | **Low** | GTM bootstrap uses a gtag-style `js` push instead of GTM's documented `gtm.start`/`gtm.js` events — verify GA4 tags actually fire |
| 8 | **Low** | Exact pins + lockfile, but no Dependabot/Renovate: dependency drift is manual |

---

### 1. High — no CI verification gate for the site

**Evidence**

- `.github/workflows/test.yml:11-12` runs only `deno task check` and `deno task test`. `deno.json:3` shows the test task covers `extensions/` and `site/src/lib/` — good for pure logic, but nothing else.
- `site/package.json:9` defines `lint: oxlint`, but no workflow runs it. It currently reports **3 warnings** (`react/only-export-components` in `src/components/ui/button.tsx:57`, `src/components/Nav.tsx:6`, `src/components/Nav.tsx:22`) and exits 0 — warnings are invisible in every pipeline.
- `@playwright/test` is pinned (`site/package.json:27`) but there is **no** `playwright.config.*`, no `*.spec.*`/`*.e2e.*` anywhere in the repo, and no `test` script in `site/package.json`. The dashboard's actual behavior (data load, nav, drill-down, error state, dark mode, mobile layout) has zero automated coverage; only `site/src/lib/*_test.ts` runs, via Deno.
- `site/tsconfig.app.json` type-checks only during `npm run build` (`tsc -b && vite build`, `site/package.json:8`), i.e. at Vercel deploy time if the git integration is enabled — not as a PR check.

**Why it matters.** Lint regressions, broken nav/data flows, and layout breakage land silently; the only safety net is a deploy-time build failure. The Playwright dependency suggests e2e was intended and never wired up.

**Recommendation.** Add a `site` job to CI: `npm ci && npm run lint && npm run build` (make oxlint fail on warnings with `--deny-warnings` once the 3 existing warnings are fixed), and either wire up the installed Playwright for a smoke test (load `/`, assert KPIs render, one drill-down click, one error-state test with a stubbed fetch) or drop the unused dependency. Keep the Deno job as-is for `site/src/lib`.

### 2. High — TypeScript strict mode off

**Evidence.** Neither `site/tsconfig.app.json` nor `site/tsconfig.node.json` contains `"strict": true` (or `noImplicitAny`, `strictNullChecks`, `noUncheckedIndexedAccess` — grep across all tsconfigs: no matches). The Vite react-ts template these configs derive from ships `strict: true`; it was dropped here. `.oxlintrc.json` enables only `react/rules-of-hooks` and `react/only-export-components`; type-aware lint (`options.typeAware`) is documented in `site/README.md:16-30` but not enabled.

**Why it matters.** With strict off, `null`/`undefined` handling, implicit `any`, and index-access mistakes pass unchecked — and the code already leans on escape hatches that strict mode would police: non-null assertion `k[t].find(...)!` (`site/src/App.tsx:80`), `bar.payload as Row` (`site/src/components/Charts.tsx:43`), unchecked `JSON.parse` casts (`site/src/App.tsx:22-24`). The modern stack (React 19, TS 6) is only as safe as this config.

**Recommendation.** Turn on `"strict": true` in `tsconfig.app.json` first, fix what falls out, then consider `noUncheckedIndexedAccess`. Enable oxlint type-aware mode (`oxlint-tsgolint`) so type-adjacent rules run in the same lint gate as finding 1.

### 3. Medium — single eager 618 KB bundle

**Evidence** (last local build, `site/dist/`, gitignored):

- `assets/index-*.js` — **618,424 bytes raw / 185,945 gzip** — one chunk: React 19 + Recharts 3 + every dashboard component, no `React.lazy`, no `manualChunks`, no dynamic import anywhere in `site/src`.
- `assets/index-*.css` — 36,337 bytes / 7,375 gzip.
- Everything renders on first paint: KPI rows, all trend/mix/token/cost/context/rate charts, heatmap, and every chart's full data table (each `Section` renders a `<details><summary>Table</summary>` with the complete row set — `site/src/components/Section.tsx:21-35`), so DOM weight grows linearly with history.
- All of `weeks.jsonl` is fetched and parsed synchronously on the main thread (`site/src/App.tsx:23-24`, `site/src/lib/shape.ts:48`), then re-shaped on every render (no memoization of `kpis`/`modelMix`/`heatmap` results in `site/src/App.tsx:74-105`).

**Why it matters.** ~186 KB gzip of JS before first data byte, then more main-thread parse/shape work as history grows; the charts below the fold are paid for immediately. No bundle budget exists to catch regressions.

**Recommendation.** Route/component-level split (`React.lazy` for drill views and chart groups), defer off-screen chart sections, consider rendering tables only when `<details>` opens, and memoize the pure shaping calls. Add a size budget check (e.g. fail CI over a chosen gzip threshold).

### 4. Medium — no security headers or CSP; unconditional third-party script

**Evidence.**

- `site/vercel.json` contains only `ignoreCommand` and the `/data/:path*` rewrite — no `headers` block. No CSP, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, `X-Frame-Options`/`frame-ancestors`, or HSTS anywhere in the repo.
- `site/index.html:9-14` loads `https://www.googletagmanager.com/gtm.js?id=GTM-WMQCM997` on every visit, before any consent mechanism (none exists), plus an **inline** script — an inline script forces any future CSP to use nonces/hashes or `'unsafe-inline'`.
- Qualification: headers *may* be configured in the Vercel project dashboard out-of-repo; the repo alone does not produce them, and that must be verified before assuming they're absent in production.

**Why it matters.** The app is read-only and public (low direct risk), but headers are free hardening: clickjacking, MIME sniffing, referrer leakage to Google, and a CSP that would constrain any future supply-chain compromise of npm/GTM.

**Recommendation.** Add a `headers` block in `vercel.json` (or verify project-level settings): `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, `frame-ancestors 'none'`, HSTS, and a CSP. Move the inline GTM bootstrap to an external file (or hash it) before setting CSP. Gate GTM behind consent if the audience includes EU/UK visitors.

### 5. Medium-low — data loading lacks resilience and schema validation

**Evidence** (`site/src/App.tsx:16-26`).

- `fetch` has no `AbortController`, no timeout, no cleanup in the effect: in dev, StrictMode double-invokes the effect and fires duplicate requests; late responses can `setS` after unmount.
- No retry: any transient network failure shows the terminal error state (`App.tsx:39`, `<p role="alert">Could not load usage data.</p>`) with **no retry action** — reload is the only recovery.
- `JSON.parse` results are cast, never validated (`App.tsx:22-24`). `Meta.schemaVersion` exists in the type (`site/src/lib/shape.ts:22`) but is never checked — a future incompatible payload renders garbage instead of a clear version error.
- `parseWeeks` (`shape.ts:48`) maps every line through `JSON.parse` with no per-line guard: **one malformed line rejects the whole weeks payload** and takes the entire dashboard down, even though other lines are fine.
- Positive: `apps.json` is correctly treated as optional (`App.tsx:21-22`), and failed responses do surface as a visible `role="alert"` error rather than a blank page.

**Recommendation.** Abort on unmount, add one retry with backoff and a Retry button, validate `schemaVersion` and minimal shape at the boundary (a tiny guard, not a schema library), and parse JSONL line-by-line with skip-and-report instead of all-or-nothing.

### 6. Low — missing share/SEO metadata

**Evidence.** `site/index.html` has `title`, `viewport`, `lang="en"`, favicon — but no `meta description`, `canonical`, Open Graph/Twitter card tags, or `theme-color`. (Also no `<meta name="color-scheme">`, so native UI doesn't learn about the CSS dark scheme at `site/src/index.css:93`.)

**Recommendation.** Add description + OG/Twitter tags pointing at `https://ai-usage.kimberlygarmoe.com`, canonical, `theme-color`/`color-scheme`. Low priority: this is a tool, not a content site — but previews are how a public dashboard gets shared.

### 7. Low — verify the GTM bootstrap actually fires tags

**Evidence.** `site/index.html:9-14` loads `gtm.js?id=…` directly and pushes a gtag-style `gtag('js', new Date())` event. Google's documented GTM snippet pushes `gtm.start` and `gtm.js` events into `dataLayer` before loading the container script; the gtag-style `js` event is not part of that protocol.

**Recommendation.** One manual check in GTM Preview / GA4 Realtime that pageviews arrive. If they don't, replace the inline block with the official GTM snippet (which also resolves part of finding 4's inline-script problem). Flagged as *verify*, not confirmed broken — container behavior was not testable read-only.

### 8. Low — no automated dependency updates

**Evidence.** Dependency hygiene is otherwise good: exact pins everywhere (`site/package.json`), `package-lock.json` committed, `.npmrc` `save-exact=true`, current major versions (React 19.2, Vite 8.3, TS 6.0). But there is no `.github/dependabot.yml` and no Renovate config (glob found none).

**Recommendation.** Enable Dependabot for npm (site) + github-actions, grouped weekly.

---

## Strengths (keep doing)

- **Pinning:** exact versions + lockfile + `save-exact`; `node_modules` and `dist/` confirmed gitignored (`site/.gitignore:10-11`), no build artifacts committed.
- **Caching:** hashed asset filenames; data endpoints verified serving `cache-control: public, max-age=3600` with ETags (`x-vercel-cache: HIT`) as of this audit.
- **Fonts:** self-hosted Geist variable font, `font-display: swap`, per-subset `unicode-range` woff2 (only the needed subset downloads) — measured in `site/dist/assets/index-*.css`.
- **Testing that exists is real:** pure data-shaping logic (`site/src/lib/*_test.ts`) runs in CI through `deno task test`.
- **Same-origin data:** production fetches go through the Vercel rewrite, so the app never depends on CORS; the Blob URL is a public resource, not a credential.
- **Basics done right:** `StrictMode`, `lang="en"`, noscript fallback, async third-party script, `role="status"`/`role="alert"` loading and error states, chart data available as HTML tables.

## Not done / blocked / constraints honored

- **`modern-web-practices` skill unavailable** (load attempted, error returned) — substituted checklist audit, noted above.
- **No secret scanning performed** (constraint: never handle raw secret values). Manual config review found only public identifiers (Blob host URL, GTM container ID). No raw secret values were read, printed, or written.
- **Production response headers for the HTML document** were not verified (only the three data endpoints were HEAD-checked); headers configured solely in Vercel project settings are out of repo scope — flagged in finding 4 as "verify out-of-band".
- **No installs, no builds, no source changes.** Only commands run: `date`, `git status`/`ls-files`/`check-ignore`, `npm run lint` (read-only), file reads, gzip measurement, HEAD requests. This report file is the sole write.
- **swamp:** not applicable — no behavior/workflow run is part of a read-only file audit; no extension problems encountered, so no oikos issue opened.
- **Approvals/push:** chain is Agy → Claude → hold. Agy is out of quota; **Claude approval is pending, not cleared** — the Claude limit resets 03:50 PST, and the chain holds after approval. The report is left **uncommitted and unpushed** in the working tree. Nothing assigned or addressed to `kagarmoe` (nothing to her before 08:00 PST).

---

## Reconciliation with PR #61 and existing plan artifacts (read-only)

Checked read-only: **PR #61** (`chore(swamp): Capture and stagecraft, with the reconciled fix plan`, OPEN, base `main`, head `chore/capture-stagecraft-plan`), `docs/superpowers/plans/2026-12-16-reconciled-fixes.md` (Review A's fix plan + its stated reconciliation rules for this review, Review B), `models/@swamp/stagecraft/factory/local-ai-usage-fixes.yaml`, `models/@puddleworks/capture/requests/local-ai-usage-capture.yaml`, `docs/superpowers/specs/2026-10-10-dashboard-full-design.md`, `docs/superpowers/plans/2026-10-09-dashboard.md`. No tickets or Capture requests were created.

| Finding | Status | Evidence |
|---|---|---|
| **1. No site CI gate** | **Partly already planned** (PR #61) | The `local-ai-usage-fixes` factory's verify stage runs `deno task check && deno task test && (cd site && npm ci && npm run lint && npm run build)` (`factory/local-ai-usage-fixes.yaml:257-259`) — so a site lint + tsc + build gate is planned and pending merge. **Still new:** oxlint exits 0 on the 3 existing warnings and no `--deny-warnings` is planned; no GitHub Actions check on ordinary pushes/PRs outside a factory work item; no e2e at all (the 2026-10-10 design consciously scoped component tests out and made Playwright a one-time local check, `specs/2026-10-10-dashboard-full-design.md:111-113`) |
| **2. TypeScript strict off** | **New** | No occurrence of `strict`/`noImplicitAny`/`strictNullChecks` in any tsconfig, and no strict-mode item in the reconciled plan, PR #61, or the October specs/plans |
| **3. Single 618 KB bundle** | **Known, explicitly deferred** | Bundle splitting is named **out of scope** in `specs/2026-10-10-dashboard-full-design.md:117`. No fix is planned; it stays a live finding until a batch picks it up |
| **4. No security headers/CSP, GTM consent** | **New** | Nothing in the reconciled plan, PR #61, or October artifacts about CSP, response headers, or analytics consent |
| **5. Data loading resilience** | **Split: partly planned, partly new** | **Planned already:** the reload/recovery action is Review A finding 4 in the reconciled plan (`plans/2026-12-16-reconciled-fixes.md:43`); a stale-data notice from `generatedAt` is in the same batch (:54); `schemaVersion` is validated pipeline-side at render time with a wrong-version test (`plans/2026-10-09-dashboard.md:97-98,116`). **Still new:** the site never checks `schemaVersion`/shape itself, no `AbortController`/timeout, and `parseWeeks` remains all-or-nothing on one malformed JSONL line |
| **6. Missing description/OG/Twitter metadata** | **New** | Closest planned item is Review A's `document.title` follow (reconciled plan :46) — runtime title, not meta tags. No meta-description/OG item anywhere |
| **7. GTM bootstrap verification** | **New** | No mention in any plan or spec |
| **8. No Dependabot/Renovate** | **New** | No dependency-update automation in any plan, spec, or workflow |

**Split:** already-planned or partly planned — **1** (partly), **5** (partly); known and explicitly deferred — **3**; new — **2, 4, 6, 7, 8** plus the remainder of 1 and 5.

**Batch mapping under the reconciled plan's own rules** (`2026-12-16-reconciled-fixes.md`, reconciliation rule 3): the site/src parts of **5** fit batch **R1/R2**; the rest touch files no batch covers (tsconfigs, `site/vercel.json`, `site/index.html`, `.github/`) and would become a new Capture request when the chain clears. Per this turn's instruction, none was filed — nothing goes to `kagarmoe` before 08:00 PST, and approval remains pending until the Claude limit resets at 03:50 PST.
