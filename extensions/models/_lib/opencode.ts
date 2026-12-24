// OpenCode usage from its SQLite database (the copy oikos chat-logs archives per machine), read-only.
import { DatabaseSync } from "node:sqlite";
import { aggregateWeek, type Call } from "./aggregate.ts";
import {
  buildSnapshots,
  expandDirs,
  expandHome,
  type HostDay,
  type ModelTokens,
  type RawTokens,
  type ReconcileDay,
  type WeeklySnapshot,
} from "./scan.ts";
import { localDate, weekBounds } from "./week.ts";

export type OpenCodeDb = { host: string; path: string };
export type OpenCodeOptions = { skipProviders: string[]; tolerancePct: number; toleranceFloor: number; ratioFlag: number };

/** Tables that hold accounts, credentials or secrets. No query here may name them (a test checks). */
export const SECRET_TABLES = ["account", "account_state", "control_account", "credential", "env_secret", "kv", "blob", "blob_v2", "blob_ref"];

/** Every SQL statement this module runs. Message rows that can carry tokens are assistant and compaction rows. */
export const QUERIES = {
  rows: `SELECT m.session_id, m.time_created, m.data, s.parent_id, s.directory, s.model
    FROM session_message m JOIN session_v2 s ON s.id = m.session_id
    WHERE m.type IN ('assistant', 'compaction') AND m.time_created >= ? AND m.time_created < ?`,
  sessions: `SELECT id, time_created, tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write
    FROM session_v2 WHERE time_created >= ? AND time_created < ?`,
  sessionRows: `SELECT data FROM session_message WHERE session_id = ? AND type IN ('assistant', 'compaction')`,
  oldest: `SELECT MIN(time_created) AS oldest FROM session_message`,
  sessionCount: `SELECT COUNT(*) AS n FROM session_v2`,
} as const;

const FIELDS: (keyof RawTokens)[] = ["input", "output", "reasoning", "cacheRead", "cacheWrite"];
const zero = (): RawTokens => ({ input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0 });

/** The machine a database belongs to: the path segment after `machines/`, else "local". */
export function hostOf(path: string): string {
  const m = /\/machines\/([^/]+)\//.exec(path);
  return m ? m[1] : "local";
}

/** Databases matching the patterns (a `*` matches any name in a directory segment), one per file, sorted by host. */
export function findDbs(patterns: string[]): OpenCodeDb[] {
  const out = new Map<string, OpenCodeDb>();
  for (const pattern of patterns) {
    const abs = expandHome(pattern);
    const cut = abs.lastIndexOf("/");
    for (const dir of expandDirs(abs.slice(0, cut))) {
      const path = `${dir}/${abs.slice(cut + 1)}`;
      try {
        if (Deno.statSync(path).isFile) out.set(path, { host: hostOf(path), path });
      } catch {
        // no database in this directory
      }
    }
  }
  const sorted = [...out.values()].sort((a, b) => a.host.localeCompare(b.host) || a.path.localeCompare(b.path));
  // Two databases on one host keep separate keys (host, host#2, ...), so neither overwrites the other's days.
  const seen = new Map<string, number>();
  return sorted.map((db) => {
    const n = (seen.get(db.host) ?? 0) + 1;
    seen.set(db.host, n);
    return n === 1 ? db : { ...db, host: `${db.host}#${n}` };
  });
}

/**
 * Read-only. SQLite may still create -shm/-wal files beside a WAL-mode database; immutable=1 would avoid that, but
 * Deno accepts SQLite URI filenames only with all permissions (follow-up on oikos-14).
 */
export function openReadOnly(path: string): DatabaseSync {
  return new DatabaseSync(path, { readOnly: true });
}

type MessageData = {
  model?: { providerID?: string; id?: string };
  tokens?: { input?: number; output?: number; reasoning?: number; cache?: { read?: number; write?: number } };
};

/** Token fields of one message row as OpenCode stores them (output and reasoning separate). */
function rawTokens(d: MessageData): RawTokens | null {
  const t = d.tokens;
  if (!t) return null;
  return { input: t.input ?? 0, output: t.output ?? 0, reasoning: t.reasoning ?? 0, cacheRead: t.cache?.read ?? 0, cacheWrite: t.cache?.write ?? 0 };
}

const parse = <T>(s: unknown): T | null => {
  try {
    return typeof s === "string" && s ? (JSON.parse(s) as T) : null;
  } catch {
    return null;
  }
};

function modelKey(d: MessageData, sessionModel: unknown): { provider: string; key: string } {
  const m = d.model?.providerID ? d.model : parse<MessageData["model"]>(sessionModel) ?? {};
  const provider = m?.providerID ?? "unknown";
  return { provider, key: `${provider}/${m?.id ?? "unknown"}` };
}

export type HostCall = Call & { host: string };

/** Calls in [from, to) from every database. Rows of skipped providers are not returned; their times are, for per-week counts. */
export function readCalls(dbs: OpenCodeDb[], from: Date, to: Date, skipProviders: string[]): { calls: HostCall[]; skippedAt: Date[] } {
  const calls: HostCall[] = [];
  const skippedAt: Date[] = [];
  for (const db of dbs) {
    const conn = openReadOnly(db.path);
    try {
      for (const r of conn.prepare(QUERIES.rows).all(from.getTime(), to.getTime())) {
        const d = parse<MessageData>(r.data);
        const t = d && rawTokens(d);
        if (!d || !t || FIELDS.every((f) => t[f] === 0)) continue;
        const { provider, key } = modelKey(d, r.model);
        if (skipProviders.includes(provider)) {
          skippedAt.push(new Date(Number(r.time_created)));
          continue;
        }
        calls.push({
          host: db.host,
          ts: new Date(Number(r.time_created)),
          session: String(r.session_id),
          main: r.parent_id === null,
          model: key,
          project: String(r.directory ?? "").split("/").pop() ?? "",
          input: t.input,
          cacheRead: t.cacheRead,
          cacheWrite: t.cacheWrite,
          output: t.output + t.reasoning, // the Call contract: reasoning is part of output
          reasoning: t.reasoning,
          costUSD: null,
        });
      }
    } finally {
      conn.close();
    }
  }
  return { calls, skippedAt };
}

/**
 * Per local day in [from, to): the sessions created that day, all their rows (whatever week the rows fall in,
 * skipped providers included, as session_v2 includes them) against their session_v2 totals.
 */
export function checkSharedRowTolerance(
  sessionTokens: RawTokens,
  rowTokens: RawTokens,
  o: Pick<OpenCodeOptions, "tolerancePct" | "toleranceFloor">,
): { leftover: RawTokens; pct: RawTokens; withinTolerance: boolean } {
  const leftover = zero();
  const pct = zero();
  let within = true;
  for (const f of FIELDS) {
    leftover[f] = sessionTokens[f] - rowTokens[f];
    const exact = sessionTokens[f] ? (leftover[f] / sessionTokens[f]) * 100 : 0;
    pct[f] = Math.round(exact * 100) / 100;
    if (sessionTokens[f] >= o.toleranceFloor && Math.abs(exact) > o.tolerancePct) within = false;
  }
  return { leftover, pct, withinTolerance: within };
}

export function reconcile(db: OpenCodeDb, from: Date, to: Date, o: Pick<OpenCodeOptions, "tolerancePct" | "toleranceFloor">): ReconcileDay[] {
  const conn = openReadOnly(db.path);
  try {
    const byDay = new Map<string, { sessions: number; sessionTokens: RawTokens; rowTokens: RawTokens }>();
    const rowsOf = conn.prepare(QUERIES.sessionRows);
    for (const s of conn.prepare(QUERIES.sessions).all(from.getTime(), to.getTime())) {
      const date = localDate(new Date(Number(s.time_created)));
      const d = byDay.get(date) ?? { sessions: 0, sessionTokens: zero(), rowTokens: zero() };
      d.sessions++;
      d.sessionTokens.input += Number(s.tokens_input);
      d.sessionTokens.output += Number(s.tokens_output);
      d.sessionTokens.reasoning += Number(s.tokens_reasoning);
      d.sessionTokens.cacheRead += Number(s.tokens_cache_read);
      d.sessionTokens.cacheWrite += Number(s.tokens_cache_write);
      for (const r of rowsOf.all(String(s.id))) {
        const t = rawTokens(parse<MessageData>(r.data) ?? {});
        if (t) for (const f of FIELDS) d.rowTokens[f] += t[f];
      }
      byDay.set(date, d);
    }
    return [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, d]) => ({
      date,
      ...d,
      ...checkSharedRowTolerance(d.sessionTokens, d.rowTokens, o),
    }));
  } finally {
    conn.close();
  }
}

/** The earliest message time across the databases, or null when they hold none. */
export function oldestMessage(dbs: OpenCodeDb[]): Date | null {
  let min: number | null = null;
  for (const db of dbs) {
    const conn = openReadOnly(db.path);
    try {
      const v = conn.prepare(QUERIES.oldest).get()?.oldest;
      if (v !== null && v !== undefined) min = min === null ? Number(v) : Math.min(min, Number(v));
    } finally {
      conn.close();
    }
  }
  return min === null ? null : new Date(min);
}

/** Per host and day: each model's full token fields (the shared DayStat model mix folds cache into input). */
function tokensByModel(calls: Call[]): Record<string, ModelTokens> {
  const out: Record<string, ModelTokens> = {};
  for (const c of calls) {
    const m = (out[c.model] ??= { calls: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0 });
    m.calls++;
    m.input += c.input;
    m.cacheRead += c.cacheRead;
    m.cacheWrite += c.cacheWrite;
    m.output += c.output;
    m.reasoning += c.reasoning;
  }
  return out;
}

export function sessionCount(db: OpenCodeDb): number {
  const conn = openReadOnly(db.path);
  try {
    return Number(conn.prepare(QUERIES.sessionCount).get()?.n ?? 0);
  } finally {
    conn.close();
  }
}

/** One snapshot per week, in the Claude Code / Codex shape, plus per-host days and the reconcile. */
export function scanOpenCode(dbs: OpenCodeDb[], weeks: string[], now: Date, o: OpenCodeOptions, oldest?: Date): WeeklySnapshot[] {
  if (!weeks.length) return [];
  const sorted = [...weeks].sort();
  const from = weekBounds(sorted[0]).start;
  const to = weekBounds(sorted[sorted.length - 1]).end;
  const { calls, skippedAt } = readCalls(dbs, from, to, o.skipProviders);
  const recon = new Map(dbs.map((db) => [db.host, reconcile(db, from, to, o)]));
  const first = oldest ?? oldestMessage(dbs) ?? from;
  return buildSnapshots({
    tool: "opencode",
    weeks: sorted,
    calls,
    oldest: first,
    now,
    skipped: 0,
    ratioFlag: o.ratioFlag,
    extras: (_week, start, end) => {
      const inWeek = calls.filter((c) => c.ts >= start && c.ts < end);
      const hosts: Record<string, { perDay: HostDay[] }> = {};
      for (const db of dbs) {
        const hc = inWeek.filter((c) => c.host === db.host);
        const w = aggregateWeek(hc, start, true, o.ratioFlag);
        if (!w) continue;
        hosts[db.host] = {
          perDay: w.perDay.map((d) => ({ ...d, tokensByModel: tokensByModel(hc.filter((c) => localDate(c.ts) === d.date)) })),
        };
      }
      const startDay = localDate(start);
      const endDay = localDate(end);
      const reconcileWeek: Record<string, ReconcileDay[]> = {};
      for (const [host, days] of recon) reconcileWeek[host] = days.filter((d) => d.date >= startDay && d.date < endDay);
      const skippedProviderRows = skippedAt.filter((t) => t >= start && t < end).length;
      return { hosts, reconcile: reconcileWeek, skippedProviderRows };
    },
  });
}
