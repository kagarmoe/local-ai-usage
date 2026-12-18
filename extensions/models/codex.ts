import { z } from "npm:zod@4.3.6";
import { DEFAULT_RATIO_FLAG } from "./_lib/aggregate.ts";
import { parseCodex } from "./_lib/codex.ts";
import { codexRate, loadPrices, type Prices, PricesSchema, priceCodexCall } from "./_lib/prices.ts";
import { repriceSnapshot } from "./_lib/reprice.ts";
import {
  buildSnapshots,
  type Ctx,
  logFilesIn,
  type WeeklySnapshot,
  restoreFlow,
  scanDirs,
  scanFlow,
  seedFlow,
  statusFlow,
  storedSnapshots,
  storedWeeks,
} from "./_lib/scan.ts";
import { completedWeeks, recentWeeks, weekBounds } from "./_lib/week.ts";

const Weekly = z.looseObject({ tool: z.literal("codex"), week: z.string(), start: z.string(), complete: z.boolean() });
const Status = z.looseObject({ configured: z.boolean(), dir: z.string(), hint: z.string().nullable() });
const ScanArgs = { prices: PricesSchema.optional().describe("prices.yaml as data; required when the step runs on a worker") };

const peak = (xs: (number | null)[]) => {
  const v = xs.filter((x): x is number => x !== null);
  return v.length ? Math.max(...v) : null;
};

/** Rates come from `given` (a worker run, where repoDir is no checkout) or from prices.yaml (a local run). */
function build(ctx: Ctx, given: Prices | undefined) {
  return (files: string[], weeks: string[], oldest: Date, now: Date) => {
    const prices = given ?? loadPrices(`${ctx.repoDir}/${ctx.globalArgs.pricesFile}`);
    // A rollout file can be archived twice (from sessions/ and later archived_sessions/): count it once.
    const byName = new Map<string, string>();
    for (const f of files) byName.set(f.slice(f.lastIndexOf("/") + 1), f);
    const { calls, rates, skipped } = parseCodex([...byName.values()]);
    for (const c of calls) c.costUSD = priceCodexCall(prices, c);
    return buildSnapshots({
      tool: "codex", weeks, calls, oldest, now, skipped, ratioFlag: ctx.globalArgs.ratioFlag,
      extras: (_week, start, end) => {
        const inWeek = rates.filter((r) => r.ts >= start && r.ts < end);
        return { rateLimits: { fiveHourPeakPct: peak(inWeek.map((r) => r.fiveHour)), weeklyPeakPct: peak(inWeek.map((r) => r.weekly)) } };
      },
    });
  };
}

const dirs = (ctx: Ctx) => scanDirs(ctx.globalArgs.sessionsDirs, ctx.globalArgs.sessionsDir);

export const model = {
  type: "@kagarmoe/local-ai-usage/codex",
  version: "2026.12.18.1",
  globalArguments: z.object({
    sessionsDir: z.string().default("~/.codex/sessions"),
    sessionsDirs: z.array(z.string()).optional().describe(
      "Several sessions dirs to scan instead of sessionsDir; a * in a path segment matches any name (one per machine in the chat archive)",
    ),
    pricesFile: z.string().default("prices.yaml"),
    ratioFlag: z.number().min(0).default(DEFAULT_RATIO_FLAG).describe("Flag a per-day cache-read/output ratio above this"),
  }),
  upgrades: [
    {
      toVersion: "2026.10.09.1",
      description: "Initial baseline schema for codex globalArguments",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.18.1",
      description: "Adds optional ratioFlag (default 50); existing definitions need no change",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
  ],
  resources: {
    weekly: { description: "One ISO week of Codex usage", schema: Weekly, lifetime: "infinite", garbageCollection: 3 },
    status: { description: "Configuration check", schema: Status, lifetime: "infinite", garbageCollection: 1 },
  },
  methods: {
    scanMissing: {
      description: "Scan every completed week that has no snapshot",
      arguments: z.object(ScanArgs),
      execute: async (args: { prices?: Prices }, ctx: Ctx) => {
        const stored = await storedWeeks(ctx);
        return scanFlow(ctx, dirs(ctx), (o, n) => completedWeeks(o, n).filter((w) => !stored.has(w)), build(ctx, args.prices));
      },
    },
    scan: {
      description: "Re-scan one ISO week; writes a new version",
      arguments: z.object({ week: z.string().regex(/^\d{4}-W\d{2}$/), ...ScanArgs }),
      execute: (args: { week: string; prices?: Prices }, ctx: Ctx) =>
        scanFlow(ctx, dirs(ctx), () => [args.week], build(ctx, args.prices)),
    },
    rescan: {
      description: "Re-scan recent completed weeks (or the given ones); a week is replaced only if the new scan finds more calls",
      arguments: z.object({
        recent: z.number().int().min(0).default(2).describe("How many of the latest completed weeks to re-scan"),
        weeks: z.array(z.string().regex(/^\d{4}-W\d{2}$/)).optional().describe("Weeks to re-scan instead of the recent ones"),
        ...ScanArgs,
      }),
      execute: async (args: { recent: number; weeks?: string[]; prices?: Prices }, ctx: Ctx) =>
        scanFlow(ctx, dirs(ctx), (o, n) => args.weeks ?? recentWeeks(o, n, args.recent), build(ctx, args.prices), await storedSnapshots(ctx)),
    },
    reprice: {
      description:
        "Give weeks stored without a cost one: re-scan them exactly where the logs are still there, else estimate from their per-day model totals (marked repriced). Priced weeks are left as they are.",
      arguments: z.object(ScanArgs),
      execute: async (args: { prices?: Prices }, ctx: Ctx) => {
        const prices = args.prices ?? loadPrices(`${ctx.repoDir}/${ctx.globalArgs.pricesFile}`);
        const stored = await storedSnapshots(ctx);
        const unpriced = [...stored.values()].filter((s) => s.summary && s.summary.costUSD === null).map((s) => s.week).sort();
        if (!unpriced.length) {
          ctx.logger.info("No unpriced weeks");
          return { dataHandles: [] };
        }
        // Exact first: a fresh scan with at least as many calls as the stored week has all its calls, priced.
        const exact = new Set<string>();
        const dataHandles = [];
        let fresh: WeeklySnapshot[] = [];
        try {
          const { files } = logFilesIn(dirs(ctx));
          const from = weekBounds(unpriced[0]).start;
          const paths = files.filter((f) => f.modified >= from).map((f) => f.path);
          const oldest = new Date(Math.min(...files.map((f) => f.born.getTime())));
          fresh = build(ctx, prices)(paths, unpriced, oldest, new Date());
        } catch {
          // no logs at all: everything is estimated below
        }
        for (const f of fresh) {
          const cur = stored.get(f.week)!;
          if ((f.summary?.calls ?? 0) >= (cur.summary?.calls ?? 0) && f.summary?.costUSD !== null) {
            dataHandles.push(await ctx.writeResource("weekly", `weekly-${f.week}`, { ...f, ...(cur.restored ? { restored: cur.restored } : {}) }));
            exact.add(f.week);
          }
        }
        for (const week of unpriced.filter((w) => !exact.has(w))) {
          const est = repriceSnapshot(stored.get(week)!, (model, date) => codexRate(prices, model, date.slice(0, 7)));
          if (est.summary?.costUSD === null) continue;
          dataHandles.push(await ctx.writeResource("weekly", `weekly-${week}`, est));
        }
        ctx.logger.info("Priced {n} of {total} unpriced weeks: {exact} exactly from logs, the rest estimated", {
          n: dataHandles.length,
          total: unpriced.length,
          exact: exact.size,
        });
        return { dataHandles };
      },
    },
    restore: {
      description: "Restore weeks from snapshots of an earlier datastore (JSON lines); only missing or seeded weeks are replaced",
      arguments: z.object({ source: z.string().min(1).describe("Path to a JSON-lines file of weekly snapshots") }),
      execute: (args: { source: string }, ctx: Ctx) => restoreFlow(ctx, "codex", args.source),
    },
    seed: {
      description: "Seed weeks with no snapshot from the published dashboard data (meta.json and weeks.jsonl)",
      arguments: z.object({ source: z.string().min(1).describe("Directory or https base URL holding meta.json and weeks.jsonl") }),
      execute: (args: { source: string }, ctx: Ctx) => seedFlow(ctx, "codex", args.source),
    },
    status: {
      description: "Report whether session logs and prices are configured",
      arguments: z.object({}),
      execute: (_args: Record<string, never>, ctx: Ctx) =>
        statusFlow(ctx, dirs(ctx), (() => {
          const p = loadPrices(`${ctx.repoDir}/${ctx.globalArgs.pricesFile}`);
          return [...new Set([...Object.keys(p.codex), ...Object.values(p.codexByMonth ?? {}).flatMap(Object.keys)])];
        })()),
    },
  },
};
