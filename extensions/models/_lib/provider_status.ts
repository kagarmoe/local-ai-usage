import { z } from "npm:zod@4.3.6";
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
      const p = `${brainDir}/${entry.name}/.system_generated/logs/transcript.jsonl`;
      const text = readOptionalText(p);
      if (text) out.push(text.split("\n"));
    }
  } catch {
    return [];
  }
  return out;
}

/** Build public provider-status + quota-windows summary from snapshots and local verdict sources. */
export function buildProviderStatus(opts: {
  snaps: WeeklySnapshot[];
  claudeRateLimitsText?: string | null;
  agyLinesList?: string[][];
}): ProviderStatusEntry[] {
  const claudeQuota = parseClaudeRateLimits(opts.claudeRateLimitsText ?? null);
  const opencodeSnaps = opts.snaps.filter((s) => s.tool === "opencode" && s.summary).sort((a, b) => b.week.localeCompare(a.week));
  const latestOc = opencodeSnaps[0];
  const agy = aggregateAgyLines(opts.agyLinesList ?? []);

  return [
    {
      id: "claude-code",
      label: "Claude Code",
      status: claudeQuota.status,
      summary: claudeQuota.status === "live"
        ? "Quota windows live from statusLine rate-limits; daily totals in charts above."
        : "Daily token totals in charts above; live quota windows unavailable.",
      ...(claudeQuota.reason ? { reason: claudeQuota.reason } : {}),
      readingAt: claudeQuota.readingAt,
      windows: claudeQuota.windows,
    },
    {
      id: "codex",
      label: "Codex (Business per-seat)",
      status: "unavailable",
      summary: "Default ~/.codex weekly totals in charts above; per-seat Business usage unavailable.",
      reason: "~/.codex-seats/*/sessions absent (3/5 seats not logged in; codex-usage reads default ~/.codex only)",
    },
    {
      id: "opencode",
      label: "OpenCode",
      status: latestOc?.summary ? "live" : "unavailable",
      summary: latestOc?.summary
        ? `Weekly stats live (${latestOc.week}); Go extra-credits state unavailable.`
        : "No OpenCode weekly snapshots in datastore.",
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
        : { reason: "No opencode weekly snapshots found" }),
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
      status: "unavailable",
      summary: "Historical per-model usage unavailable on disk.",
      reason: "Ollama persists no token/latency/VRAM log (~/.ollama/ has no ledger; live /api/generate & /api/ps only)",
    },
    {
      id: "muse",
      label: "Muse",
      status: "unavailable",
      summary: "Per-model token attribution unavailable.",
      reason: "goal_usage_attribution events in ~/.local/share/muse/sessions lack model attribution join",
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
export function collectProviderStatus(snaps: WeeklySnapshot[], home = Deno.env.get("HOME") ?? ""): ProviderStatusEntry[] {
  const claudeRateLimitsText = home ? readOptionalText(`${home}/.claude/rate-limits.json`) : null;
  const agyLinesList = home ? readAgyTranscripts(`${home}/.gemini/antigravity-cli/brain`) : [];
  return buildProviderStatus({ snaps, claudeRateLimitsText, agyLinesList });
}
