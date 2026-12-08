import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1.0.19";
import { model as claudeCode } from "../claude_code.ts";
import { model as codex } from "../codex.ts";
import { render } from "./dashboard_data.ts";
import { buildSnapshots, readPublished, type WeeklySnapshot } from "./scan.ts";
import { buildSummary, renderMarkdown } from "./summary.ts";
import { call } from "./test_util.ts";

const NOW = new Date("2026-10-20T16:17:00Z");
// W40 incomplete (logs start mid-week) with no codex calls; W41 has both tools, an "other" model, and per-tool extras.
const cc = buildSnapshots({
  tool: "claudeCode", weeks: ["2026-W40", "2026-W41"], oldest: new Date(2026, 8, 30), now: NOW, skipped: 3,
  calls: [
    call("2026-09-30T09:00:00-07:00", { project: "private-app" }),
    call("2026-10-06T09:00:00-07:00", { project: "private-app", session: "s2" }),
    call("2026-10-06T10:00:00-07:00", { main: false, model: "arn:aws:bedrock:acct/x", session: "s2" }),
  ],
}).map((s) => ({ ...s, costCheck: { sessions: 1, deltaPct: 5 } }));
const cx = buildSnapshots({
  tool: "codex", weeks: ["2026-W40", "2026-W41"], oldest: new Date(2026, 8, 1), now: NOW, skipped: 0,
  calls: [call("2026-10-07T10:00:00-07:00", { model: "gpt-5.5", project: "secret-proj", costUSD: null, reasoning: 7 })],
}).map((s) => ({ ...s, rateLimits: { fiveHourPeakPct: 51, weeklyPeakPct: 14 } }));
const events = [{ date: "2026-10-09", label: "Plugins and skills pruned" }];

/** Publish snapshots the way the workflow does (summary, then the dashboard's data files) into a temp dir. */
async function publish(snaps: WeeklySnapshot[]) {
  const pub = buildSummary(snaps, events);
  const dir = await Deno.makeTempDir();
  for (const f of (await render(pub)).files) await Deno.writeTextFile(`${dir}/${f.pathname.split("/").pop()}`, f.content);
  return { pub, dir };
}

function fakeContext(name: string, stored: string[]) {
  const written: { spec: string; name: string; data: any }[] = [];
  const ctx = {
    globalArgs: {},
    definition: { name },
    repoDir: "/nonexistent",
    logger: { info() {} },
    queryData: () => Promise.resolve(stored.map((w) => ({ name: `weekly-${w}` }))),
    writeResource: (spec: string, n: string, data: unknown) => {
      written.push({ spec, name: n, data });
      return Promise.resolve({ name: n });
    },
  };
  return { ctx, written };
}

Deno.test("seed then republish reproduces the published summary exactly", async () => {
  const { pub, dir } = await publish([...cc, ...cx]);
  const a = fakeContext("claude-code", []), b = fakeContext("codex", []);
  await claudeCode.methods.seed.execute({ source: dir }, a.ctx);
  await codex.methods.seed.execute({ source: dir }, b.ctx);
  const seeded = [...a.written, ...b.written].map((w) => w.data as WeeklySnapshot);
  assertEquals(JSON.stringify(buildSummary(seeded, events)), JSON.stringify(pub));
});

Deno.test("seed writes one weekly resource per published week, null summary where the tool had no calls", async () => {
  const { dir } = await publish([...cc, ...cx]);
  const { ctx, written } = fakeContext("codex", []);
  await codex.methods.seed.execute({ source: dir }, ctx);
  assertEquals(written.map((w) => [w.spec, w.name, w.data.tool, w.data.summary?.calls ?? null]), [
    ["weekly", "weekly-2026-W41", "codex", 1],
    ["weekly", "weekly-2026-W40", "codex", null],
  ]);
  assertEquals(written[1].data.complete, false); // W40 published as incomplete
  assertEquals(written[0].data.seeded.generatedAt, NOW.toISOString());
});

Deno.test("seed never overwrites a stored week", async () => {
  const { dir } = await publish([...cc, ...cx]);
  const { ctx, written } = fakeContext("claude-code", ["2026-W41"]);
  await claudeCode.methods.seed.execute({ source: dir }, ctx);
  assertEquals(written.map((w) => w.name), ["weekly-2026-W40"]);
});

Deno.test("seeded snapshots carry no private detail, and the private report says so", async () => {
  const { dir } = await publish([...cc, ...cx]);
  const { ctx, written } = fakeContext("claude-code", []);
  await claudeCode.methods.seed.execute({ source: dir }, ctx);
  const json = JSON.stringify(written.map((w) => w.data));
  for (const secret of ["private-app", "secret-proj", "arn:aws"]) assert(!json.includes(secret), secret);
  assert(renderMarkdown(written.map((w) => w.data)).includes("Seeded from the published data"));
});

Deno.test("readPublished refuses an unknown schema version", async () => {
  const dir = await Deno.makeTempDir();
  await Deno.writeTextFile(`${dir}/meta.json`, JSON.stringify({ schemaVersion: 2 }));
  await Deno.writeTextFile(`${dir}/weeks.jsonl`, "");
  await assertRejects(() => readPublished(dir), Error, "schemaVersion");
});
