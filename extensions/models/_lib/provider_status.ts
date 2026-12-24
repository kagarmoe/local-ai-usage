import { z } from "npm:zod@4.3.6";
import { collectCodexSeats, type CodexSeatStatus } from "./codex_seats.ts";
import { aggregateMuseLines } from "./muse.ts";
import { aggregateOllamaUsage } from "./ollama.ts";
import type { WeeklySnapshot } from "./scan.ts";

export type QuotaWindow = {
  name: string;
  usedPercent: number;
  resetsAt: string | null;
};

export type ProviderTokens = {
  input: number;
  cacheRead: number;
  output: number;
  cacheWrite?: number;
  reasoning?: number;
};

export type ProviderStatusEntry = {
  id: string;
  label: string;
  status: "live" | "unavailable" | "disabled";
  summary: string;
  reason?: string;
  readingAt?: string | null;
  windows?: QuotaWindow[];
  calls?: number;
  tokens?: ProviderTokens;
  seats?: CodexSeatStatus[];
};

const ClaudeLimitsSchema = z.object({
  savedAt: z.string().optional(),
  rate_limits: z.object({
    five_hour: z.object({ used_percentage: z.number().min(0).max(100), resets_at: z.number() }).optional(),
    seven_day: z.object({ used_percentage: z.number().min(0).max(100), resets_at: z.number() }).optional(),
  }).optional(),
});

const toIso = (epochSec: number): string | null => {
  const d = new Date(epochSec * 1000);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

const OpenCodeWindowSchema = z.object({
  percent: z.number().min(0).max(100),
  resetsAt: z.union([z.string(), z.number()]).optional(),
});
const OpenCodeLimitsSchema = z.object({
  rolling: OpenCodeWindowSchema.nullable().optional(),
  weekly: OpenCodeWindowSchema.nullable().optional(),
  monthly: OpenCodeWindowSchema.nullable().optional(),
});

const toIsoAny = (v: string | number | undefined): string | null => {
  if (v === undefined) return null;
  if (typeof v === "string") {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  // opencode api returns epoch ms; epoch sec is also normalized safely
  const ms = v > 1e12 ? v : v * 1000;
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};

/** Parse OpenCode Go quota windows from either opencode-go-usage data or /api/experimental/usage/limits JSON. */
export function parseOpenCodeGoLimits(input: unknown): QuotaWindow[] {
  if (!input || typeof input !== "object") return [];
  const obj = input as Record<string, unknown>;
  const candidate = (obj.data && typeof obj.data === "object" && (obj.data as Record<string, unknown>).go)
    ? (obj.data as Record<string, unknown>).go
    : obj;
  const parsed = OpenCodeLimitsSchema.safeParse(candidate);
  if (!parsed.success) return [];
  const out: QuotaWindow[] = [];
  if (parsed.data.rolling) {
    out.push({ name: "Rolling", usedPercent: parsed.data.rolling.percent, resetsAt: toIsoAny(parsed.data.rolling.resetsAt) });
  }
  if (parsed.data.weekly) {
    out.push({ name: "Weekly", usedPercent: parsed.data.weekly.percent, resetsAt: toIsoAny(parsed.data.weekly.resetsAt) });
  }
  if (parsed.data.monthly) {
    out.push({ name: "Monthly", usedPercent: parsed.data.monthly.percent, resetsAt: toIsoAny(parsed.data.monthly.resetsAt) });
  }
  return out;
}

/** Parse ~/.claude/rate-limits.json (written by statusline-dump.sh) without secrets. */
export function parseClaudeRateLimits(text: string | null): {
  status: "live" | "unavailable";
  readingAt: string | null;
  windows: QuotaWindow[];
  reason?: string;
} {
  if (!text) {
    return { status: "unavailable", readingAt: null, windows: [], reason: "~/.claude/rate-limits.json missing or unreadable" };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { status: "unavailable", readingAt: null, windows: [], reason: "~/.claude/rate-limits.json malformed" };
  }
  const parsed = ClaudeLimitsSchema.safeParse(raw);
  if (!parsed.success || !parsed.data.rate_limits) {
    return { status: "unavailable", readingAt: null, windows: [], reason: "No rate_limits in ~/.claude/rate-limits.json" };
  }
  const windows: QuotaWindow[] = [];
  if (parsed.data.rate_limits.five_hour) {
    windows.push({
      name: "5-hour",
      usedPercent: parsed.data.rate_limits.five_hour.used_percentage,
      resetsAt: toIso(parsed.data.rate_limits.five_hour.resets_at),
    });
  }
  if (parsed.data.rate_limits.seven_day) {
    windows.push({
      name: "Weekly",
      usedPercent: parsed.data.rate_limits.seven_day.used_percentage,
      resetsAt: toIso(parsed.data.rate_limits.seven_day.resets_at),
    });
  }
  if (!windows.length) {
    return { status: "unavailable", readingAt: parsed.data.savedAt ?? null, windows: [], reason: "No 5-hour or weekly windows reported" };
  }
  return { status: "live", readingAt: parsed.data.savedAt ?? null, windows };
}

/** Aggregate Agy token counts from parsed transcript.jsonl lines (never keeps paths or PII). */
export function aggregateAgyLines(linesList: string[][]): {
  status: "live" | "unavailable";
  sessions: number;
  calls: number;
  tokens: ProviderTokens;
  reason?: string;
} {
  let sessions = 0;
  let calls = 0;
  let input = 0;
  let cacheRead = 0;
  let output = 0;

  for (const lines of linesList) {
    let sessionCalls = 0;
    for (const line of lines) {
      if (!line.trim()) continue;
      let row: Record<string, unknown>;
      try {
        row = JSON.parse(line);
      } catch {
        continue;
      }
      const hasTok = typeof row.input_tokens === "number" || typeof row.output_tokens === "number" || typeof row.cache_read_tokens === "number";
      if (!hasTok) continue;
      sessionCalls++;
      calls++;
      input += typeof row.input_tokens === "number" ? row.input_tokens : 0;
      cacheRead += typeof row.cache_read_tokens === "number" ? row.cache_read_tokens : 0;
      output += typeof row.output_tokens === "number" ? row.output_tokens : 0;
    }
    if (sessionCalls > 0) sessions++;
  }

  if (calls === 0) {
    return { status: "unavailable", sessions: 0, calls: 0, tokens: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }, reason: "No Agy transcript.jsonl token entries found" };
  }
  return { status: "live", sessions, calls, tokens: { input, cacheRead, cacheWrite: 0, output } };
}

function readOptionalText(path: string): string | null {
  try {
    return Deno.readTextFileSync(path);
  } catch {
    return null;
  }
}

function readAgyTranscripts(brainDir: string): string[][] {
  const out: string[][] = [];
  try {
    for (const entry of Deno.readDirSync(brainDir)) {
      if (!entry.isDirectory) continue;
      const base = `${brainDir}/${entry.name}/.system_generated/logs`;
      const text = readOptionalText(`${base}/transcript.jsonl`) ?? readOptionalText(`${base}/transcript_full.jsonl`);
      if (text) out.push(text.split("\n"));
    }
  } catch {
    return [];
  }
  return out;
}

function readMuseSessions(sessionsDir: string): string[][] {
  const out: string[][] = [];
  const walk = (dir: string) => {
    try {
      for (const entry of Deno.readDirSync(dir)) {
        const p = `${dir}/${entry.name}`;
        if (entry.isDirectory) walk(p);
        else if (entry.isFile && entry.name === "session.jsonl") {
          const text = readOptionalText(p);
          if (text) out.push(text.split("\n"));
        }
      }
    } catch {
      return;
    }
  };
  walk(sessionsDir);
  return out;
}

/** Build public provider-status + quota-windows summary from snapshots and local verdict sources. */
export function buildProviderStatus(opts: {
  snaps: WeeklySnapshot[];
  claudeRateLimitsText?: string | null;
  agyLinesList?: string[][];
  opencodeLimits?: unknown;
  museLinesList?: string[][];
  ollamaLines?: string[];
  ollamaPs?: unknown;
  codexSeats?: CodexSeatStatus[];
}): ProviderStatusEntry[] {
  const claudeQuota = parseClaudeRateLimits(opts.claudeRateLimitsText ?? null);
  const claudeSnaps = opts.snaps.filter((s) => s.tool === "claudeCode" && s.summary).sort((a, b) => b.week.localeCompare(a.week));
  const latestClaude = claudeSnaps[0];
  const codexSnaps = opts.snaps.filter((s) => s.tool === "codex" && s.summary).sort((a, b) => b.week.localeCompare(a.week));
  const latestCodex = codexSnaps[0];
  const codexSeats = opts.codexSeats ?? [];
  const liveSeats = codexSeats.filter((s) => s.status === "live");
  const codexLive = liveSeats.length > 0 || Boolean(latestCodex?.summary);
  const codexSeatTokens: ProviderTokens | undefined = liveSeats.length > 0
    ? liveSeats.reduce<ProviderTokens>(
      (acc, s) => ({
        input: acc.input + (s.tokens?.input ?? 0),
        cacheRead: acc.cacheRead + (s.tokens?.cacheRead ?? 0),
        cacheWrite: (acc.cacheWrite ?? 0) + (s.tokens?.cacheWrite ?? 0),
        output: acc.output + (s.tokens?.output ?? 0),
        reasoning: (acc.reasoning ?? 0) + (s.tokens?.reasoning ?? 0),
      }),
      { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0 },
    )
    : latestCodex?.summary
    ? {
      input: latestCodex.summary.tokens.input,
      cacheRead: latestCodex.summary.tokens.cacheRead,
      cacheWrite: latestCodex.summary.tokens.cacheWrite,
      output: latestCodex.summary.tokens.output,
      ...(latestCodex.summary.tokens.reasoning !== undefined ? { reasoning: latestCodex.summary.tokens.reasoning } : {}),
    }
    : undefined;
  const codexSeatCalls = liveSeats.length > 0
    ? liveSeats.reduce((sum, s) => sum + (s.calls ?? 0), 0)
    : latestCodex?.summary?.calls;
  const latestSeatWithWindows = liveSeats
    .filter((s) => s.windows?.length)
    .sort((a, b) => (b.readingAt ?? "").localeCompare(a.readingAt ?? ""))[0];
  const codexWindows: QuotaWindow[] = latestSeatWithWindows?.windows ?? [];
  const opencodeSnaps = opts.snaps.filter((s) => s.tool === "opencode" && s.summary).sort((a, b) => b.week.localeCompare(a.week));
  const latestOc = opencodeSnaps[0];
  const ocWindows = parseOpenCodeGoLimits(opts.opencodeLimits);
  const ocLive = Boolean(latestOc?.summary || ocWindows.length > 0);
  const agy = aggregateAgyLines(opts.agyLinesList ?? []);
  const muse = aggregateMuseLines(opts.museLinesList ?? []);
  const ollama = aggregateOllamaUsage({ lines: opts.ollamaLines, psInput: opts.ollamaPs });

  return [
    {
      id: "claude-code",
      label: "Claude Code",
      status: claudeQuota.status === "live" || Boolean(latestClaude?.summary) ? "live" : "unavailable",
      summary: claudeQuota.status === "live"
        ? "Quota windows live from statusLine rate-limits; daily totals in charts above."
        : latestClaude?.summary
        ? `Weekly totals live (${latestClaude.week}); live quota windows unavailable.`
        : "Daily token totals in charts above; live quota windows unavailable.",
      ...(claudeQuota.reason ? { reason: claudeQuota.reason } : {}),
      readingAt: claudeQuota.readingAt,
      windows: claudeQuota.windows,
      ...(latestClaude?.summary
        ? {
          calls: latestClaude.summary.calls,
          tokens: {
            input: latestClaude.summary.tokens.input,
            cacheRead: latestClaude.summary.tokens.cacheRead,
            cacheWrite: latestClaude.summary.tokens.cacheWrite,
            output: latestClaude.summary.tokens.output,
          },
        }
        : {}),
    },
    {
      id: "codex",
      label: "Codex (Business per-seat)",
      status: codexLive ? "live" : "unavailable",
      summary: codexSeats.length > 0
        ? `${liveSeats.length}/${codexSeats.length} Business seat(s) live${latestCodex?.summary ? `; default ~/.codex weekly totals (${latestCodex.week}) in charts above` : ""}.`
        : latestCodex?.summary
        ? `Weekly totals live (${latestCodex.week}); per-seat ~/.codex-seats/* unavailable.`
        : "Default ~/.codex weekly totals in charts above; per-seat Business usage unavailable.",
      ...(codexSeats.length > 0 && liveSeats.length < codexSeats.length
        ? { reason: `${codexSeats.length - liveSeats.length}/${codexSeats.length} seat(s) have no sessions/ rollouts` }
        : codexSeats.length === 0
        ? { reason: "~/.codex-seats/*/sessions absent (codex-usage reads default ~/.codex only)" }
        : {}),
      ...(latestSeatWithWindows?.readingAt ? { readingAt: latestSeatWithWindows.readingAt } : {}),
      ...(codexWindows.length ? { windows: codexWindows } : {}),
      ...(codexSeatCalls !== undefined ? { calls: codexSeatCalls } : {}),
      ...(codexSeatTokens ? { tokens: codexSeatTokens } : {}),
      ...(codexSeats.length ? { seats: codexSeats } : {}),
    },
    {
      id: "opencode",
      label: "OpenCode",
      status: ocLive ? "live" : "unavailable",
      summary: latestOc?.summary
        ? `Weekly stats live (${latestOc.week})${ocWindows.length ? " + Go quota windows live" : ""}; Go extra-credits state unavailable.`
        : ocWindows.length
        ? "OpenCode Go quota windows live; no weekly token snapshots in datastore."
        : "No OpenCode weekly snapshots or Go quota windows in datastore.",
      ...(ocWindows.length ? { windows: ocWindows } : {}),
      ...(latestOc?.summary
        ? {
          readingAt: latestOc.scannedAt,
          calls: latestOc.summary.calls,
          tokens: {
            input: latestOc.summary.tokens.input,
            cacheRead: latestOc.summary.tokens.cacheRead,
            cacheWrite: latestOc.summary.tokens.cacheWrite,
            output: latestOc.summary.tokens.output,
            ...(latestOc.summary.tokens.reasoning !== undefined ? { reasoning: latestOc.summary.tokens.reasoning } : {}),
          },
          reason: "OpenCode Go extra-credits balance/cap unavailable (budgets: [])",
        }
        : ocWindows.length
        ? { reason: "OpenCode Go extra-credits balance/cap unavailable (budgets: [])" }
        : { reason: "No opencode weekly snapshots or Go quota windows found" }),
    },
    {
      id: "agy",
      label: "Agy (Antigravity)",
      status: agy.status,
      summary: agy.status === "live"
        ? `Local transcript.jsonl totals live across ${agy.sessions} session(s); backend exposes quota % only.`
        : "Local Agy token totals unavailable.",
      ...(agy.status === "live"
        ? { calls: agy.calls, tokens: agy.tokens }
        : { reason: agy.reason }),
    },
    {
      id: "ollama",
      label: "Ollama (RTX 3090)",
      status: ollama.status,
      summary: ollama.status === "live"
        ? `Local Ollama usage live (${ollama.models.join(", ")}${ollama.avgLatencyMs !== null ? `, avg ${ollama.avgLatencyMs}ms` : ""}${ollama.vramGb !== null ? `, ${ollama.vramGb} GB VRAM` : ""}).`
        : "Historical per-model usage unavailable on disk.",
      ...(ollama.status === "live"
        ? { calls: ollama.calls, tokens: ollama.tokens }
        : { reason: ollama.reason }),
    },
    {
      id: "muse",
      label: "Muse",
      status: muse.status,
      summary: muse.status === "live"
        ? `Attributed ${muse.assigned} usage record(s) across ${muse.sessions} session(s) (${muse.byModel.map((m) => m.model).join(", ")}).`
        : "Per-model token attribution unavailable.",
      ...(muse.status === "live"
        ? { calls: muse.assigned, tokens: muse.tokens }
        : { reason: muse.reason }),
    },
    {
      id: "grok",
      label: "Grok",
      status: "disabled",
      summary: "Disabled/absent by design.",
      reason: "Provider skipped; no account required",
    },
  ];
}

/** Collect live local verdict sources from $HOME without exposing paths or secrets. */
export function collectProviderStatus(
  snaps: WeeklySnapshot[],
  home = Deno.env.get("HOME") ?? "",
  opencodeLimits?: unknown,
): ProviderStatusEntry[] {
  const claudeRateLimitsText = home ? readOptionalText(`${home}/.claude/rate-limits.json`) : null;
  const agyLinesList = home ? readAgyTranscripts(`${home}/.gemini/antigravity-cli/brain`) : [];
  const museLinesList = home ? readMuseSessions(`${home}/.local/share/muse/sessions`) : [];
  const ollamaUsageText = home ? readOptionalText(`${home}/.local/share/ollama/usage.jsonl`) : null;
  const ollamaLines = ollamaUsageText ? ollamaUsageText.split("\n") : [];
  let ocLimits = opencodeLimits;
  if (ocLimits === undefined && home) {
    const ocText = readOptionalText(`${home}/.local/share/opencode/go-limits.json`) ??
      readOptionalText(`${home}/.local/share/opencode/go-usage.json`);
    if (ocText) {
      try {
        ocLimits = JSON.parse(ocText);
      } catch {
        ocLimits = undefined;
      }
    }
  }
  const codexSeats = home ? collectCodexSeats(home, Deno.env.get("CODEX_HOME")) : [];
  return buildProviderStatus({ snaps, claudeRateLimitsText, agyLinesList, opencodeLimits: ocLimits, museLinesList, ollamaLines, codexSeats });
}
