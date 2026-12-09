import { z } from "npm:zod@4.3.6";
import { parseCodex } from "./_lib/codex.ts";
import { loadPrices, type Prices, PricesSchema, priceCall } from "./_lib/prices.ts";
import {
  buildSnapshots,
  type Ctx,
  restoreFlow,
  scanDirs,
  scanFlow,
  seedFlow,
  statusFlow,
  storedSnapshots,
  storedWeeks,
} from "./_lib/scan.ts";
import { completedWeeks, recentWeeks } from "./_lib/week.ts";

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
    const priceTable = (given ?? loadPrices(`${ctx.repoDir}/${ctx.globalArgs.pricesFile}`)).codex;
    // A rollout file can be archived twice (from sessions/ and later archived_sessions/): count it once.
    const byName = new Map<string, string>();
    for (const f of files) byName.set(f.slice(f.lastIndexOf("/") + 1), f);
    const { calls, rates, skipped } = parseCodex([...byName.values()]);
    for (const c of calls) c.costUSD = priceCall(priceTable, c);
    return buildSnapshots({
      tool: "codex", weeks, calls, oldest, now, skipped,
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
  version: "2026.10.09.1",
  globalArguments: z.object({
    sessionsDir: z.string().default("~/.codex/sessions"),
    sessionsDirs: z.array(z.string()).optional().describe(
      "Several sessions dirs to scan instead of sessionsDir; a * in a path segment matches any name (one per machine in the chat archive)",
    ),
    pricesFile: z.string().default("prices.yaml"),
  }),
  upgrades: [
    {
      toVersion: "2026.10.09.1",
      description: "Initial baseline schema for codex globalArguments",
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
        statusFlow(ctx, dirs(ctx), Object.keys(loadPrices(`${ctx.repoDir}/${ctx.globalArgs.pricesFile}`).codex)),
    },
  },
};
