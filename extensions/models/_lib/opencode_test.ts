import { assert, assertEquals } from "jsr:@std/assert@1.0.19";
import { DatabaseSync } from "node:sqlite";
import { checkSharedRowTolerance, findDbs, hostOf, QUERIES, scanOpenCode, SECRET_TABLES } from "./opencode.ts";
import { repriceSnapshot } from "./reprice.ts";

type Tok = { input?: number; output?: number; reasoning?: number; read?: number; write?: number };
type Row = { session: string; at: string; type?: string; provider?: string; model?: string; tok: Tok };
type Session = { id: string; at: string; parent?: string; dir?: string; model?: string; extra?: Tok };

/** One OpenCode database with only the columns the scanner reads. session_v2 totals = its rows + `extra`. */
async function fixtureDb(root: string, host: string, sessions: Session[], rows: Row[]): Promise<string> {
  const dir = `${root}/machines/${host}/opencode/opencode-db`;
  await Deno.mkdir(dir, { recursive: true });
  const db = new DatabaseSync(`${dir}/opencode.db`);
  db.exec(`CREATE TABLE session_v2 (id text PRIMARY KEY, parent_id text, directory text NOT NULL, model text,
    time_created integer NOT NULL, tokens_input integer NOT NULL DEFAULT 0, tokens_output integer NOT NULL DEFAULT 0,
    tokens_reasoning integer NOT NULL DEFAULT 0, tokens_cache_read integer NOT NULL DEFAULT 0, tokens_cache_write integer NOT NULL DEFAULT 0);
    CREATE TABLE session_message (id text PRIMARY KEY, session_id text NOT NULL, type text NOT NULL, seq integer NOT NULL,
    time_created integer NOT NULL, data text NOT NULL);`);
  const sum = (id: string, k: keyof Tok) =>
    rows.filter((r) => r.session === id).reduce((n, r) => n + (r.tok[k] ?? 0), 0);
  for (const s of sessions) {
    const t = (k: keyof Tok) => sum(s.id, k) + (s.extra?.[k] ?? 0);
    db.prepare(`INSERT INTO session_v2 VALUES (?,?,?,?,?,?,?,?,?,?)`).run(
      s.id, s.parent ?? null, s.dir ?? "/home/u/repos/proj", s.model ?? null, Date.parse(s.at),
      t("input"), t("output"), t("reasoning"), t("read"), t("write"),
    );
  }
  rows.forEach((r, i) => {
    const data: Record<string, unknown> = {
      tokens: { input: r.tok.input ?? 0, output: r.tok.output ?? 0, reasoning: r.tok.reasoning ?? 0, cache: { read: r.tok.read ?? 0, write: r.tok.write ?? 0 } },
    };
    if (r.provider) data.model = { providerID: r.provider, id: r.model ?? "m" };
    db.prepare(`INSERT INTO session_message VALUES (?,?,?,?,?,?)`).run(`m${i}`, r.session, r.type ?? "assistant", i, Date.parse(r.at), JSON.stringify(data));
  });
  db.close();
  return `${dir}/opencode.db`;
}

const W51 = "2026-W51"; // Mon 2026-12-14 .. Sun 2026-12-20, America/Los_Angeles
const NOW = new Date("2026-12-23T12:00:00-08:00");
const OPTS = { skipProviders: ["claude-agent"], tolerancePct: 5, toleranceFloor: 10_000, ratioFlag: 50 };
const day = (s: ReturnType<typeof scanOpenCode>[number], date: string) => s.summary!.perDay.find((d) => d.date === date)!;

Deno.test("opencode: output includes reasoning, reasoning is kept, model key is provider/model, compaction uses the session model", async () => {
  const root = await Deno.makeTempDir();
  const db = await fixtureDb(root, "boudicca", [
    { id: "s1", at: "2026-12-15T09:00:00-08:00", model: JSON.stringify({ providerID: "opencode-go", id: "kimi-k3" }) },
  ], [
    { session: "s1", at: "2026-12-15T09:01:00-08:00", provider: "opencode-go", model: "kimi-k3", tok: { input: 10, output: 300, reasoning: 200, read: 5000, write: 7 } },
    { session: "s1", at: "2026-12-15T09:02:00-08:00", type: "compaction", tok: { input: 1, output: 2, reasoning: 0, read: 3 } },
    { session: "s1", at: "2026-12-15T09:03:00-08:00", provider: "opencode-go", model: "kimi-k3", tok: {} }, // all zero: skipped
  ]);
  const [w] = scanOpenCode([{ host: "boudicca", path: db }], [W51], NOW, OPTS);
  const d = day(w, "2026-12-15");
  assertEquals(d.calls, 2);
  assertEquals(d.tokens, { input: 11, cacheRead: 5003, cacheWrite: 7, output: 502, reasoning: 200 });
  assertEquals(Object.keys(d.models), ["opencode-go/kimi-k3"]);
  assertEquals(d.models["opencode-go/kimi-k3"].output, 502);
});

Deno.test("opencode: claude-agent rows are skipped from totals and counted, but stay on both sides of reconcile", async () => {
  const root = await Deno.makeTempDir();
  const db = await fixtureDb(root, "boudicca", [{ id: "s1", at: "2026-12-16T10:00:00-08:00" }], [
    { session: "s1", at: "2026-12-16T10:01:00-08:00", provider: "opencode-go", tok: { input: 100_000, output: 100_000, read: 100_000 } },
    { session: "s1", at: "2026-12-16T10:02:00-08:00", provider: "claude-agent", tok: { input: 50_000, output: 50_000, read: 50_000 } },
  ]);
  const [w] = scanOpenCode([{ host: "boudicca", path: db }], [W51], NOW, OPTS);
  assertEquals(w.skippedProviderRows, 1);
  assertEquals(day(w, "2026-12-16").tokens.input, 100_000);
  const tbm = w.hosts!.boudicca.perDay.find((d) => d.date === "2026-12-16")!.tokensByModel;
  assertEquals(tbm["opencode-go/m"], { calls: 1, input: 100_000, cacheRead: 100_000, cacheWrite: 0, output: 100_000, reasoning: 0 });
  const r = w.reconcile!.boudicca.find((x) => x.date === "2026-12-16")!;
  assertEquals(r.rowTokens.input, 150_000);
  assertEquals(r.leftover.input, 0);
  assert(r.withinTolerance);
});

Deno.test("opencode: a multi-week scan counts skipped rows per week, not the scan total", async () => {
  const root = await Deno.makeTempDir();
  const db = await fixtureDb(root, "boudicca", [
    { id: "a", at: "2026-12-09T10:00:00-08:00" },
    { id: "b", at: "2026-12-16T10:00:00-08:00" },
  ], [
    { session: "a", at: "2026-12-09T10:01:00-08:00", provider: "claude-agent", tok: { output: 1 } },
    { session: "a", at: "2026-12-09T10:02:00-08:00", provider: "claude-agent", tok: { output: 1 } },
    { session: "a", at: "2026-12-09T10:03:00-08:00", provider: "opencode-go", tok: { output: 1 } },
    { session: "b", at: "2026-12-16T10:01:00-08:00", provider: "claude-agent", tok: { output: 1 } },
    { session: "b", at: "2026-12-16T10:02:00-08:00", provider: "opencode-go", tok: { output: 1 } },
  ]);
  const snaps = scanOpenCode([{ host: "boudicca", path: db }], ["2026-W50", W51], NOW, OPTS);
  assertEquals(snaps.map((s) => [s.week, s.skippedProviderRows]), [["2026-W50", 2], [W51, 1]]);
});

Deno.test("opencode: the tolerance check uses the exact percentage; two databases on one host keep separate keys", async () => {
  const root = await Deno.makeTempDir();
  const db = await fixtureDb(root, "boudicca", [{ id: "s", at: "2026-12-17T09:00:00-08:00", extra: { input: 5_004 } }], [
    { session: "s", at: "2026-12-17T09:01:00-08:00", provider: "opencode-go", tok: { input: 94_996 } },
  ]);
  const [w] = scanOpenCode([{ host: "boudicca", path: db }], [W51], NOW, OPTS);
  const r = w.reconcile!.boudicca.find((x) => x.date === "2026-12-17")!;
  assertEquals([r.pct.input, r.withinTolerance], [5, false]); // 5.004% reported as 5, still over 5%
  const other = await fixtureDb(`${root}/second`, "boudicca", [], []);
  const dbs = findDbs([`${root}/machines/*/opencode/opencode-db/opencode.db`, `${root}/second/machines/*/opencode/opencode-db/opencode.db`]);
  assertEquals(dbs.map((d) => d.host), ["boudicca", "boudicca#2"]);
  assertEquals(dbs[1].path, other);
});

Deno.test("opencode: child sessions are subagent calls; the day boundary is local midnight", async () => {
  const root = await Deno.makeTempDir();
  const db = await fixtureDb(root, "boudicca", [
    { id: "root", at: "2026-12-15T23:00:00-08:00" },
    { id: "kid", at: "2026-12-15T23:30:00-08:00", parent: "root" },
  ], [
    { session: "root", at: "2026-12-15T23:59:00-08:00", provider: "opencode-go", tok: { output: 1 } },
    { session: "kid", at: "2026-12-16T00:01:00-08:00", provider: "ollama", model: "qwen3.5:9b", tok: { output: 1 } },
  ]);
  const [w] = scanOpenCode([{ host: "boudicca", path: db }], [W51], NOW, OPTS);
  assertEquals(day(w, "2026-12-15").calls, 1);
  assertEquals(Object.keys(day(w, "2026-12-15").models), ["opencode-go/m"]);
  assertEquals(day(w, "2026-12-16").calls, 1);
  assertEquals(Object.keys(day(w, "2026-12-16").subagentModels), ["ollama/qwen3.5:9b"]);
});

Deno.test("opencode: reconcile flags a field over tolerance, keeps the leftover out of perDay, and ignores fields under the floor", async () => {
  const root = await Deno.makeTempDir();
  const db = await fixtureDb(root, "boudicca", [
    { id: "ok", at: "2026-12-17T09:00:00-08:00", extra: { input: 2_000 } }, // 2% of 100k
    { id: "bad", at: "2026-12-18T09:00:00-08:00", extra: { input: 6_000 } }, // 6% of 100k
    { id: "tiny", at: "2026-12-19T09:00:00-08:00", extra: { write: 500 } }, // 50% off, but cache-write total 1,000 < floor
  ], [
    { session: "ok", at: "2026-12-17T09:01:00-08:00", provider: "opencode-go", tok: { input: 98_000, output: 20_000 } },
    { session: "bad", at: "2026-12-18T09:01:00-08:00", provider: "opencode-go", tok: { input: 94_000, output: 20_000 } },
    { session: "tiny", at: "2026-12-19T09:01:00-08:00", provider: "opencode-go", tok: { input: 50_000, write: 500 } },
  ]);
  const [w] = scanOpenCode([{ host: "boudicca", path: db }], [W51], NOW, OPTS);
  const r = (date: string) => w.reconcile!.boudicca.find((x) => x.date === date)!;
  assertEquals([r("2026-12-17").withinTolerance, r("2026-12-18").withinTolerance, r("2026-12-19").withinTolerance], [true, false, true]);
  assertEquals(r("2026-12-18").leftover.input, 6_000);
  assertEquals(r("2026-12-18").pct.input, 6);
  assertEquals(day(w, "2026-12-18").tokens.input, 94_000);
});

Deno.test("opencode: a session crossing the week boundary is reconciled against all its rows", async () => {
  const root = await Deno.makeTempDir();
  const db = await fixtureDb(root, "boudicca", [{ id: "late", at: "2026-12-20T23:50:00-08:00" }], [
    { session: "late", at: "2026-12-20T23:55:00-08:00", provider: "opencode-go", tok: { input: 50_000, output: 50_000 } },
    { session: "late", at: "2026-12-21T00:10:00-08:00", provider: "opencode-go", tok: { input: 50_000, output: 50_000 } },
  ]);
  const [w] = scanOpenCode([{ host: "boudicca", path: db }], [W51], NOW, OPTS);
  const r = w.reconcile!.boudicca.find((x) => x.date === "2026-12-20")!;
  assertEquals(r.rowTokens.input, 100_000);
  assert(r.withinTolerance);
  assertEquals(day(w, "2026-12-20").tokens.input, 50_000); // totals stay in the week
});

Deno.test("opencode: ratios per day and model, flagged above ratioFlag; output 0 gives no ratio", async () => {
  const root = await Deno.makeTempDir();
  const db = await fixtureDb(root, "boudicca", [{ id: "s1", at: "2026-12-15T09:00:00-08:00" }], [
    { session: "s1", at: "2026-12-15T09:01:00-08:00", provider: "opencode-go", model: "a", tok: { read: 5_100, output: 100 } },
    { session: "s1", at: "2026-12-15T09:02:00-08:00", provider: "opencode-go", model: "b", tok: { read: 900, input: 1 } },
  ]);
  const [w] = scanOpenCode([{ host: "boudicca", path: db }], [W51], NOW, OPTS);
  const r = day(w, "2026-12-15").ratios!;
  assertEquals(r.models["opencode-go/a"], { cacheRead: 5_100, output: 100, ratio: 51, flagged: true });
  assertEquals(r.models["opencode-go/b"], { cacheRead: 900, output: 0, ratio: null, flagged: false });
  assertEquals(r.all, { cacheRead: 6_000, output: 100, ratio: 60, flagged: true });
});

Deno.test("opencode: databases are found per host under the archive pattern", async () => {
  const root = await Deno.makeTempDir();
  await fixtureDb(root, "boudicca", [{ id: "a", at: "2026-12-15T09:00:00-08:00" }], [
    { session: "a", at: "2026-12-15T09:01:00-08:00", provider: "opencode-go", tok: { output: 1 } },
  ]);
  await fixtureDb(root, "hestia", [{ id: "b", at: "2026-12-15T09:00:00-08:00" }], [
    { session: "b", at: "2026-12-15T09:01:00-08:00", provider: "opencode-go", tok: { output: 2 } },
  ]);
  const dbs = findDbs([`${root}/machines/*/opencode/opencode-db/opencode.db`]);
  assertEquals(dbs.map((d) => d.host), ["boudicca", "hestia"]);
  assertEquals(hostOf("/x/opencode.db"), "local");
  const [w] = scanOpenCode(dbs, [W51], NOW, OPTS);
  assertEquals(Object.keys(w.hosts!), ["boudicca", "hestia"]);
  assertEquals(w.hosts!.hestia.perDay.find((d) => d.date === "2026-12-15")!.tokens.output, 2);
  assertEquals(day(w, "2026-12-15").tokens.output, 3);
});

Deno.test("opencode: no query names a table that holds secrets", () => {
  for (const sql of Object.values(QUERIES)) {
    for (const t of SECRET_TABLES) assert(!new RegExp(`\\b${t}\\b`, "i").test(sql), `${t} in ${sql}`);
  }
});

Deno.test("oikos-14 (R8-1 & R8-2): shared-row tolerance helper and priced W51 scan", async () => {
  const tolOk = checkSharedRowTolerance(
    { input: 100_000, output: 1_000, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
    { input: 96_000, output: 1_000, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
    { tolerancePct: 5, toleranceFloor: 10_000 },
  );
  assertEquals(tolOk.withinTolerance, true);
  assertEquals(tolOk.leftover.input, 4_000);

  const tolFail = checkSharedRowTolerance(
    { input: 100_000, output: 1_000, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
    { input: 90_000, output: 1_000, reasoning: 0, cacheRead: 0, cacheWrite: 0 },
    { tolerancePct: 5, toleranceFloor: 10_000 },
  );
  assertEquals(tolFail.withinTolerance, false);

  const db = await fixtureDb(await Deno.makeTempDir(), "boudicca", [{ id: "s1", at: "2026-12-16T10:00:00-08:00" }], [
    { session: "s1", at: "2026-12-16T10:01:00-08:00", provider: "opencode-go", model: "claude-opus-4-7", tok: { input: 1_000_000, output: 100_000 } },
  ]);
  const [w51] = scanOpenCode([{ host: "boudicca", path: db }], [W51], NOW, OPTS);
  const priced = repriceSnapshot(w51, (m) => (m.endsWith("claude-opus-4-7") ? { input: 5, cacheRead: 0.5, cacheWrite: 6.25, output: 25 } : null));
  assertEquals(priced.summary?.costUSD, 7.5);
  assertEquals(priced.repriced?.approximate, true);
});
