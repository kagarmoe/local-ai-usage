import { parseCodex } from "./codex.ts";
import type { ProviderTokens, QuotaWindow } from "./provider_status.ts";

export type CodexSeatStatus = {
  seat: string;
  status: "live" | "unavailable";
  calls?: number;
  tokens?: ProviderTokens;
  windows?: QuotaWindow[];
  readingAt?: string | null;
  reason?: string;
};

const collectJsonlFiles = (rootDir: string, out: string[]): void => {
  try {
    for (const entry of Deno.readDirSync(rootDir)) {
      const path = `${rootDir}/${entry.name}`;
      if (entry.isDirectory) collectJsonlFiles(path, out);
      else if (entry.isFile && entry.name.endsWith(".jsonl")) out.push(path);
    }
  } catch {
    return;
  }
};

/** Inspect one CODEX_HOME directory for session rollouts and rate-limit samples (never reads auth.json or secrets). */
export function inspectCodexHome(seat: string, codexHome: string): CodexSeatStatus {
  const rawFiles: string[] = [];
  collectJsonlFiles(`${codexHome}/sessions`, rawFiles);
  collectJsonlFiles(`${codexHome}/archived_sessions`, rawFiles);

  if (rawFiles.length === 0) {
    return { seat, status: "unavailable", reason: "No sessions/ or archived_sessions/ rollout files" };
  }

  // A rollout file can appear in both sessions/ and archived_sessions/: count each filename once.
  const byName = new Map<string, string>();
  for (const f of rawFiles.sort()) {
    byName.set(f.slice(f.lastIndexOf("/") + 1), f);
  }

  const { calls, rates } = parseCodex([...byName.values()]);
  if (calls.length === 0 && rates.length === 0) {
    return { seat, status: "unavailable", reason: "Rollout files contain no token or rate-limit events" };
  }

  const tokens: ProviderTokens = { input: 0, cacheRead: 0, output: 0, cacheWrite: 0, reasoning: 0 };
  for (const c of calls) {
    tokens.input += c.input;
    tokens.cacheRead += c.cacheRead;
    tokens.cacheWrite = (tokens.cacheWrite ?? 0) + c.cacheWrite;
    tokens.output += c.output;
    tokens.reasoning = (tokens.reasoning ?? 0) + (c.reasoning ?? 0);
  }

  const latestRate = rates
    .filter((r) => !Number.isNaN(r.ts.getTime()) && (r.fiveHour !== null || r.weekly !== null))
    .sort((a, b) => b.ts.getTime() - a.ts.getTime())[0];

  const windows: QuotaWindow[] = [];
  if (latestRate?.fiveHour !== null && latestRate?.fiveHour !== undefined) {
    windows.push({ name: "5-hour", usedPercent: latestRate.fiveHour, resetsAt: null });
  }
  if (latestRate?.weekly !== null && latestRate?.weekly !== undefined) {
    windows.push({ name: "Weekly", usedPercent: latestRate.weekly, resetsAt: null });
  }

  return {
    seat,
    status: "live",
    calls: calls.length,
    tokens,
    ...(windows.length ? { windows, readingAt: latestRate.ts.toISOString() } : {}),
  };
}

/** Collect per-seat Codex status from ~/.codex-seats/* and optional CODEX_HOME without reading secrets. */
export function collectCodexSeats(home: string, codexHomeEnv?: string): CodexSeatStatus[] {
  const seats = new Map<string, string>();
  if (home) {
    const seatsRoot = `${home}/.codex-seats`;
    try {
      const names: string[] = [];
      for (const entry of Deno.readDirSync(seatsRoot)) {
        if (entry.isDirectory) names.push(entry.name);
      }
      for (const name of names.sort()) {
        seats.set(name, `${seatsRoot}/${name}`);
      }
    } catch {
      // No ~/.codex-seats directory on this host.
    }
  }

  if (codexHomeEnv) {
    const normalized = codexHomeEnv.replace(/\/+$/, "");
    const alreadyCovered = [...seats.values()].some((p) => p.replace(/\/+$/, "") === normalized);
    if (!alreadyCovered) {
      const label = normalized.split("/").pop() || "codex-home";
      seats.set(`CODEX_HOME (${label})`, normalized);
    }
  }

  return [...seats.entries()].map(([seat, dir]) => inspectCodexHome(seat, dir));
}
