import { assert, assertEquals } from "jsr:@std/assert@1.0.19";
import { aggregateAgyLines, buildProviderStatus, parseClaudeRateLimits } from "./provider_status.ts";
import { buildSnapshots } from "./scan.ts";
import { call } from "./test_util.ts";

Deno.test("parseClaudeRateLimits parses valid statusLine dump and flags missing/malformed", () => {
  const ok = parseClaudeRateLimits(JSON.stringify({
    savedAt: "2026-12-24T03:31:55Z",
    rate_limits: {
      five_hour: { used_percentage: 5, resets_at: 1798097400 },
      seven_day: { used_percentage: 1, resets_at: 1798657200 },
    },
  }));
  assertEquals(ok.status, "live");
  assertEquals(ok.windows.map((w) => [w.name, w.usedPercent]), [["5-hour", 5], ["Weekly", 1]]);
  assertEquals(parseClaudeRateLimits(null).status, "unavailable");
  assertEquals(parseClaudeRateLimits("{bad").status, "unavailable");
});

Deno.test("aggregateAgyLines sums token fields and ignores PII/non-token rows", () => {
  const res = aggregateAgyLines([[
    JSON.stringify({ type: "user", content: "hi", email: "secret@example.com" }),
    JSON.stringify({ step_index: 1, input_tokens: 100, output_tokens: 20, cache_read_tokens: 50 }),
    JSON.stringify({ step_index: 3, input_tokens: 10, output_tokens: 5, cache_read_tokens: 90 }),
  ]]);
  assertEquals(res, {
    status: "live",
    sessions: 1,
    calls: 2,
    tokens: { input: 110, cacheRead: 140, cacheWrite: 0, output: 25 },
  });
  assert(!JSON.stringify(res).includes("secret@example.com"));
});

Deno.test("buildProviderStatus emits explicit live, unavailable, and disabled states", () => {
  const oc = buildSnapshots({
    tool: "opencode", weeks: ["2026-W51"], oldest: new Date(2026, 11, 14), now: new Date("2026-12-21T00:00:00Z"), skipped: 0,
    calls: [call("2026-12-16T10:00:00-08:00", { model: "kimi-k2", input: 500, cacheRead: 1000, output: 50 })],
  });
  const entries = buildProviderStatus({
    snaps: oc,
    claudeRateLimitsText: JSON.stringify({
      savedAt: "2026-12-24T03:31:55Z",
      rate_limits: { five_hour: { used_percentage: 5, resets_at: 1798097400 }, seven_day: { used_percentage: 1, resets_at: 1798657200 } },
    }),
    agyLinesList: [[JSON.stringify({ input_tokens: 200, output_tokens: 10, cache_read_tokens: 300 })]],
  });
  const byId = Object.fromEntries(entries.map((e) => [e.id, e]));
  assertEquals(byId["claude-code"].status, "live");
  assertEquals(byId["opencode"].status, "live");
  assertEquals(byId["opencode"].calls, 1);
  assertEquals(byId["agy"].status, "live");
  assertEquals(byId["agy"].tokens, { input: 200, cacheRead: 300, cacheWrite: 0, output: 10 });
  assertEquals(byId["codex"].status, "unavailable");
  assertEquals(byId["ollama"].status, "unavailable");
  assertEquals(byId["muse"].status, "unavailable");
  assertEquals(byId["grok"].status, "disabled");
});
