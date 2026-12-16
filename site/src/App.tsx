import { useEffect, useRef, useState } from "react";
import { AppChatsCard, BothTools, ContextCard, CostCard, MixCard, RateLimits, TokensCard, Trend } from "@/components/Charts";
import { Breadcrumb, DayView, MeasureSwitch, WeekList, WeekView } from "@/components/Drill";
import { Heatmap } from "@/components/Heatmap";
import { KpiRows } from "@/components/KpiCards";
import { NavProvider, useGo, useLocationSearch } from "@/components/Nav";
import { appRows, appTotals, type Apps } from "@/lib/apps";
import { days, drillWeeks, href, parseView, type Nav } from "@/lib/drill";
import { formatPacific, isStale } from "@/lib/format";
import { cacheReadPct, heatmap, kpis, modelMix, parseWeeks, span, tokenRows, TOOL_NAMES, TOOLS, weekly, WHICH, type Measure, type Meta, type Row, type Week } from "@/lib/shape";

/** After this many days without a change to the usage data, the page says no new usage has been recorded. */
const STALE_DAYS = 7;
const TITLE = "AI usage";

type State = { status: "loading" } | { status: "error" } | { status: "ok"; meta: Meta; weeks: Week[]; apps: Apps | null; stale: boolean };

export default function App() {
  const [s, setS] = useState<State>({ status: "loading" });
  const [search, go] = useLocationSearch();
  useEffect(() => {
    const get = (p: string) => fetch(p).then((r) => {
      if (!r.ok) throw new Error(`${p}: ${r.status}`);
      return r.text();
    });
    // data/apps.json is optional: the dashboard works without the app chats series.
    const apps = get("/data/apps.json").then((t) => JSON.parse(t) as Apps, () => null);
    Promise.all([get("/data/meta.json"), get("/data/weeks.jsonl"), apps])
      .then(([m, w, a]) => {
        const meta: Meta = JSON.parse(m);
        setS({ status: "ok", meta, weeks: parseWeeks(w), apps: a, stale: isStale(meta.generatedAt, Date.now(), STALE_DAYS) });
      })
      .catch(() => setS({ status: "error" }));
  }, []);
  // Loaded views set their own title in Routed.
  useEffect(() => {
    if (s.status !== "ok") document.title = s.status === "loading" ? `Loading · ${TITLE}` : `Could not load usage data · ${TITLE}`;
  }, [s.status]);
  const nav = s.status === "ok" ? parseView(search, s.weeks) : null;
  const changed = s.status === "ok" ? formatPacific(s.meta.generatedAt) : null;
  // One live region for every status message. It is always in the page, so screen readers announce text set into it later.
  const notices = s.status === "loading" ? ["Loading usage data…"]
    : s.status === "error" ? ["Could not load usage data. Check your connection, then reload the page."]
    : [
      ...(nav?.notice ? [nav.notice] : []),
      ...(s.stale ? [`No new usage recorded since ${changed} PT.`] : []),
    ];
  return (
    <NavProvider go={go}>
      <main className="mx-auto max-w-6xl space-y-6 p-4 sm:p-8">
        <header className="space-y-2">
          <h1 className="text-2xl font-semibold">AI usage: Claude Code and Codex</h1>
          {s.status === "ok" && (
            <p className="text-sm text-muted-foreground">
              Token use per week against the baseline ({s.meta.baseline.label}). Usage data last changed {changed} PT.
            </p>
          )}
          <div role="status" className="space-y-2">
            {notices.map((n) => <p key={n} className={s.status === "loading" ? undefined : "rounded-md border px-3 py-2 text-sm"}>{n}</p>)}
          </div>
          {s.status === "error" && (
            <button type="button" onClick={() => location.reload()} className="rounded-md border px-3 py-1 text-sm hover:bg-muted">Reload</button>
          )}
        </header>
        {s.status === "ok" && nav && <Routed meta={s.meta} weeks={s.weeks} apps={s.apps} nav={nav} />}
      </main>
    </NavProvider>
  );
}

function Routed({ meta, weeks, apps, nav: { view, by } }: { meta: Meta; weeks: Week[]; apps: Apps | null; nav: Nav }) {
  const heading = useRef<HTMLHeadingElement>(null), shown = useRef<string | null>(null);
  const week = view.level === "overview" ? null : view.week.week;
  const day = view.level === "day" ? days(view.week).find((d) => d.date === view.day) ?? null : null;
  const key = `${week}/${day?.date}`, title = day ? `${day.label}, ${week}` : week ?? "All weeks";
  useEffect(() => {
    document.title = `${title} · ${TITLE}`;
  }, [title]);
  // After navigating to another view, move focus to its heading. Not on first load, and not when only the measure changes.
  useEffect(() => {
    if (shown.current !== null && shown.current !== key) heading.current?.focus();
    shown.current = key;
  }, [key]);
  const crumbs = week === null ? [] : [
    { label: "All weeks", to: href({ by }) },
    { label: week, to: href({ week, by }) },
    ...(day ? [{ label: day.label, to: href({ week, day: day.date, by }) }] : []),
  ];
  return (
    <>
      {crumbs.length > 0 && <Breadcrumb items={crumbs} />}
      <h2 ref={heading} tabIndex={-1} className="text-xl font-semibold focus:outline-none">{title}</h2>
      {view.level === "overview" && <Overview meta={meta} weeks={weeks} by={by} />}
      {view.level === "overview" && <AppChats apps={apps} />}
      {view.level === "week" && <WeekView weeks={weeks} w={view.week} by={by} />}
      {view.level === "day" && <DayView weeks={weeks} w={view.week} day={view.day} by={by} />}
    </>
  );
}

function Overview({ meta, weeks, by }: { meta: Meta; weeks: Week[]; by: Measure }) {
  const go = useGo(), k = kpis(weeks, meta), open = (r: Row) => go(href({ week: String(r.week), by }));
  return (
    <>
      <KpiRows k={k} />
      <div className="grid gap-6 lg:grid-cols-2">
        {TOOLS.map((t) => <Trend key={t} weeks={weeks} meta={meta} tool={t} kpi={k[t].find((x) => x.label === "Input per day")!} />)}
      </div>
      <BothTools weeks={weeks} />
      <MeasureSwitch by={by} to={(m) => href({ by: m })} />
      <div className="grid gap-6 lg:grid-cols-2">
        {WHICH.flatMap((which) => TOOLS.map((t) => {
          const mix = modelMix(weeks, t, by, which);
          return <MixCard key={t + which} tool={t} by={by} which={which} mix={mix} x="week" scope={`for ${span(mix.rows)}`} onSelect={open} />;
        }))}
        {TOOLS.map((t) => {
          const data = tokenRows(weeks, t), pct = cacheReadPct(weeks, t);
          const title = pct === null ? undefined : `${pct}% of ${TOOL_NAMES[t]} input is cache reads`;
          return <TokensCard key={t} tool={t} data={data} x="week" scope={`for ${span(data.rows)}`} title={title} onSelect={open} />;
        })}
        {TOOLS.map((t) => {
          const rows = weekly(weeks, t, "cost", (w) => w.costUSD);
          return <CostCard key={t} tool={t} rows={rows} x="week" scope={`for ${span(rows)}`} onSelect={open} />;
        })}
        {TOOLS.map((t) => <ContextCard key={t} weeks={weeks} tool={t} baseline={meta.baseline[t]?.peakContext ?? null} />)}
        <RateLimits weeks={weeks} />
      </div>
      <Heatmap grid={heatmap(weeks)} scope="summed over all complete weeks" />
      <WeekList weeks={drillWeeks(weeks)} by={by} />
    </>
  );
}

/** App chats from the monthly data exports: estimated, so kept apart from the measured tool series. */
function AppChats({ apps }: { apps: Apps | null }) {
  if (!apps || apps.weeks.length === 0) return null;
  const totals = appTotals(apps, "messages");
  return (
    <section aria-labelledby="app-chats" className="space-y-4">
      <h2 id="app-chats" className="text-xl font-semibold">App chats (estimated)</h2>
      <p className="text-sm text-muted-foreground">
        Chats in the ChatGPT, Claude and Muse apps, from their data exports ({totals.map((t) => `${t.label} ${t.total.toLocaleString()}`).join(", ")} messages).
        The exports have no token counts, so tokens are estimated from text length and are not comparable to the Claude Code and Codex numbers above.
      </p>
      <div className="grid gap-6 lg:grid-cols-2">
        <AppChatsCard data={appRows(apps, "messages")} measure="messages" charsPerToken={apps.charsPerToken} />
        <AppChatsCard data={appRows(apps, "estTokens")} measure="estTokens" charsPerToken={apps.charsPerToken} />
      </div>
    </section>
  );
}
