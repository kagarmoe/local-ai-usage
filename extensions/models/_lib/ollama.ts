import type { ProviderTokens } from "./provider_status.ts";

export type OllamaPsModel = {
  name: string;
  sizeVramBytes: number;
};

export type OllamaUsageRecord = {
  model: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  vramBytes?: number;
};

export type OllamaAggregation = {
  status: "live" | "unavailable";
  calls: number;
  tokens: ProviderTokens;
  avgLatencyMs: number | null;
  vramGb: number | null;
  models: string[];
  reason?: string;
};

export function parseOllamaPs(input: unknown): OllamaPsModel[] {
  if (!input || typeof input !== "object") return [];
  const models = (input as { models?: unknown }).models;
  if (!Array.isArray(models)) return [];
  const out: OllamaPsModel[] = [];
  for (const item of models) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const name = typeof obj.name === "string" ? obj.name : typeof obj.model === "string" ? obj.model : "";
    const sizeVram = typeof obj.size_vram === "number" ? obj.size_vram : 0;
    if (name) out.push({ name, sizeVramBytes: sizeVram });
  }
  return out;
}

export function parseOllamaUsageJsonl(lines: string[]): OllamaUsageRecord[] {
  const out: OllamaUsageRecord[] = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    const model = typeof obj.model === "string" ? obj.model.trim() : "";
    if (!model) continue;
    const inputTokens = typeof obj.prompt_eval_count === "number"
      ? obj.prompt_eval_count
      : typeof obj.inputTokens === "number"
      ? obj.inputTokens
      : 0;
    const outputTokens = typeof obj.eval_count === "number"
      ? obj.eval_count
      : typeof obj.outputTokens === "number"
      ? obj.outputTokens
      : 0;
    const latencyMs = typeof obj.latencyMs === "number"
      ? obj.latencyMs
      : typeof obj.total_duration === "number"
      ? obj.total_duration / 1e6
      : 0;
    const vramBytes = typeof obj.vramBytes === "number"
      ? obj.vramBytes
      : typeof obj.size_vram === "number"
      ? obj.size_vram
      : undefined;
    out.push({ model, inputTokens, outputTokens, latencyMs, vramBytes });
  }
  return out;
}

export function aggregateOllamaUsage(opts: {
  lines?: string[];
  psInput?: unknown;
}): OllamaAggregation {
  const records = parseOllamaUsageJsonl(opts.lines ?? []);
  const psModels = parseOllamaPs(opts.psInput);

  if (records.length === 0 && psModels.length === 0) {
    return {
      status: "unavailable",
      calls: 0,
      tokens: { input: 0, cacheRead: 0, output: 0 },
      avgLatencyMs: null,
      vramGb: null,
      models: [],
      reason: "Ollama persists no historical ledger (~/.local/share/ollama/usage.jsonl absent; live /api/ps not supplied)",
    };
  }

  let input = 0;
  let output = 0;
  let latencySum = 0;
  let maxVram = 0;
  const modelSet = new Set<string>();

  for (const r of records) {
    input += r.inputTokens;
    output += r.outputTokens;
    latencySum += r.latencyMs;
    if (r.vramBytes && r.vramBytes > maxVram) maxVram = r.vramBytes;
    modelSet.add(r.model);
  }

  let psVramSum = 0;
  for (const m of psModels) {
    psVramSum += m.sizeVramBytes;
    modelSet.add(m.name);
  }
  const effectiveVram = psVramSum > 0 ? psVramSum : maxVram;

  return {
    status: "live",
    calls: records.length,
    tokens: { input, cacheRead: 0, output },
    avgLatencyMs: records.length > 0 ? Math.round(latencySum / records.length) : null,
    vramGb: effectiveVram > 0 ? Number((effectiveVram / 1e9).toFixed(2)) : null,
    models: [...modelSet].sort(),
  };
}
