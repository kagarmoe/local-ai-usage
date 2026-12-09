import { z } from "npm:zod@4.3.6";
import { parseOpenCode } from "./_lib/opencode.ts";
import type { Call } from "./_lib/aggregate.ts";
import {
  buildSnapshots,
  type Ctx,
  expandDirs,
  shouldReplace,
  storedSnapshots,
  storedWeeks,
  type WeeklySnapshot,
} from "./_lib/scan.ts";
import { completedWeeks, recentWeeks, weekBounds } from "./_lib/week.ts";

const Weekly = z.looseObject({
  tool: z.literal("opencode"),
  week: z.string(),
  start: z.string(),
  complete: z.boolean(),
});
const Status = z.looseObject({
  configured: z.boolean(),
  dirs: z.array(z.string()),
  databases: z.number(),
  hint: z.string().nullable(),
});

type DbFile = { path: string; born: Date };

function databaseFiles(patterns: string[]): DbFile[] {
  const found = new Map<string, DbFile>();
  const visit = (dir: string) => {
    let entries: Deno.DirEntry[];
    try {
      entries = [...Deno.readDirSync(dir)];
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory) visit(path);
      else if (entry.isFile && entry.name === "opencode.db") {
        const stat = Deno.statSync(path);
        const modified = stat.mtime ?? new Date();
        found.set(path, {
          path,
          born: stat.birthtime && stat.birthtime < modified
            ? stat.birthtime
            : modified,
        });
      }
    }
  };
  for (const dir of patterns.flatMap(expandDirs)) visit(dir);
  return [...found.values()].sort((a, b) => a.path.localeCompare(b.path));
}

async function snapshots(
  ctx: Ctx,
  pickWeeks: (oldest: Date, now: Date) => string[],
  guard?: Map<string, WeeklySnapshot>,
) {
  const patterns = ctx.globalArgs.databaseDirs?.length
    ? ctx.globalArgs.databaseDirs
    : [ctx.globalArgs.databaseDir];
  const files = databaseFiles(patterns);
  if (!files.length) {
    ctx.logger.info("No OpenCode databases found in {dirs}", {
      dirs: patterns.join(", "),
    });
    return { dataHandles: [] };
  }

  const parsed = parseOpenCode(files.map((f) => f.path));
  const oldest = parsed.oldest ??
    new Date(Math.min(...files.map((f) => f.born.getTime())));
  const now = new Date();
  const weeks = pickWeeks(oldest, now).sort();
  if (!weeks.length) return { dataHandles: [] };

  const from = weekBounds(weeks[0]).start;
  const calls = parsed.calls.filter((c: Call) => c.ts >= from);
  const fresh = buildSnapshots({
    tool: "opencode",
    weeks,
    calls,
    oldest,
    now,
    skipped: parsed.skipped,
  });
  const dataHandles = [];
  let kept = 0;
  for (const s of fresh) {
    if (guard && !shouldReplace(guard.get(s.week), s)) {
      kept++;
      continue;
    }
    dataHandles.push(await ctx.writeResource("weekly", `weekly-${s.week}`, s));
  }
  ctx.logger.info("Wrote {n} OpenCode weekly snapshots{kept}", {
    n: dataHandles.length,
    kept: kept ? `, kept ${kept} stored week(s) with more calls` : "",
  });
  return { dataHandles };
}

export const model = {
  type: "@kagarmoe/local-ai-usage/opencode",
  version: "2026.12.09.1",
  globalArguments: z.object({
    databaseDir: z.string().default(
      "~/ai-transcripts-archive/machines/*/opencode/opencode-db",
    ),
    databaseDirs: z.array(z.string()).optional().describe(
      "Directories to scan recursively for archived opencode.db files; * in a path segment matches any machine",
    ),
  }),
  resources: {
    weekly: {
      description: "One ISO week of OpenCode usage",
      schema: Weekly,
      lifetime: "infinite",
      garbageCollection: 3,
    },
    status: {
      description: "Configuration check",
      schema: Status,
      lifetime: "infinite",
      garbageCollection: 1,
    },
  },
  methods: {
    scanMissing: {
      description: "Scan every completed week that has no snapshot",
      arguments: z.object({}),
      execute: async (_args: Record<string, never>, ctx: Ctx) => {
        const stored = await storedWeeks(ctx);
        return snapshots(
          ctx,
          (oldest, now) =>
            completedWeeks(oldest, now).filter((w) => !stored.has(w)),
        );
      },
    },
    scan: {
      description: "Re-scan one ISO week; writes a new version",
      arguments: z.object({ week: z.string().regex(/^\d{4}-W\d{2}$/) }),
      execute: (args: { week: string }, ctx: Ctx) =>
        snapshots(ctx, () => [args.week]),
    },
    rescan: {
      description:
        "Re-scan recent completed weeks, replacing a snapshot only when the new scan finds more calls",
      arguments: z.object({
        recent: z.number().int().min(0).default(2),
        weeks: z.array(z.string().regex(/^\d{4}-W\d{2}$/)).optional(),
      }),
      execute: async (args: { recent: number; weeks?: string[] }, ctx: Ctx) =>
        snapshots(
          ctx,
          (oldest, now) => args.weeks ?? recentWeeks(oldest, now, args.recent),
          await storedSnapshots(ctx),
        ),
    },
    status: {
      description: "Report whether archived OpenCode databases are available",
      arguments: z.object({}),
      execute: async (_args: Record<string, never>, ctx: Ctx) => {
        const patterns = ctx.globalArgs.databaseDirs?.length
          ? ctx.globalArgs.databaseDirs
          : [ctx.globalArgs.databaseDir];
        const files = databaseFiles(patterns);
        return {
          dataHandles: [
            await ctx.writeResource("status", "status", {
              configured: files.length > 0,
              dirs: patterns.map((p: string) =>
                p.replace(/^~(?=\/|$)/, Deno.env.get("HOME") ?? "~")
              ),
              databases: files.length,
              hint: files.length
                ? null
                : `No opencode.db files found under ${patterns.join(", ")}`,
            }),
          ],
        };
      },
    },
  },
};
