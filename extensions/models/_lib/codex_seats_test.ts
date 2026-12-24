import { assert, assertEquals } from "jsr:@std/assert@1.0.19";
import { collectCodexSeats, inspectCodexHome } from "./codex_seats.ts";

Deno.test("oikos-20: inspectCodexHome aggregates usage and latest quota windows without reading secrets", () => {
  const tmp = Deno.makeTempDirSync();
  try {
    Deno.mkdirSync(`${tmp}/sessions/2026/12`, { recursive: true });
    Deno.mkdirSync(`${tmp}/archived_sessions`, { recursive: true });
    // Secret file must never be read or leaked.
    Deno.writeTextFileSync(`${tmp}/auth.json`, JSON.stringify({ access_token: "sk-secret-do-not-leak" }));
    const rollout = [
      JSON.stringify({ timestamp: "2026-12-23T10:00:00Z", type: "session_meta", payload: { cwd: "/tmp/repo" } }),
      JSON.stringify({ timestamp: "2026-12-23T10:00:01Z", type: "turn_context", payload: { model: "gpt-5.3-codex" } }),
      JSON.stringify({
        timestamp: "2026-12-23T10:00:02Z",
        type: "event_msg",
        payload: {
          type: "token_count",
          info: { total_token_usage: { total_tokens: 150 }, last_token_usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 50, reasoning_output_tokens: 10 } },
          rate_limits: { primary: { used_percent: 12 }, secondary: { used_percent: 4 } },
        },
      }),
    ].join("\n");
    Deno.writeTextFileSync(`${tmp}/sessions/2026/12/rollout-1.jsonl`, rollout);
    // Duplicate in archived_sessions should be counted once.
    Deno.writeTextFileSync(`${tmp}/archived_sessions/rollout-1.jsonl`, rollout);

    const res = inspectCodexHome("kagarmoe", tmp);
    assertEquals(res.seat, "kagarmoe");
    assertEquals(res.status, "live");
    assertEquals(res.calls, 1);
    assertEquals(res.tokens, { input: 60, cacheRead: 40, cacheWrite: 0, output: 50, reasoning: 10 });
    assertEquals(res.windows, [
      { name: "5-hour", usedPercent: 12, resetsAt: null },
      { name: "Weekly", usedPercent: 4, resetsAt: null },
    ]);
    assert(!JSON.stringify(res).includes("sk-secret-do-not-leak"));
  } finally {
    Deno.removeSync(tmp, { recursive: true });
  }
});

Deno.test("oikos-20: collectCodexSeats discovers ~/.codex-seats/* and respects separate CODEX_HOME", () => {
  const tmp = Deno.makeTempDirSync();
  const customHome = Deno.makeTempDirSync();
  try {
    Deno.mkdirSync(`${tmp}/.codex-seats/uw`, { recursive: true });
    Deno.mkdirSync(`${tmp}/.codex-seats/kagarmoe/sessions`, { recursive: true });
    Deno.writeTextFileSync(
      `${tmp}/.codex-seats/kagarmoe/sessions/rollout-a.jsonl`,
      [
        JSON.stringify({ timestamp: "2026-12-23T11:00:00Z", type: "session_meta", payload: { cwd: "/tmp/a" } }),
        JSON.stringify({
          timestamp: "2026-12-23T11:00:01Z",
          type: "event_msg",
          payload: {
            type: "token_count",
            info: { total_token_usage: { total_tokens: 20 }, last_token_usage: { input_tokens: 15, output_tokens: 5 } },
            rate_limits: { primary: { used_percent: 8 }, secondary: { used_percent: 2 } },
          },
        }),
      ].join("\n"),
    );

    const seats = collectCodexSeats(tmp, customHome);
    assertEquals(seats.map((s) => s.seat), ["kagarmoe", "uw", `CODEX_HOME (${customHome.split("/").pop()})`]);
    assertEquals(seats[0].status, "live");
    assertEquals(seats[1].status, "unavailable");
    assertEquals(seats[2].status, "unavailable");
  } finally {
    Deno.removeSync(tmp, { recursive: true });
    Deno.removeSync(customHome, { recursive: true });
  }
});
