import { assertEquals } from "jsr:@std/assert@1.0.19";
import { model as claudeCode } from "../claude_code.ts";
import { model as codex } from "../codex.ts";
import { parseClaude } from "./claude.ts";
import { buildSnapshots, expandDirs, shouldReplace, type WeeklySnapshot } from "./scan.ts";
import { call, writeFixture } from "./test_util.ts";
import { isoWeek } from "./week.ts";

const DAY = 86_400_000;

/** Backdate files (the scan reads a log's age from its mtime). */
function backdate(root: string, rels: string[], when: Date) {
  for (const r of rels) Deno.utimeSync(`${root}/${r}`, when, when);
}

/** A Claude Code assistant row with usage. */
const msg = (id: string, ts: string, sessionId = "s") => ({
  type: "assistant",
  timestamp: ts,
  sessionId,
  message: { id, model: "claude-opus-5-5", usage: { input_tokens: 1, output_tokens: 1 } },
});

function fakeContext(name: string, globalArgs: Record<string, unknown>, stored: WeeklySnapshot[] = []) {
  const written: { spec: string; name: string; data: any }[] = [];
  const ctx = {
    globalArgs: { pricesFile: "prices.yaml", ...globalArgs },
    definition: { name },
    repoDir: "/nonexistent",
    logger: { info() {} },
    queryData: (_q: string, select?: string) =>
      Promise.resolve(select ? stored : stored.map((s) => ({ name: `weekly-${s.week}` }))),
    writeResource: (spec: string, n: string, data: unknown) => {
      written.push({ spec, name: n, data });
      return Promise.resolve({ name: n });
    },
  };
  return { ctx, written };
}

const prices = { claude: {}, codex: {} };

Deno.test("expandDirs matches * per path segment, sorted, and only existing directories", async () => {
  const root = await writeFixture({
    "machines/a/claude/claude-projects/p/x.jsonl": [],
    "machines/b/claude/win-u-claude-projects/p/x.jsonl": [],
    "machines/b/claude/claude-history/h.jsonl": [],
  });
  assertEquals(expandDirs(`${root}/machines/*/claude/*claude-projects`), [
    `${root}/machines/a/claude/claude-projects`,
    `${root}/machines/b/claude/win-u-claude-projects`,
  ]);
  assertEquals(expandDirs(`${root}/nope/*`), []);
  assertEquals(expandDirs(`${root}/single`), [`${root}/single`]); // no *: returned as is
});

Deno.test("parseClaude names projects per root and counts a session archived on two machines once", async () => {
  const root = await writeFixture({
    "m1/projects/alpha/s.jsonl": [msg("id-1", "2026-11-10T10:00:00Z"), msg("id-2", "2026-11-10T11:00:00Z")],
    "m2/projects/alpha/s.jsonl": [msg("id-2", "2026-11-10T11:00:00Z")], // same call, second copy
    "m2/projects/beta/t.jsonl": [msg("id-3", "2026-11-11T10:00:00Z")],
  });
  const files = ["m1/projects/alpha/s.jsonl", "m2/projects/alpha/s.jsonl", "m2/projects/beta/t.jsonl"].map((f) => `${root}/${f}`);
  const { calls } = parseClaude(files, [`${root}/m1/projects`, `${root}/m2/projects`]);
  assertEquals(calls.length, 3);
  assertEquals(calls.map((c) => c.project).sort(), ["alpha", "alpha", "beta"]);
});

Deno.test("shouldReplace only takes a scan with more calls", () => {
  const snap = (calls: number[]) =>
    buildSnapshots({
      tool: "claudeCode",
      weeks: ["2026-W46"],
      calls: calls.map((h) => call(`2026-11-10T${String(h).padStart(2, "0")}:00:00Z`)),
      oldest: new Date(2026, 0, 1),
      now: new Date(2026, 11, 1),
      skipped: 0,
    })[0];
  assertEquals(shouldReplace(undefined, snap([1])), true);
  assertEquals(shouldReplace(snap([1, 2]), snap([1, 2, 3])), true);
  assertEquals(shouldReplace(snap([1, 2]), snap([1, 2])), false); // same count: keep the stored week
  assertEquals(shouldReplace(undefined, snap([])), false);
  assertEquals(shouldReplace(snap([1, 2, 3]), snap([1])), false); // logs pruned since the first scan
  assertEquals(shouldReplace(snap([1]), snap([])), false);
});

Deno.test("claude-code rescan reads every machine's projects dir and keeps stored weeks with more calls", async () => {
  const now = Date.now();
  const ago = (d: number) => new Date(now - d * DAY).toISOString();
  const root = await writeFixture({
    "machines/a/claude/claude-projects/p/s.jsonl": [msg("a1", ago(7)), msg("a0", ago(14))],
    "machines/b/claude/claude-projects/q/s.jsonl": [msg("b1", ago(7))],
  });
  backdate(root, ["machines/a/claude/claude-projects/p/s.jsonl", "machines/b/claude/claude-projects/q/s.jsonl"], new Date(now - 7 * DAY));
  const recent = isoWeek(new Date(now - 7 * DAY)), older = isoWeek(new Date(now - 14 * DAY));
  // Stored: the older week already has 5 calls (logs since pruned); the recent week only machine a's call.
  const stored = buildSnapshots({
    tool: "claudeCode",
    weeks: [older, recent],
    calls: [...[1, 2, 3, 4, 5].map((i) => call(new Date(now - 14 * DAY + i * 60_000).toISOString(), { session: `x${i}` })), call(ago(7))],
    oldest: new Date(now - 60 * DAY),
    now: new Date(now),
    skipped: 0,
  });
  const { ctx, written } = fakeContext("claude-code", { projectsDirs: [`${root}/machines/*/claude/*claude-projects`] }, stored);
  await claudeCode.methods.rescan.execute({ recent: 2, prices }, ctx);
  assertEquals(written.map((w) => [w.name, w.data.summary.calls]), [[`weekly-${recent}`, 2]]);
});

Deno.test("restore replaces only seeded or missing weeks of its own tool", async () => {
  const dir = await Deno.makeTempDir();
  const mk = (week: string, extra: Partial<WeeklySnapshot> = {}): WeeklySnapshot => ({
    tool: "codex",
    week,
    start: "2026-01-05",
    complete: true,
    scannedAt: "2026-10-10T00:00:00Z",
    summary: null,
    private: { skippedLines: 0, unpricedModels: [], projects: { p: { calls: 1, input: 1, output: 1, costUSD: null } }, subagentModelsByProject: {} },
    ...extra,
  });
  const source = `${dir}/snapshots.jsonl`;
  await Deno.writeTextFile(
    source,
    [mk("2026-W02"), mk("2026-W03"), mk("2026-W04"), { ...mk("2026-W02"), tool: "claudeCode" }].map((s) => JSON.stringify(s)).join("\n"),
  );
  const stored = [
    mk("2026-W02", { seeded: { from: "x", generatedAt: "y" } }), // seeded: replaced
    mk("2026-W03"), // scanned: kept
  ];
  const { ctx, written } = fakeContext("codex", {}, stored);
  await codex.methods.restore.execute({ source }, ctx);
  assertEquals(written.map((w) => w.name), ["weekly-2026-W02", "weekly-2026-W04"]);
  assertEquals(written[0].data.restored, { from: source });
  assertEquals(written[0].data.seeded, undefined);
  assertEquals(Object.keys(written[0].data.private.projects), ["p"]);
});

Deno.test("codex counts a rollout archived under sessions and archived_sessions once", async () => {
  const now = Date.now();
  const ts = new Date(now - 7 * DAY).toISOString();
  const rollout = [
    { type: "session_meta", timestamp: ts, payload: { cwd: "/r/proj" } },
    { type: "turn_context", timestamp: ts, payload: { model: "gpt-x" } },
    { type: "event_msg", timestamp: ts, payload: { type: "token_count", info: { total_token_usage: { n: 1 }, last_token_usage: { input_tokens: 5, output_tokens: 2 } } } },
  ];
  const root = await writeFixture({
    "machines/a/codex/codex-sessions/2026/11/rollout-1.jsonl": rollout,
    "machines/a/codex/codex-archived/rollout-1.jsonl": rollout,
  });
  backdate(root, ["machines/a/codex/codex-sessions/2026/11/rollout-1.jsonl", "machines/a/codex/codex-archived/rollout-1.jsonl"], new Date(now - 7 * DAY));
  const { ctx, written } = fakeContext("codex", { sessionsDirs: [`${root}/machines/*/codex/codex-sessions`, `${root}/machines/*/codex/codex-archived`] });
  await codex.methods.scanMissing.execute({ prices }, ctx);
  const week = written.find((w) => w.name === `weekly-${isoWeek(new Date(now - 7 * DAY))}`);
  assertEquals(week?.data.summary.calls, 1);
});
