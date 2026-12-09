import { assertEquals } from "jsr:@std/assert@1.0.19";
import { DatabaseSync } from "node:sqlite";
import { model } from "./opencode.ts";
import { completedWeeks, weekBounds } from "./_lib/week.ts";

function writeDatabase(path: string, dates: Date[]) {
  const db = new DatabaseSync(path);
  db.exec(
    "CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, data TEXT)",
  );
  const insert = db.prepare(
    "INSERT INTO message (id, session_id, time_created, data) VALUES (?, ?, ?, ?)",
  );
  dates.forEach((date, i) => {
    const created = date.getTime();
    insert.run(
      `m-${i}`,
      "s",
      created,
      JSON.stringify({
        id: `m-${i}`,
        sessionID: "s",
        role: "assistant",
        time: { created },
        modelID: "gpt-5.5",
        tokens: {
          input: 20,
          output: 10,
          reasoning: 4,
          cache: { read: 5, write: 2 },
        },
        cost: 0.01,
      }),
    );
  });
  db.close();
}

Deno.test("scanMissing writes only completed OpenCode weeks without a snapshot", async () => {
  const now = new Date();
  const weeks = completedWeeks(new Date(now.getTime() - 35 * 86_400_000), now);
  const oldWeek = weeks.at(-2)!, newWeek = weeks.at(-1)!;
  const dates = [oldWeek, newWeek].map((w) => {
    const d = weekBounds(w).start;
    d.setHours(12);
    return d;
  });
  const dir = await Deno.makeTempDir();
  writeDatabase(`${dir}/opencode.db`, dates);
  const written: { spec: string; name: string; data: any }[] = [];
  const ctx = {
    globalArgs: { databaseDirs: [dir] },
    definition: { name: "opencode" },
    repoDir: "/nonexistent-checkout",
    logger: { info() {} },
    queryData: () => Promise.resolve([{ name: `weekly-${oldWeek}` }]),
    writeResource: (spec: string, name: string, data: unknown) => {
      written.push({ spec, name, data });
      return Promise.resolve({ name });
    },
  };

  await model.methods.scanMissing.execute({}, ctx);
  assertEquals(written.map((w) => [w.spec, w.name, w.data.summary.calls]), [[
    "weekly",
    `weekly-${newWeek}`,
    1,
  ]]);
});

Deno.test("OpenCode scan status reports missing databases without reading the checkout", async () => {
  const dir = await Deno.makeTempDir();
  const written: unknown[] = [];
  const ctx = {
    globalArgs: { databaseDirs: [`${dir}/missing`] },
    definition: { name: "opencode" },
    repoDir: "/nonexistent-checkout",
    logger: { info() {} },
    queryData: () => Promise.resolve([]),
    writeResource: (_spec: string, _name: string, data: unknown) => {
      written.push(data);
      return Promise.resolve({});
    },
  };
  await model.methods.status.execute({}, ctx);
  assertEquals(written, [{
    configured: false,
    dirs: [`${dir}/missing`],
    databases: 0,
    hint: `No opencode.db files found under ${dir}/missing`,
  }]);
});
