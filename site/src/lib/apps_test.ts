import { assertEquals } from "jsr:@std/assert@1.0.19";
import { appRows, appTotals, isoWeekOf, type Apps } from "./apps.ts";

const stat = (messages: number, estTokens = messages * 10) => ({ conversations: 1, messages, userMessages: 0, assistantMessages: messages, estTokens, models: {} });

Deno.test("isoWeekOf follows ISO weeks across year ends", () => {
  assertEquals(isoWeekOf("2025-12-29"), "2026-W01");
  assertEquals(isoWeekOf("2023-03-13"), "2023-W11");
  assertEquals(isoWeekOf("2026-12-07"), "2026-W50");
});

Deno.test("appRows fills quiet weeks with zeros and keeps only apps that appear", () => {
  const apps: Apps = {
    charsPerToken: 4,
    weeks: [
      { week: "2026-W01", start: "2025-12-29", chatgpt: stat(3) },
      { week: "2026-W04", start: "2026-01-19", chatgpt: stat(1), muse: stat(2) },
    ],
  };
  const { series, rows } = appRows(apps, "messages");
  assertEquals(series.map((s) => s.key), ["chatgpt", "muse"]);
  assertEquals(rows.map((r) => [r.week, r.chatgpt, r.muse]), [["2026-W01", 3, 0], ["2026-W02", 0, 0], ["2026-W03", 0, 0], ["2026-W04", 1, 2]]);
  assertEquals(appRows(null, "messages"), { series: [], rows: [] });
  assertEquals(appTotals(apps, "estTokens"), [{ label: "ChatGPT", total: 40 }, { label: "Muse", total: 20 }]);
});
