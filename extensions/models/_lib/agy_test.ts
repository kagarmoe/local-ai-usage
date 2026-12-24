import { assert, assertEquals } from "jsr:@std/assert@1.0.19";
import { aggregateAgyByModel } from "./agy.ts";

Deno.test("aggregateAgyByModel aggregates per-model tokens without leaking PII", () => {
  const res = aggregateAgyByModel([[
    JSON.stringify({ type: "user", content: "hi", email: "private@example.com" }),
    JSON.stringify({ step_index: 1, model: "gemini-3-pro", input_tokens: 100, cache_read_tokens: 400, output_tokens: 25 }),
    JSON.stringify({ step_index: 2, model: "gemini-3-flash", input_tokens: 50, cache_read_tokens: 100, output_tokens: 10 }),
    JSON.stringify({ step_index: 3, model: "gemini-3-pro", input_tokens: 20, cache_read_tokens: 50, output_tokens: 5 }),
  ]]);

  assertEquals(res.status, "live");
  assertEquals(res.sessions, 1);
  assertEquals(res.calls, 3);
  assertEquals(res.tokens, { input: 170, cacheRead: 550, cacheWrite: 0, output: 40 });
  assertEquals(res.byModel, [
    { model: "gemini-3-pro", calls: 2, tokens: { input: 120, cacheRead: 450, cacheWrite: 0, output: 30 } },
    { model: "gemini-3-flash", calls: 1, tokens: { input: 50, cacheRead: 100, cacheWrite: 0, output: 10 } },
  ]);
  assert(!JSON.stringify(res).includes("private@example.com"));
});
