import { assertEquals } from "jsr:@std/assert@1.0.19";
import { DatabaseSync } from "node:sqlite";
import { parseOpenCode } from "./opencode.ts";

async function database(
  dir: string,
  name: string,
  rows: Record<string, unknown>[],
) {
  await Deno.mkdir(dir, { recursive: true });
  const path = `${dir}/${name}`;
  const db = new DatabaseSync(path);
  db.exec(
    "CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, data TEXT)",
  );
  const insert = db.prepare(
    "INSERT INTO message (id, session_id, time_created, data) VALUES (?, ?, ?, ?)",
  );
  for (const row of rows) {
    const message = row.message as Record<string, unknown>;
    insert.run(
      String(message.id),
      String(message.sessionID),
      Number(message.timeCreated),
      JSON.stringify(message),
    );
  }
  db.close();
  return path;
}

Deno.test("parseOpenCode reads assistant usage metadata, ignores user messages, and never returns content", async () => {
  const dir = await Deno.makeTempDir();
  const ts = Date.parse("2026-12-01T10:00:00Z");
  const path = await database(dir, "opencode.db", [
    {
      message: {
        id: "assistant-1",
        sessionID: "session-1",
        role: "assistant",
        time: { created: ts },
        timeCreated: ts,
        modelID: "gpt-5.5",
        tokens: {
          input: 80,
          output: 35,
          reasoning: 15,
          cache: { read: 20, write: 10 },
        },
        cost: 0.005,
        content: "private prompt and response",
      },
    },
    {
      message: {
        id: "user-1",
        sessionID: "session-1",
        role: "user",
        time: { created: ts },
        timeCreated: ts,
        content: "private user message",
      },
    },
  ]);

  const parsed = parseOpenCode([path]);
  assertEquals(parsed.oldest?.toISOString(), "2026-12-01T10:00:00.000Z");
  assertEquals(parsed.skipped, 0);
  assertEquals(parsed.calls, [{
    ts: new Date(ts),
    session: "session-1",
    main: true,
    model: "gpt-5.5",
    project: "opencode",
    input: 80,
    cacheRead: 20,
    cacheWrite: 10,
    output: 35,
    reasoning: 15,
    costUSD: 0.005,
  }]);
  assertEquals(JSON.stringify(parsed).includes("private"), false);
});

Deno.test("parseOpenCode deduplicates messages present in more than one archived database", async () => {
  const dir = await Deno.makeTempDir();
  const message = {
    id: "same-message",
    sessionID: "session-1",
    role: "assistant",
    time: { created: Date.parse("2026-12-01T10:00:00Z") },
    tokens: { input: 1, output: 2, reasoning: 0, cache: { read: 0, write: 0 } },
    cost: 0.001,
  };
  const a = await database(dir, "a.db", [{ message }]);
  const b = await database(dir, "b.db", [{ message }]);
  assertEquals(parseOpenCode([a, b]).calls.length, 1);
});
