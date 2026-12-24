import { assertEquals } from "jsr:@std/assert@1.0.19";
import { aggregateMuseLines } from "./muse.ts";

Deno.test("aggregateMuseLines joins main model_completed and reminder-child events and fails closed on unmatched", () => {
  const lines = [
    JSON.stringify({
      stream: { id: "sess-1" },
      payload: {
        run_id: "run-1",
        event: {
          kind: "goal_usage_attribution",
          record: {
            owner: { owner_id: "main-root", run_id: "run-1", session_id: "sess-1" },
            quantity: { input_tokens: 100, output_tokens: 10, reasoning_tokens: 2, cached_tokens: 60, reported: true },
          },
        },
      },
    }),
    JSON.stringify({
      stream: { id: "sess-1" },
      payload: {
        run_id: "run-1",
        event: {
          kind: "model_completed",
          model: "muse-wonder-1.0",
          usage: { input_tokens: 100, output_tokens: 10, reasoning_tokens: 2, cached_tokens: 60 },
        },
      },
    }),
    JSON.stringify({
      stream: { id: "sess-1" },
      payload: {
        run_id: "parent-run",
        event: {
          kind: "memory_reminder_child_session_linked",
          child_session_id: "child-1",
          parent_run_id: "parent-run",
          parent_session_id: "sess-1",
        },
      },
    }),
    JSON.stringify({
      stream: { id: "child-1" },
      payload: {
        run_id: "child-run",
        event: {
          kind: "goal_usage_attribution",
          record: {
            owner: { owner_id: "child-1", run_id: "parent-run", session_id: "parent-run" },
            quantity: { input_tokens: 50, output_tokens: 5, reasoning_tokens: 0, cached_tokens: 20, reported: true },
          },
        },
      },
    }),
    JSON.stringify({
      stream: { id: "sess-1" },
      payload: {
        run_id: "run-0",
        event: {
          kind: "goal_usage_attribution",
          record: {
            owner: { owner_id: "main-root", run_id: "run-0", session_id: "sess-1" },
            quantity: { input_tokens: 0, output_tokens: 0, reasoning_tokens: 0, cached_tokens: 0, reported: false },
          },
        },
      },
    }),
  ];

  const ok = aggregateMuseLines([lines]);
  assertEquals(ok.status, "live");
  assertEquals(ok.assigned, 2);
  assertEquals(ok.unreportedZero, 1);
  assertEquals(ok.unmatchedOrAmbiguous, 0);
  assertEquals(ok.tokens, { input: 70, cacheRead: 80, cacheWrite: 0, output: 15, reasoning: 2 });
  assertEquals(ok.byModel.map((m) => [m.model, m.calls]), [["muse-wonder-1.0", 2]]);

  const bad = aggregateMuseLines([[
    JSON.stringify({
      stream: { id: "sess-x" },
      payload: {
        run_id: "run-missing",
        event: {
          kind: "goal_usage_attribution",
          record: {
            owner: { owner_id: "main-root", run_id: "run-missing", session_id: "sess-x" },
            quantity: { input_tokens: 10, output_tokens: 1, reasoning_tokens: 0, cached_tokens: 0, reported: true },
          },
        },
      },
    }),
  ]]);
  assertEquals(bad.status, "unavailable");
  assertEquals(bad.unmatchedOrAmbiguous, 1);
});
