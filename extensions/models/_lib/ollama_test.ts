import { assertEquals } from "jsr:@std/assert@1";
import { aggregateOllamaUsage } from "./ollama.ts";
import { buildProviderStatus } from "./provider_status.ts";

Deno.test("aggregateOllamaUsage parses usage JSONL tokens, latency, and /api/ps VRAM", () => {
  const res = aggregateOllamaUsage({
    lines: [
      JSON.stringify({ model: "qwen3.5:9b", prompt_eval_count: 120, eval_count: 45, total_duration: 2_500_000_000 }),
      JSON.stringify({ model: "mistral:latest", inputTokens: 80, outputTokens: 35, latencyMs: 1500 }),
      "not-json",
    ],
    psInput: {
      models: [{ name: "qwen3.5:9b", size_vram: 6_590_000_000 }],
    },
  });

  assertEquals(res.status, "live");
  assertEquals(res.calls, 2);
  assertEquals(res.tokens, { input: 200, cacheRead: 0, output: 80 });
  assertEquals(res.avgLatencyMs, 2000);
  assertEquals(res.vramGb, 6.59);
  assertEquals(res.models, ["mistral:latest", "qwen3.5:9b"]);
});

Deno.test("buildProviderStatus reports live Ollama entry when usage/VRAM data is present and unavailable otherwise", () => {
  const unavailable = buildProviderStatus({ snaps: [] }).find((e) => e.id === "ollama");
  assertEquals(unavailable?.status, "unavailable");

  const live = buildProviderStatus({
    snaps: [],
    ollamaLines: [JSON.stringify({ model: "qwen3.5:9b", inputTokens: 50, outputTokens: 20, latencyMs: 900 })],
    ollamaPs: { models: [{ name: "qwen3.5:9b", size_vram: 6_590_000_000 }] },
  }).find((e) => e.id === "ollama");
  assertEquals(live?.status, "live");
  assertEquals(live?.calls, 1);
  assertEquals(live?.tokens, { input: 50, cacheRead: 0, output: 20 });
});
