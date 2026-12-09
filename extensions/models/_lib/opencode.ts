import { DatabaseSync } from "node:sqlite";
import type { Call } from "./aggregate.ts";

type DbRow = Record<string, unknown>;

const number = (v: unknown): number =>
  typeof v === "number" && Number.isFinite(v) ? v : 0;

function date(value: unknown): Date | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    const d = new Date(value < 1e12 ? value * 1000 : value);
    return Number.isFinite(d.getTime()) ? d : null;
  }
  if (typeof value === "string" && value) {
    const d = new Date(value);
    return Number.isFinite(d.getTime()) ? d : null;
  }
  return null;
}

function object(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === "object"
        ? parsed as Record<string, unknown>
        : {};
    } catch {
      return {};
    }
  }
  if (value instanceof Uint8Array) {
    return object(new TextDecoder().decode(value));
  }
  return value && typeof value === "object"
    ? value as Record<string, unknown>
    : {};
}

/**
 * Read assistant usage from OpenCode's archived SQLite databases. Message bodies are
 * parsed only to reach metadata and are never copied into snapshots or logs.
 */
export function parseOpenCode(
  files: string[],
): { calls: Call[]; oldest: Date | null; skipped: number } {
  const byId = new Map<string, Call>();
  let oldest: Date | null = null, skipped = 0;

  for (const file of files) {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      const tables = db.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table'",
      ).all() as { name: string }[];
      if (!tables.some((t) => t.name === "message")) {
        throw new Error(`OpenCode database has no message table: ${file}`);
      }
      const rows = db.prepare("SELECT * FROM message").all() as DbRow[];
      for (const row of rows) {
        const m = object(row.data);
        if (m.role !== "assistant") continue;
        const tokens = object(m.tokens ?? m.usage);
        const cache = object(tokens.cache);
        const session = String(
          m.sessionID ?? m.session_id ?? row.session_id ?? "",
        );
        const ts = date(
          object(m.time).created ?? row.time_created ?? row.created_at,
        );
        const id = String(m.id ?? "");
        const model = String(m.modelID ?? object(m.model).modelID ?? "unknown");
        if (!session || !ts || !id || (!m.tokens && !m.usage)) {
          skipped++;
          continue;
        }
        if (!oldest || ts < oldest) oldest = ts;
        const cost = typeof m.cost === "number" && Number.isFinite(m.cost)
          ? m.cost
          : null;
        byId.set(id, {
          ts,
          session,
          main: true,
          model,
          project: "opencode",
          input: number(tokens.input),
          cacheRead: number(cache.read),
          cacheWrite: number(cache.write),
          output: number(tokens.output),
          reasoning: number(tokens.reasoning),
          costUSD: cost,
        });
      }
    } finally {
      db.close();
    }
  }

  return { calls: [...byId.values()], oldest, skipped };
}
