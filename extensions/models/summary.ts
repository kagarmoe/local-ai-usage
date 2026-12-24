import { parse } from "jsr:@std/yaml@1.3.0";
import { z } from "npm:zod@4.3.6";
import { collectProviderStatus } from "./_lib/provider_status.ts";
import type { Ctx, WeeklySnapshot } from "./_lib/scan.ts";
import { buildSummary, publicApps, renderMarkdown } from "./_lib/summary.ts";
import { collectToolShare } from "./_lib/tool_share.ts";

// events.yaml is hand-edited: validate it at the boundary.
const Events = z.array(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), label: z.string().min(1) }));

export const model = {
  type: "@kagarmoe/local-ai-usage/summary",
  version: "2026.10.17.1",
  globalArguments: z.object({
    sources: z.array(z.string()).default(["claude-code", "codex", "opencode"]),
    apps: z.string().default("app-chats").describe("app-chats behavior whose latest apps resource is published as data/apps.json"),
    eventsFile: z.string().default("events.yaml"),
  }),
  upgrades: [
    {
      toVersion: "2026.10.17.1",
      description: "Initial baseline schema for summary globalArguments",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
  ],
  resources: {
    summary: {
      description: "Public summary and private markdown",
      schema: z.looseObject({ public: z.unknown(), markdown: z.string() }),
      lifetime: "infinite",
      garbageCollection: 10,
    },
  },
  methods: {
    build: {
      description: "Build the public summary and the private markdown from the latest snapshot of every week (swamp data only; nothing is written to the repo)",
      arguments: z.object({
        opencodeLimits: z.unknown().optional().describe("Optional OpenCode Go usage limits JSON (from opencode-go-usage or opencode api)"),
      }),
      execute: async (args: { opencodeLimits?: unknown }, ctx: Ctx) => {
        const snaps: WeeklySnapshot[] = [];
        for (const name of ctx.globalArgs.sources as string[]) {
          const rows = await ctx.queryData(`modelName == "${name}" && specName == "weekly"`, "content");
          snaps.push(...rows.map((r) => (typeof r === "string" ? JSON.parse(r) : r) as WeeklySnapshot));
        }
        const events = Events.parse(parse(Deno.readTextFileSync(`${ctx.repoDir}/${ctx.globalArgs.eventsFile}`)) ?? []);
        const appRows = await ctx.queryData(`modelName == "${ctx.globalArgs.apps}" && specName == "apps"`, "content");
        const apps = appRows.length ? (typeof appRows[0] === "string" ? JSON.parse(appRows[0]) : appRows[0]) : null;
        let opencodeLimits = args.opencodeLimits;
        if (opencodeLimits === undefined) {
          const goRows = await ctx.queryData(`modelName == "opencode-go-usage"`, "content");
          if (goRows.length) {
            const last = goRows[goRows.length - 1];
            opencodeLimits = typeof last === "string" ? JSON.parse(last) : last;
          }
        }
        const providerStatus = collectProviderStatus(snaps, undefined, opencodeLimits);
        const pub = buildSummary(
          snaps,
          events,
          publicApps(apps),
          providerStatus,
          collectToolShare(),
        );
        ctx.logger.info("Built {weeks} weeks", { weeks: pub.weeks.length });
        return { dataHandles: [await ctx.writeResource("summary", "summary", { public: pub, markdown: renderMarkdown(snaps, providerStatus) })] };
      },
    },
  },
};
