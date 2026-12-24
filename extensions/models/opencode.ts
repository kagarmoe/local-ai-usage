import { z } from "npm:zod@4.3.6";
import { DEFAULT_RATIO_FLAG } from "./_lib/aggregate.ts";
import { findDbs, oldestMessage, type OpenCodeDb, type OpenCodeOptions, scanOpenCode, sessionCount } from "./_lib/opencode.ts";
import { loadPrices } from "./_lib/prices.ts";
import { repriceSnapshot } from "./_lib/reprice.ts";
import { type Ctx, shouldReplace, storedSnapshots, storedWeeks, type WeeklySnapshot } from "./_lib/scan.ts";
import { completedWeeks, recentWeeks } from "./_lib/week.ts";

const Weekly = z.looseObject({ tool: z.literal("opencode"), week: z.string(), start: z.string(), complete: z.boolean() });
const Status = z.looseObject({ configured: z.boolean(), dir: z.string(), hint: z.string().nullable() });

const dbsOf = (ctx: Ctx): OpenCodeDb[] => findDbs(ctx.globalArgs.dbPaths);
const optsOf = (ctx: Ctx): OpenCodeOptions => ({
  skipProviders: ctx.globalArgs.skipProviders,
  tolerancePct: ctx.globalArgs.tolerancePct,
  toleranceFloor: ctx.globalArgs.toleranceFloor,
  ratioFlag: ctx.globalArgs.ratioFlag,
});

/** Pick weeks, scan them, write a `weekly` resource per week (with `guard`, only weeks that found more calls). */
async function scanWeeks(ctx: Ctx, pick: (oldest: Date, now: Date) => string[], guard?: Map<string, WeeklySnapshot>) {
  const dbs = dbsOf(ctx);
  const oldest = oldestMessage(dbs);
  if (!dbs.length || !oldest) {
    ctx.logger.info("No OpenCode databases with messages in {dir}", { dir: ctx.globalArgs.dbPaths.join(", ") });
    return { dataHandles: [] };
  }
  const now = new Date();
  const weeks = pick(oldest, now);
  if (!weeks.length) {
    ctx.logger.info("No missing weeks");
    return { dataHandles: [] };
  }
  const pricesPath = ctx.globalArgs.pricesFile as string | undefined;
  const prices = pricesPath ? loadPrices(`${ctx.repoDir}/${pricesPath}`) : null;
  const rate = prices
    ? (model: string, date: string) => {
      const month = date.slice(0, 7);
      const base = model.includes("/") ? model.split("/").slice(1).join("/") : model;
      return prices.claude[model] ?? prices.claude[base] ?? prices.codex[model] ?? prices.codex[base] ??
        prices.codexByMonth?.[month]?.[model] ?? prices.codexByMonth?.[month]?.[base] ?? null;
    }
    : null;
  const dataHandles = [];
  let kept = 0;
  for (const rawSnap of scanOpenCode(dbs, weeks, now, optsOf(ctx), oldest)) {
    const s = rate ? repriceSnapshot(rawSnap, rate) : rawSnap;
    if (guard && !shouldReplace(guard.get(s.week), s)) {
      kept++;
      continue;
    }
    for (const [host, days] of Object.entries(s.reconcile ?? {})) {
      for (const d of days.filter((x) => !x.withinTolerance)) {
        ctx.logger.info("OpenCode {host} {date} is outside tolerance: leftover {pct} percent", { host, date: d.date, pct: JSON.stringify(d.pct) });
      }
    }
    dataHandles.push(await ctx.writeResource("weekly", `weekly-${s.week}`, s));
  }
  ctx.logger.info("Wrote {n} weekly snapshots{kept}", { n: dataHandles.length, kept: kept ? `, kept ${kept} stored week(s) with more calls` : "" });
  return { dataHandles };
}

export const model = {
  type: "@kagarmoe/local-ai-usage/opencode",
  version: "2026.12.18.1",
  globalArguments: z.object({
    dbPaths: z.array(z.string()).default(["~/ai-transcripts-archive/machines/*/opencode/opencode-db/opencode.db"]).describe(
      "OpenCode databases to read; a * in a directory segment matches any name (one per machine in the chat archive). The host is the segment after machines/",
    ),
    skipProviders: z.array(z.string()).default(["claude-agent"]).describe(
      "OpenCode providers whose rows are not counted, because another scanner counts them (claude-agent turns are in Claude Code's logs)",
    ),
    tolerancePct: z.number().min(0).default(5).describe("Allowed leftover per field, in percent of the session totals"),
    toleranceFloor: z.number().int().min(0).default(10_000).describe("A field whose session total is below this many tokens cannot fail the tolerance"),
    ratioFlag: z.number().min(0).default(DEFAULT_RATIO_FLAG).describe("Flag a cache-read/output ratio above this"),
    pricesFile: z.string().optional().describe("Optional prices.yaml path relative to repoDir for pricing OpenCode scans"),
  }),
  upgrades: [
    {
      toVersion: "2026.12.18.1",
      description: "Initial baseline schema for opencode globalArguments",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
  ],
  resources: {
    weekly: { description: "One ISO week of OpenCode usage", schema: Weekly, lifetime: "infinite", garbageCollection: 3 },
    status: { description: "Configuration check", schema: Status, lifetime: "infinite", garbageCollection: 1 },
  },
  methods: {
    scanMissing: {
      description: "Scan every completed week that has no snapshot",
      arguments: z.object({}),
      execute: async (_args: Record<string, never>, ctx: Ctx) => {
        const stored = await storedWeeks(ctx);
        return scanWeeks(ctx, (o, n) => completedWeeks(o, n).filter((w) => !stored.has(w)));
      },
    },
    scan: {
      description: "Re-scan one ISO week; writes a new version",
      arguments: z.object({ week: z.string().regex(/^\d{4}-W\d{2}$/) }),
      execute: (args: { week: string }, ctx: Ctx) => scanWeeks(ctx, () => [args.week]),
    },
    rescan: {
      description: "Re-scan recent completed weeks (or the given ones); a week is replaced only if the new scan finds more calls",
      arguments: z.object({
        recent: z.number().int().min(0).default(2).describe("How many of the latest completed weeks to re-scan"),
        weeks: z.array(z.string().regex(/^\d{4}-W\d{2}$/)).optional().describe("Weeks to re-scan instead of the recent ones"),
      }),
      execute: async (args: { recent: number; weeks?: string[] }, ctx: Ctx) =>
        scanWeeks(ctx, (o, n) => args.weeks ?? recentWeeks(o, n, args.recent), await storedSnapshots(ctx)),
    },
    status: {
      description: "Report which OpenCode databases are found",
      arguments: z.object({}),
      execute: async (_args: Record<string, never>, ctx: Ctx) => {
        const dbs = dbsOf(ctx);
        const oldest = oldestMessage(dbs);
        const dir = ctx.globalArgs.dbPaths.join(", ");
        const data = {
          configured: dbs.length > 0,
          dir,
          dbs: dbs.map((db) => ({ host: db.host, path: db.path, sessions: sessionCount(db), oldest: oldestMessage([db])?.toISOString() ?? null })),
          oldest: oldest ? oldest.toISOString() : null,
          hint: dbs.length ? null : `No OpenCode database matches ${dir}. Set dbPaths to the archived opencode.db files.`,
        };
        return { dataHandles: [await ctx.writeResource("status", "status", data)] };
      },
    },
  },
};
