import { z } from "npm:zod@4.3.6";
import { checkFreshness, failureRecord } from "./_lib/archive_health.ts";
import { type Ctx, expandHome } from "./_lib/scan.ts";

/**
 * Signals that do not depend on the vault: whether each machine's transcript archive is still being filled, and a
 * record of every failed weekly run. Both are swamp data on the serve host, so a 1Password outage cannot hide them.
 * A new type because no local or registry type covers archive freshness (swamp extension search freshness).
 */
export const model = {
  type: "@kagarmoe/local-ai-usage/archive-health",
  version: "2026.12.16.1",
  globalArguments: z.object({
    root: z.string().default("~/ai-transcripts-archive/machines").describe("One folder per machine"),
    maxAgeDays: z.number().positive().default(7).describe("Alarm when a machine's newest file is older than this"),
  }),
  upgrades: [
    {
      toVersion: "2026.12.16.1",
      description: "Initial baseline schema for archive-health globalArguments",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
  ],
  resources: {
    freshness: {
      description: "Each machine's newest archived file and whether it is past the limit",
      schema: z.looseObject({ alarm: z.boolean(), machines: z.array(z.unknown()) }),
      lifetime: "infinite",
      garbageCollection: 60,
    },
    failure: {
      description: "A failed weekly run or a stale archive, named by run id",
      schema: z.looseObject({ kind: z.string(), workflow: z.string(), runId: z.string(), at: z.string() }),
      lifetime: "infinite",
      garbageCollection: 60,
    },
  },
  methods: {
    freshness: {
      description: "Record each machine's archive freshness; when any is stale, also record a stale-archive failure. Never fails the run",
      arguments: z.object({
        workflow: z.string().default("manual"),
        runId: z.string().default("manual").describe("Names the stale-archive record: stale-<runId>"),
      }),
      execute: async (args: { workflow: string; runId: string }, ctx: Ctx) => {
        const now = new Date();
        const f = checkFreshness(expandHome(ctx.globalArgs.root), ctx.globalArgs.maxAgeDays, now);
        const stale = f.machines.filter((m) => m.alarm).map((m) => m.machine);
        ctx.logger.info("Archive freshness: {alarm}; stale: {stale}", { alarm: f.alarm ? "ALARM" : "ok", stale: stale.join(", ") || f.error || "none" });
        const handles = [await ctx.writeResource("freshness", "freshness", f)];
        if (f.alarm) {
          const r = failureRecord({ kind: "stale-archive", workflow: args.workflow, runId: args.runId, now, stale: f.error ? [f.error] : stale });
          handles.push(await ctx.writeResource("failure", `stale-${args.runId}`, r));
        }
        return { dataHandles: handles };
      },
    },
    recordFailure: {
      description: "Record that a workflow run failed, with the command that shows the failing step",
      arguments: z.object({ workflow: z.string(), runId: z.string() }),
      execute: async (args: { workflow: string; runId: string }, ctx: Ctx) => {
        const r = failureRecord({ kind: "workflow-failed", workflow: args.workflow, runId: args.runId, now: new Date() });
        ctx.logger.info("Recorded failure of {workflow} run {runId}", { workflow: args.workflow, runId: args.runId });
        return { dataHandles: [await ctx.writeResource("failure", `run-${args.runId}`, r)] };
      },
    },
  },
};
