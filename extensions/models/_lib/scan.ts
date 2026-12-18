import { aggregateWeek, type Call, context, type DayStat, type ModelStat, type ToolWeek } from "./aggregate.ts";
import { listJsonl } from "./jsonl.ts";
import { isoWeek, localDate, weekBounds } from "./week.ts";

export type Tool = "claudeCode" | "codex" | "opencode";

/** Token fields OpenCode keeps per session (session_v2) and per message. */
export type RawTokens = { input: number; output: number; reasoning: number; cacheRead: number; cacheWrite: number };
/** One model's token fields for a day (DayStat's model mix keeps only calls, context input, output and cost). */
export type ModelTokens = { calls: number; input: number; cacheRead: number; cacheWrite: number; output: number; reasoning: number };
/** An OpenCode host's day: the shared DayStat plus every field per model. */
export type HostDay = DayStat & { tokensByModel: Record<string, ModelTokens> };
/**
 * One local day of OpenCode sessions (those created that day): their message rows against their session totals.
 * `leftover` is session minus rows, with no model label; it is never added to perDay.
 */
export type ReconcileDay = {
  date: string;
  sessions: number;
  sessionTokens: RawTokens;
  rowTokens: RawTokens;
  leftover: RawTokens;
  pct: RawTokens;
  withinTolerance: boolean;
};

export type WeeklySnapshot = {
  tool: Tool;
  week: string;
  start: string;
  complete: boolean;
  scannedAt: string;
  summary: ToolWeek | null;
  costCheck?: { sessions: number; deltaPct: number }; // claudeCode
  rateLimits?: { fiveHourPeakPct: number | null; weeklyPeakPct: number | null }; // codex
  hosts?: Record<string, { perDay: HostDay[] }>; // opencode: per-host days
  reconcile?: Record<string, ReconcileDay[]>; // opencode: per host
  skippedProviderRows?: number; // opencode: rows left out by skipProviders
  /** Set when the week was rebuilt from the published dashboard data, not from logs: `private` is then empty. */
  seeded?: { from: string; generatedAt: string };
  /** Set when the week was restored from a backup of an earlier datastore (with its private detail). */
  restored?: { from: string };
  /** Set when a week stored without a cost was priced later from its per-day model totals (an estimate). */
  repriced?: { approximate: boolean; at: string };
  /** Never published. */
  private: {
    skippedLines: number;
    unpricedModels: string[];
    projects: Record<string, ModelStat>;
    subagentModelsByProject: Record<string, Record<string, number>>; // calls
  };
};

/** The subset of swamp's method context these models use. */
export type Ctx = {
  globalArgs: any;
  definition: { name: string };
  repoDir: string;
  logger: { info: (msg: string, props?: Record<string, unknown>) => void };
  queryData: (predicate: string, select?: string) => Promise<unknown[]>;
  writeResource: (spec: string, name: string, data: unknown) => Promise<unknown>;
};

type LogFile = { path: string; born: Date; modified: Date };

export const expandHome = (p: string) => p.replace(/^~(?=\/|$)/, Deno.env.get("HOME") ?? "~");

/** Log files with the time of their oldest possible data (birth) and last write. */
export function logFiles(dir: string): LogFile[] {
  return listJsonl(dir).map((path) => {
    const s = Deno.statSync(path);
    const modified = s.mtime ?? new Date();
    const born = s.birthtime && s.birthtime < modified ? s.birthtime : modified;
    return { path, born, modified };
  });
}

/**
 * Directories matching `pattern`, where `*` in a path segment matches any name in that directory: with the
 * segments `machines`, `*`, `claude`, `*claude-projects`, every machine's projects directories. A pattern
 * without `*` is returned as is, even if missing, so a missing single directory still reports itself.
 */
export function expandDirs(pattern: string): string[] {
  const abs = expandHome(pattern);
  if (!abs.includes("*")) return [abs];
  let dirs = [abs.startsWith("/") ? "" : "."];
  for (const seg of abs.split("/").filter((x, i) => x || i > 0)) {
    if (!seg) continue;
    if (!seg.includes("*")) {
      dirs = dirs.map((d) => `${d}/${seg}`);
      continue;
    }
    const re = new RegExp(`^${seg.split("*").map((x) => x.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);
    const next: string[] = [];
    for (const d of dirs) {
      let entries: Deno.DirEntry[] = [];
      try {
        entries = [...Deno.readDirSync(d || "/")];
      } catch {
        continue;
      }
      for (const e of entries) if (e.isDirectory && re.test(e.name)) next.push(`${d}/${e.name}`);
    }
    dirs = next;
  }
  return dirs.filter((d) => {
    try {
      return Deno.statSync(d).isDirectory;
    } catch {
      return false;
    }
  }).sort();
}

/** Log files under every directory the patterns match. Throws when none of them exists. */
export function logFilesIn(patterns: string[]): { roots: string[]; files: LogFile[] } {
  const roots = [...new Set(patterns.flatMap(expandDirs))];
  const files: LogFile[] = [];
  let found = 0;
  for (const r of roots) {
    try {
      files.push(...logFiles(r));
      found++;
    } catch {
      // a missing directory is reported below if none was found
    }
  }
  if (!found) throw new Error(`Log directory not found: ${patterns.join(", ")}. Run the status method for a setup hint.`);
  return { roots, files };
}

/** The directories a model scans: its list of patterns when set, otherwise its single directory. */
export const scanDirs = (dirs: string[] | undefined, dir: string): string[] => (dirs?.length ? dirs : [dir]);

function privateDetail(calls: Call[], skippedLines: number): WeeklySnapshot["private"] {
  const projects: Record<string, ModelStat> = {};
  const subagentModelsByProject: Record<string, Record<string, number>> = {};
  const unpriced = new Set<string>();
  for (const c of calls) {
    const p = (projects[c.project] ??= { calls: 0, input: 0, output: 0, costUSD: null });
    p.calls++;
    p.input += context(c);
    p.output += c.output;
    if (c.costUSD === null) unpriced.add(c.model);
    else p.costUSD = (p.costUSD ?? 0) + c.costUSD;
    if (!c.main) {
      const s = (subagentModelsByProject[c.project] ??= {});
      s[c.model] = (s[c.model] ?? 0) + 1;
    }
  }
  return { skippedLines, unpricedModels: [...unpriced].sort(), projects, subagentModelsByProject };
}

/** One snapshot per week from priced calls. Calls outside `weeks` are ignored. */
export function buildSnapshots(o: {
  tool: Tool;
  weeks: string[];
  calls: Call[];
  oldest: Date;
  now: Date;
  skipped: number;
  extras?: (
    week: string,
    start: Date,
    end: Date,
  ) => Partial<Pick<WeeklySnapshot, "costCheck" | "rateLimits" | "hosts" | "reconcile" | "skippedProviderRows">>;
  ratioFlag?: number;
}): WeeklySnapshot[] {
  const byWeek = new Map<string, Call[]>(o.weeks.map((w) => [w, []]));
  for (const c of o.calls) byWeek.get(isoWeek(c.ts))?.push(c);
  return o.weeks.map((week) => {
    const { start, end } = weekBounds(week);
    const calls = byWeek.get(week)!;
    return {
      tool: o.tool,
      week,
      start: localDate(start),
      complete: start.getTime() >= o.oldest.getTime(),
      scannedAt: o.now.toISOString(),
      // Claude Code logs report no reasoning tokens; Codex and OpenCode do (inside output).
      summary: aggregateWeek(calls, start, o.tool !== "claudeCode", o.ratioFlag),
      ...o.extras?.(week, start, end),
      private: privateDetail(calls, o.skipped),
    };
  });
}

/** Weeks that already have a snapshot for this model. No select projection: swamp refuses them from workers. */
export async function storedWeeks(ctx: Ctx): Promise<Set<string>> {
  const rows = await ctx.queryData(`modelName == "${ctx.definition.name}" && specName == "weekly"`);
  return new Set(rows.map((r) => String((r as { name: string }).name).replace(/^weekly-/, "")));
}

/** The latest snapshot of every week this model has. Runs on the orchestrator (a select projection). */
export async function storedSnapshots(ctx: Ctx): Promise<Map<string, WeeklySnapshot>> {
  const rows = await ctx.queryData(`modelName == "${ctx.definition.name}" && specName == "weekly"`, "content");
  const out = new Map<string, WeeklySnapshot>();
  for (const r of rows) {
    const s = (typeof r === "string" ? JSON.parse(r) : r) as WeeklySnapshot;
    if (s?.week) out.set(s.week, s);
  }
  return out;
}

const callsOf = (s: WeeklySnapshot | undefined) => s?.summary?.calls ?? 0;

/**
 * Whether a freshly scanned week may replace the stored one: only when it found more calls. Logs get pruned,
 * so a later scan can see fewer calls than an earlier one did; and an equal count changes nothing, so the
 * stored week (which may carry restored private detail) stays as it is.
 */
export function shouldReplace(stored: WeeklySnapshot | undefined, fresh: WeeklySnapshot): boolean {
  if (!stored) return callsOf(fresh) > 0;
  return callsOf(fresh) > callsOf(stored);
}

/**
 * Restore weeks from snapshots taken out of an earlier datastore (JSON lines of weekly snapshots), for this
 * tool only. Replaces a week only when it is missing or was seeded from published data; never a scanned week.
 */
export async function restoreFlow(ctx: Ctx, tool: Tool, source: string) {
  const lines = Deno.readTextFileSync(expandHome(source)).split("\n").filter((l) => l.trim());
  const stored = await storedSnapshots(ctx);
  const dataHandles = [];
  let considered = 0;
  for (const line of lines) {
    const s = JSON.parse(line) as WeeklySnapshot;
    if (s.tool !== tool || !s.week) continue;
    considered++;
    const cur = stored.get(s.week);
    if (cur && !cur.seeded) continue;
    if (cur && callsOf(s) < callsOf(cur)) continue;
    const { seeded: _seeded, ...rest } = s;
    dataHandles.push(await ctx.writeResource("weekly", `weekly-${s.week}`, { ...rest, restored: { from: source } }));
  }
  ctx.logger.info("Restored {n} of {total} weeks", { n: dataHandles.length, total: considered });
  return { dataHandles };
}

/** One week of the published dashboard data (data/weeks.jsonl): a tool is null when it had no calls. */
export type PublishedWeek = { week: string; start: string; status: string } & Partial<Record<Tool, any>>;

/** Read the published dashboard data, data/meta.json and data/weeks.jsonl, from a directory or an https base URL. */
export async function readPublished(source: string): Promise<{ meta: { schemaVersion: number; generatedAt: string }; weeks: PublishedWeek[] }> {
  const read = async (name: string) => {
    if (!/^https?:\/\//.test(source)) return Deno.readTextFileSync(`${expandHome(source).replace(/\/+$/, "")}/${name}`);
    const r = await fetch(`${source.replace(/\/+$/, "")}/${name}`);
    if (!r.ok) throw new Error(`GET ${name} from ${source}: HTTP ${r.status}`);
    return await r.text();
  };
  const meta = JSON.parse(await read("meta.json"));
  if (meta?.schemaVersion !== 1) throw new Error(`unsupported published schemaVersion: ${meta?.schemaVersion}`);
  const weeks = (await read("weeks.jsonl")).split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l) as PublishedWeek);
  return { meta, weeks };
}

/**
 * Snapshots rebuilt from published weeks, skipping weeks in `skip`. Only the public fields survive publication:
 * `private` is empty and `seeded` marks the snapshot. Republishing them reproduces the published weeks.
 */
export function snapshotsFromPublished(tool: Tool, meta: { generatedAt: string }, weeks: PublishedWeek[], skip: Set<string>, from: string): WeeklySnapshot[] {
  return weeks.filter((w) => !skip.has(w.week)).map((w) => {
    const t = w[tool] ?? null;
    const { complete, costCheck, rateLimits, ...summary } = t ?? {};
    return {
      tool,
      week: w.week,
      start: w.start,
      complete: t ? complete : w.status === "complete",
      scannedAt: meta.generatedAt, // keeps the summary's generatedAt unchanged
      summary: t ? (summary as ToolWeek) : null,
      ...(costCheck ? { costCheck } : {}),
      ...(rateLimits ? { rateLimits } : {}),
      seeded: { from, generatedAt: meta.generatedAt },
      private: { skippedLines: 0, unpricedModels: [], projects: {}, subagentModelsByProject: {} },
    };
  });
}

/** Seed weeks this model has no snapshot for from the published dashboard data. Never overwrites a stored week. */
export async function seedFlow(ctx: Ctx, tool: Tool, source: string) {
  const { meta, weeks } = await readPublished(source);
  const snaps = snapshotsFromPublished(tool, meta, weeks, await storedWeeks(ctx), source);
  const dataHandles = [];
  for (const s of snaps) dataHandles.push(await ctx.writeResource("weekly", `weekly-${s.week}`, s));
  ctx.logger.info("Seeded {n} of {total} published weeks", { n: dataHandles.length, total: weeks.length });
  return { dataHandles };
}

/** Shared scan: pick weeks, parse only files written since the earliest one, write a `weekly` resource per week. */
export async function scanFlow(
  ctx: Ctx,
  dirs: string | string[],
  pickWeeks: (oldest: Date, now: Date) => string[],
  build: (files: string[], weeks: string[], oldest: Date, now: Date, roots: string[]) => WeeklySnapshot[],
  guard?: Map<string, WeeklySnapshot>,
) {
  const { roots, files } = logFilesIn(typeof dirs === "string" ? [dirs] : dirs);
  if (!files.length) {
    ctx.logger.info("No log files in {dir}", { dir: roots.join(", ") });
    return { dataHandles: [] };
  }
  const now = new Date();
  const oldest = new Date(Math.min(...files.map((f) => f.born.getTime())));
  const weeks = pickWeeks(oldest, now).sort();
  if (!weeks.length) {
    ctx.logger.info("No missing weeks");
    return { dataHandles: [] };
  }
  // Logs are append-only: a file last written before the earliest week cannot hold its calls.
  const from = weekBounds(weeks[0]).start;
  const paths = files.filter((f) => f.modified >= from).map((f) => f.path);
  const dataHandles = [];
  let kept = 0;
  for (const s of build(paths, weeks, oldest, now, roots)) {
    if (guard && !shouldReplace(guard.get(s.week), s)) {
      kept++;
      continue;
    }
    dataHandles.push(await ctx.writeResource("weekly", `weekly-${s.week}`, s));
  }
  ctx.logger.info("Wrote {n} weekly snapshots{kept}", { n: dataHandles.length, kept: kept ? `, kept ${kept} stored week(s) with more calls` : "" });
  return { dataHandles };
}

/** Shared status: is the log directory configured, and which models have rates. */
export async function statusFlow(ctx: Ctx, dirs: string | string[], pricedModels: string[]) {
  const patterns = typeof dirs === "string" ? [dirs] : dirs;
  let files: LogFile[] = [];
  let roots: string[] = [];
  try {
    ({ roots, files } = logFilesIn(patterns));
  } catch {
    // missing directory: reported as unconfigured below
  }
  const abs = roots.length ? roots.join(", ") : patterns.map(expandHome).join(", ");
  const data = {
    configured: files.length > 0,
    dir: abs,
    files: files.length,
    oldest: files.length ? new Date(Math.min(...files.map((f) => f.born.getTime()))).toISOString() : null,
    pricedModels: [...pricedModels].sort(),
    hint: files.length ? null : `No .jsonl logs in ${abs}. Set this model's globalArguments to the tool's log directory.`,
  };
  return { dataHandles: [await ctx.writeResource("status", "status", data)] };
}
