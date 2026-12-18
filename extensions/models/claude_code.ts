import { z } from "npm:zod@4.3.6";
import { DEFAULT_RATIO_FLAG } from "./_lib/aggregate.ts";
import { calibrate, costCheck } from "./_lib/calibrate.ts";
import { parseClaude } from "./_lib/claude.ts";
import { loadPrices, type Prices, PricesSchema, priceCall, type Rate, RateSchema, savePrices } from "./_lib/prices.ts";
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

const Weekly = z.looseObject({ tool: z.literal("claudeCode"), week: z.string(), start: z.string(), complete: z.boolean() });
const Status = z.looseObject({ configured: z.boolean(), dir: z.string(), hint: z.string().nullable() });
const Calibration = z.object({ claude: z.record(z.string(), RateSchema), fittedAt: z.string() });
const ScanArgs = { prices: PricesSchema.optional().describe("prices.yaml as data; required when the step runs on a worker") };

/**
 * Rates come from `given` (a worker run, where repoDir is no checkout) or from prices.yaml (a local run).
 * Newly fitted rates collect in `added`; a local run also saves them to prices.yaml, as before.
 */
function build(ctx: Ctx, given: Prices | undefined, added: Record<string, Rate>) {
  return (files: string[], weeks: string[], oldest: Date, now: Date, roots: string[]) => {
    const pricesPath = `${ctx.repoDir}/${ctx.globalArgs.pricesFile}`;
    const prices = given ?? loadPrices(pricesPath);
    const { calls, costStates, skipped } = parseClaude(files, roots);
    const rates = calibrate(costStates, prices.claude);
    for (const [m, r] of Object.entries(rates)) if (!prices.claude[m]) added[m] = r;
    if (Object.keys(added).length && !given) {
      savePrices(pricesPath, { ...prices, claude: rates });
      ctx.logger.info("Added Claude model rates to {file}", { file: pricesPath });
    }
    for (const c of calls) c.costUSD = priceCall(rates, c);
    return buildSnapshots({
      tool: "claudeCode", weeks, calls, oldest, now, skipped, ratioFlag: ctx.globalArgs.ratioFlag,
      extras: (_week, start, end) => ({
        costCheck: costCheck(costStates.filter((s) => s.startTime >= start.getTime() && s.startTime < end.getTime()), rates),
      }),
    });
  };
}

/** Scan, then record any newly fitted rates as `calibration` for the prices model to merge into prices.yaml. */
async function scanAndCalibrate(
  ctx: Ctx,
  given: Prices | undefined,
  pickWeeks: Parameters<typeof scanFlow>[2],
  guard?: Parameters<typeof scanFlow>[4],
) {
  const added: Record<string, Rate> = {};
  const dirs = scanDirs(ctx.globalArgs.projectsDirs, ctx.globalArgs.projectsDir);
  const r = await scanFlow(ctx, dirs, pickWeeks, build(ctx, given, added), guard);
  if (!Object.keys(added).length) return r;
  ctx.logger.info("Fitted rates for {models}", { models: Object.keys(added).sort().join(", ") });
  const handle = await ctx.writeResource("calibration", "calibration", { claude: added, fittedAt: new Date().toISOString() });
  return { dataHandles: [...r.dataHandles, handle] };
}

export const model = {
  type: "@kagarmoe/local-ai-usage/claude-code",
  version: "2026.12.18.1",
  globalArguments: z.object({
    projectsDir: z.string().default("~/.claude/projects"),
    projectsDirs: z.array(z.string()).optional().describe(
      "Several projects dirs to scan instead of projectsDir; a * in a path segment matches any name (one per machine in the chat archive)",
    ),
    pricesFile: z.string().default("prices.yaml"),
    ratioFlag: z.number().min(0).default(DEFAULT_RATIO_FLAG).describe("Flag a per-day cache-read/output ratio above this"),
  }),
  upgrades: [
    {
      toVersion: "2026.10.09.1",
      description: "Initial baseline schema for claude-code globalArguments",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.18.1",
      description: "Adds optional ratioFlag (default 50); existing definitions need no change",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
  ],
  resources: {
    weekly: { description: "One ISO week of Claude Code usage", schema: Weekly, lifetime: "infinite", garbageCollection: 3 },
    status: { description: "Configuration check", schema: Status, lifetime: "infinite", garbageCollection: 1 },
    calibration: {
      description: "Rates fitted for Claude models that prices had no rate for; the prices model merges them",
      schema: Calibration,
      lifetime: "infinite",
      garbageCollection: 10,
    },
  },
  methods: {
    scanMissing: {
      description: "Scan every completed week that has no snapshot",
      arguments: z.object(ScanArgs),
      execute: async (args: { prices?: Prices }, ctx: Ctx) => {
        const stored = await storedWeeks(ctx);
        return scanAndCalibrate(ctx, args.prices, (o, n) => completedWeeks(o, n).filter((w) => !stored.has(w)));
      },
    },
    scan: {
      description: "Re-scan one ISO week; writes a new version",
      arguments: z.object({ week: z.string().regex(/^\d{4}-W\d{2}$/), ...ScanArgs }),
      execute: (args: { week: string; prices?: Prices }, ctx: Ctx) => scanAndCalibrate(ctx, args.prices, () => [args.week]),
    },
    rescan: {
      description: "Re-scan recent completed weeks (or the given ones); a week is replaced only if the new scan finds more calls",
      arguments: z.object({
        recent: z.number().int().min(0).default(2).describe("How many of the latest completed weeks to re-scan"),
        weeks: z.array(z.string().regex(/^\d{4}-W\d{2}$/)).optional().describe("Weeks to re-scan instead of the recent ones"),
        ...ScanArgs,
      }),
      execute: async (args: { recent: number; weeks?: string[]; prices?: Prices }, ctx: Ctx) => {
        const guard = await storedSnapshots(ctx);
        return scanAndCalibrate(ctx, args.prices, (o, n) => args.weeks ?? recentWeeks(o, n, args.recent), guard);
      },
    },
    restore: {
      description: "Restore weeks from snapshots of an earlier datastore (JSON lines); only missing or seeded weeks are replaced",
      arguments: z.object({ source: z.string().min(1).describe("Path to a JSON-lines file of weekly snapshots") }),
      execute: (args: { source: string }, ctx: Ctx) => restoreFlow(ctx, "claudeCode", args.source),
    },
    seed: {
      description: "Seed weeks with no snapshot from the published dashboard data (meta.json and weeks.jsonl)",
      arguments: z.object({ source: z.string().min(1).describe("Directory or https base URL holding meta.json and weeks.jsonl") }),
      execute: (args: { source: string }, ctx: Ctx) => seedFlow(ctx, "claudeCode", args.source),
    },
    status: {
      description: "Report whether transcripts and prices are configured",
      arguments: z.object({}),
      execute: (_args: Record<string, never>, ctx: Ctx) =>
        statusFlow(
          ctx,
          scanDirs(ctx.globalArgs.projectsDirs, ctx.globalArgs.projectsDir),
          Object.keys(loadPrices(`${ctx.repoDir}/${ctx.globalArgs.pricesFile}`).claude),
        ),
    },
  },
};
