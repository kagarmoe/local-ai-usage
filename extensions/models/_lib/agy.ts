import type { ProviderTokens } from "./provider_status.ts";

export type AgyModelSummary = {
  model: string;
  calls: number;
  tokens: ProviderTokens;
};

export type AgyByModelResult = {
  status: "live" | "unavailable";
  sessions: number;
  calls: number;
  tokens: ProviderTokens;
  byModel: AgyModelSummary[];
  reason?: string;
};

export function aggregateAgyByModel(linesList: string[][]): AgyByModelResult {
  let sessions = 0;
  let calls = 0;
  let input = 0;
  let cacheRead = 0;
  let output = 0;
  const byModelMap = new Map<string, { calls: number; tokens: ProviderTokens }>();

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
      const inTok = typeof row.input_tokens === "number" ? row.input_tokens : 0;
      const cacheTok = typeof row.cache_read_tokens === "number" ? row.cache_read_tokens : 0;
      const outTok = typeof row.output_tokens === "number" ? row.output_tokens : 0;
      const hasTok =
        typeof row.input_tokens === "number" ||
        typeof row.output_tokens === "number" ||
        typeof row.cache_read_tokens === "number";
      if (!hasTok) continue;

      sessionCalls++;
      calls++;
      input += inTok;
      cacheRead += cacheTok;
      output += outTok;

      const model = typeof row.model === "string" && row.model.trim() ? row.model.trim() : "unknown";
      const existing = byModelMap.get(model) ?? {
        calls: 0,
        tokens: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
      };
      existing.calls++;
      existing.tokens.input += inTok;
      existing.tokens.cacheRead += cacheTok;
      existing.tokens.output += outTok;
      byModelMap.set(model, existing);
    }
    if (sessionCalls > 0) sessions++;
  }

  if (calls === 0) {
    return {
      status: "unavailable",
      sessions: 0,
      calls: 0,
      tokens: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 },
      byModel: [],
      reason: "No Agy transcript token entries found",
    };
  }

  const byModel = [...byModelMap.entries()]
    .map(([model, val]) => ({ model, calls: val.calls, tokens: val.tokens }))
    .sort((a, b) => b.calls - a.calls || a.model.localeCompare(b.model));

  return {
    status: "live",
    sessions,
    calls,
    tokens: { input, cacheRead, cacheWrite: 0, output },
    byModel,
  };
}
