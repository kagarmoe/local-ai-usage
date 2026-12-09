// App chats (ChatGPT, Claude.ai, Claude Design, Muse) from the data exports in the chat archive.
// The exports carry no token counts, so tokens are an estimate: characters / 4. Messages are keyed by id,
// so overlapping exports (each ChatGPT or Muse export repeats the whole history) count every message once.
import { isoWeek, localDate, weekStart } from "./week.ts";

export const APPS = ["chatgpt", "claude", "claudeDesign", "muse"] as const;
export type App = typeof APPS[number];

/** One user or assistant message from an app export. */
export type AppMessage = {
  app: App;
  id: string;
  conversation: string;
  role: "user" | "assistant";
  ts: Date;
  chars: number;
  model: string | null;
};

/** Per app and week: what the dashboard publishes. */
export type AppWeek = {
  conversations: number;
  messages: number;
  userMessages: number;
  assistantMessages: number;
  estTokens: number;
  models: Record<string, number>; // assistant messages per model, where the export names it
};
export type AppsWeek = { week: string; start: string } & Partial<Record<App, AppWeek>>;

export const CHARS_PER_TOKEN = 4;

// deno-lint-ignore no-explicit-any
type Json = any;

const textOf = (v: unknown): string => {
  if (typeof v === "string") return v;
  if (Array.isArray(v)) return v.map(textOf).join("\n");
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (typeof o.text === "string") return o.text;
  }
  return "";
};

const time = (v: unknown): Date | null => {
  if (typeof v === "number" && Number.isFinite(v)) return new Date(v < 1e12 ? v * 1000 : v);
  if (typeof v === "string" && v) {
    const t = Date.parse(v);
    return Number.isFinite(t) ? new Date(t) : null;
  }
  return null;
};

/** ChatGPT `conversations*.json`: every visible user/assistant message in each conversation's mapping. */
export function chatgptMessages(conversations: Json[]): AppMessage[] {
  const out: AppMessage[] = [];
  for (const c of conversations) {
    const conversation = String(c?.conversation_id ?? c?.id ?? "");
    for (const node of Object.values(c?.mapping ?? {}) as Json[]) {
      const m = node?.message;
      const role = m?.author?.role;
      if (!m?.id || (role !== "user" && role !== "assistant")) continue;
      if (m.metadata?.is_visually_hidden_from_conversation) continue;
      const parts = m.content?.parts;
      const text = Array.isArray(parts) ? parts.filter((p: unknown) => typeof p === "string").join("\n") : textOf(m.content?.text);
      const ts = time(m.create_time);
      if (!text.trim() || !ts) continue;
      out.push({
        app: "chatgpt",
        id: String(m.id),
        conversation,
        role,
        ts,
        chars: text.length,
        model: role === "assistant" ? (m.metadata?.model_slug ?? null) : null,
      });
    }
  }
  return out;
}

/** Claude.ai `conversations.json`. */
export function claudeMessages(conversations: Json[]): AppMessage[] {
  const out: AppMessage[] = [];
  for (const c of conversations) {
    for (const m of (c?.chat_messages ?? []) as Json[]) {
      const text = (typeof m?.text === "string" && m.text.trim()) ? m.text : textOf(m?.content);
      const ts = time(m?.created_at);
      if (!m?.uuid || !text.trim() || !ts) continue;
      out.push({
        app: "claude",
        id: String(m.uuid),
        conversation: String(c.uuid ?? ""),
        role: m.sender === "human" || m.sender === "user" ? "user" : "assistant",
        ts,
        chars: text.length,
        model: null,
      });
    }
  }
  return out;
}

/** One Claude Design chat (`design_chats/<uuid>.json`). */
export function claudeDesignMessages(chat: Json): AppMessage[] {
  const out: AppMessage[] = [];
  for (const m of (chat?.messages ?? []) as Json[]) {
    const c = m?.content ?? {};
    const text = typeof c.content === "string" ? c.content : textOf(c.content);
    const ts = time(c.timestamp ?? m?.created_at);
    const id = m?.uuid ?? c.id;
    if (!id || !text.trim() || !ts) continue;
    out.push({
      app: "claudeDesign",
      id: String(id),
      conversation: String(chat.uuid ?? ""),
      role: (m.role ?? c.role) === "user" ? "user" : "assistant",
      ts,
      chars: text.length,
      model: null,
    });
  }
  return out;
}

/** The merged Muse turns (`markdown/muse/turns.json`, written by the chat-logs import). One conversation. */
export function museMessages(turns: Json[]): AppMessage[] {
  const out: AppMessage[] = [];
  for (const t of turns) {
    const ts = time(t?.createdAt);
    const text = typeof t?.content === "string" ? t.content : "";
    if (!t?.turnId || !text.trim() || !ts) continue;
    out.push({ app: "muse", id: String(t.turnId), conversation: "muse", role: t.role === "user" ? "user" : "assistant", ts, chars: text.length, model: null });
  }
  return out;
}

/** Weekly totals per app, oldest week first; messages repeated across exports (same app and id) count once. */
export function appWeeks(messages: AppMessage[]): AppsWeek[] {
  const seen = new Set<string>();
  const weeks = new Map<string, AppsWeek>();
  const convs = new Map<string, Set<string>>();
  for (const m of messages) {
    const key = `${m.app}\u0000${m.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const week = isoWeek(m.ts);
    const w = weeks.get(week) ?? { week, start: localDate(weekStart(m.ts)) };
    weeks.set(week, w);
    const a = (w[m.app] ??= { conversations: 0, messages: 0, userMessages: 0, assistantMessages: 0, estTokens: 0, models: {} });
    a.messages++;
    if (m.role === "user") a.userMessages++;
    else a.assistantMessages++;
    a.estTokens += Math.round(m.chars / CHARS_PER_TOKEN);
    if (m.model) a.models[m.model] = (a.models[m.model] ?? 0) + 1;
    const ck = `${week}\u0000${m.app}`;
    const set = convs.get(ck) ?? new Set<string>();
    set.add(m.conversation);
    convs.set(ck, set);
  }
  for (const [ck, set] of convs) {
    const [week, app] = ck.split("\u0000") as [string, App];
    weeks.get(week)![app]!.conversations = set.size;
  }
  return [...weeks.values()].sort((a, b) => a.week.localeCompare(b.week));
}
