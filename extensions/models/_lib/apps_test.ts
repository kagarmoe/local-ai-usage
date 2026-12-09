import { assertEquals } from "jsr:@std/assert@1.0.19";
import { appWeeks, chatgptMessages, claudeDesignMessages, claudeMessages, museMessages } from "./apps.ts";
import { render } from "./dashboard_data.ts";
import { buildSummary, publicApps } from "./summary.ts";
import { readAppMessages } from "../app_chats.ts";
import { writeFixture } from "./test_util.ts";

const chatgptConv = {
  conversation_id: "c1",
  mapping: {
    a: { message: { id: "m1", author: { role: "user" }, create_time: 1700000000, content: { content_type: "text", parts: ["12345678"] } } },
    b: { message: { id: "m2", author: { role: "assistant" }, create_time: 1700000060, content: { parts: ["abcd"] }, metadata: { model_slug: "gpt-4o" } } },
    c: { message: { id: "m3", author: { role: "system" }, create_time: 1700000000, content: { parts: ["sys"] } } },
    d: { message: { id: "m4", author: { role: "user" }, create_time: 1700000000, content: { parts: ["hidden"] }, metadata: { is_visually_hidden_from_conversation: true } } },
    e: { message: null },
  },
};

Deno.test("chatgptMessages keeps visible user and assistant text, with the model", () => {
  const m = chatgptMessages([chatgptConv]);
  assertEquals(m.map((x) => [x.id, x.role, x.chars, x.model]), [["m1", "user", 8, null], ["m2", "assistant", 4, "gpt-4o"]]);
});

Deno.test("claude, Claude Design and Muse parsers skip empty messages", () => {
  const claude = claudeMessages([{ uuid: "k", chat_messages: [
    { uuid: "u1", sender: "human", created_at: "2026-11-02T10:00:00Z", text: "Hi" },
    { uuid: "u2", sender: "assistant", created_at: "2026-11-02T10:01:00Z", text: "", content: [] },
  ] }]);
  assertEquals(claude.map((x) => [x.id, x.role]), [["u1", "user"]]);
  const design = claudeDesignMessages({ uuid: "d", messages: [{ uuid: "x", role: "assistant", content: { content: "Done", timestamp: "2026-06-29T00:00:00Z" } }] });
  assertEquals(design.map((x) => [x.app, x.role, x.chars]), [["claudeDesign", "assistant", 4]]);
  const muse = museMessages([{ turnId: "t1", role: "user", createdAt: "2026-10-03T00:00:00Z", content: "Hello" }, { turnId: "t2", role: "assistant", createdAt: "2026-10-03T00:00:01Z", content: "" }]);
  assertEquals(muse.map((x) => x.id), ["t1"]);
});

Deno.test("appWeeks counts a message repeated across exports once, per app and week", () => {
  const twice = [...chatgptMessages([chatgptConv]), ...chatgptMessages([chatgptConv])];
  const [w] = appWeeks(twice);
  assertEquals(w.chatgpt, { conversations: 1, messages: 2, userMessages: 1, assistantMessages: 1, estTokens: 3, models: { "gpt-4o": 1 } });
  assertEquals(w.claude, undefined);
});

Deno.test("readAppMessages finds every export in the archive layout", async () => {
  const root = await writeFixture({
    "machines/b/imports/raw/chatgpt/export-1/conversations-000.json": [],
    "machines/b/imports/raw/claude_web/conversations-000/conversations.json": [],
    "machines/b/imports/raw/claude_design/design_chats-000/design_chats/d.json": [],
    "machines/b/imports/markdown/muse/turns.json": [],
  });
  // writeFixture writes JSON lines; replace with real JSON documents.
  const put = (rel: string, v: unknown) => Deno.writeTextFileSync(`${root}/${rel}`, JSON.stringify(v));
  put("machines/b/imports/raw/chatgpt/export-1/conversations-000.json", [chatgptConv]);
  put("machines/b/imports/raw/claude_web/conversations-000/conversations.json", [{ uuid: "k", chat_messages: [{ uuid: "u1", sender: "human", created_at: "2026-11-02T10:00:00Z", text: "Hi" }] }]);
  put("machines/b/imports/raw/claude_design/design_chats-000/design_chats/d.json", { uuid: "d", messages: [{ uuid: "x", role: "user", content: { content: "Go", timestamp: "2026-06-29T00:00:00Z" } }] });
  put("machines/b/imports/markdown/muse/turns.json", [{ turnId: "t1", role: "user", createdAt: "2026-10-03T00:00:00Z", content: "Hello" }]);
  const base = `${root}/machines/*/imports`;
  const { messages, files } = readAppMessages({
    chatgptDirs: [`${base}/raw/chatgpt`],
    claudeDirs: [`${base}/raw/claude_web`],
    claudeDesignDirs: [`${base}/raw/claude_design`],
    museDirs: [`${base}/markdown/muse`],
  });
  assertEquals(files, 4);
  assertEquals(messages.map((m) => m.app).sort(), ["chatgpt", "chatgpt", "claude", "claudeDesign", "muse"]);
});

Deno.test("publicApps drops the scan time and maps unusual model ids to other; render adds data/apps.json", async () => {
  const weeks = appWeeks(chatgptMessages([chatgptConv]));
  weeks[0].chatgpt!.models["ft:gpt-4o:org-123:x"] = 2;
  const pub = publicApps({ scannedAt: "2026-12-09T00:00:00Z", charsPerToken: 4, weeks } as never)!;
  assertEquals(Object.keys(pub), ["charsPerToken", "weeks"]);
  assertEquals(pub.weeks[0].chatgpt!.models, { "gpt-4o": 1, other: 2 });

  const without = await render(buildSummary([], []));
  const withApps = await render(buildSummary([], [], pub));
  assertEquals(without.files.map((f) => f.pathname), ["data/meta.json", "data/weeks.jsonl"]);
  assertEquals(withApps.files.map((f) => f.pathname), ["data/meta.json", "data/weeks.jsonl", "data/apps.json"]);
  assertEquals(without.hash === withApps.hash, false);
});
