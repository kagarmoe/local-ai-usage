// App chats (ChatGPT, Claude.ai, Claude Design, Muse) from data/apps.json: messages per week and tokens
// estimated from text length. Separate from the measured Claude Code and Codex series.
import type { Row, Series } from "./shape.ts";

export type AppStat = { conversations: number; messages: number; userMessages: number; assistantMessages: number; estTokens: number; models: Record<string, number> };
export type AppsWeek = { week: string; start: string; chatgpt?: AppStat; claude?: AppStat; claudeDesign?: AppStat; muse?: AppStat };
export type Apps = { charsPerToken: number; weeks: AppsWeek[] };
export type AppMeasure = "messages" | "estTokens";

export const APP_SERIES: Series = [
  { key: "chatgpt", label: "ChatGPT" },
  { key: "claude", label: "Claude.ai" },
  { key: "claudeDesign", label: "Claude Design" },
  { key: "muse", label: "Muse" },
];

/** ISO week label of a YYYY-MM-DD date (calendar date, no time zone). */
export function isoWeekOf(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  const thursday = new Date(d);
  thursday.setUTCDate(d.getUTCDate() + 3 - ((d.getUTCDay() + 6) % 7));
  const year = thursday.getUTCFullYear();
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const week1 = new Date(jan4);
  week1.setUTCDate(jan4.getUTCDate() - ((jan4.getUTCDay() + 6) % 7));
  const n = Math.round((thursday.getTime() - week1.getTime()) / (7 * 864e5)) + 1;
  return `${year}-W${String(n).padStart(2, "0")}`;
}

/**
 * One row per week from the first week with app chats to the last, with a 0 for an app in a week without
 * messages, so the time axis stays even. Only apps that appear at all become series.
 */
export function appRows(apps: Apps | null, measure: AppMeasure): { series: Series; rows: Row[] } {
  if (!apps || apps.weeks.length === 0) return { series: [], rows: [] };
  const weeks = [...apps.weeks].sort((a, b) => a.start.localeCompare(b.start));
  const series = APP_SERIES.filter((s) => weeks.some((w) => w[s.key as keyof AppsWeek]));
  const byWeek = new Map(weeks.map((w) => [w.week, w]));
  const rows: Row[] = [];
  const last = weeks[weeks.length - 1].start;
  for (let d = new Date(`${weeks[0].start}T00:00:00Z`); d.toISOString().slice(0, 10) <= last; d.setUTCDate(d.getUTCDate() + 7)) {
    const start = d.toISOString().slice(0, 10);
    const week = isoWeekOf(start);
    const w = byWeek.get(week);
    const row: Row = { week, start };
    for (const s of series) row[s.key] = (w?.[s.key as keyof AppsWeek] as AppStat | undefined)?.[measure] ?? 0;
    rows.push(row);
  }
  return { series, rows };
}

/** Total of a measure per app over all weeks, largest first. */
export function appTotals(apps: Apps | null, measure: AppMeasure): { label: string; total: number }[] {
  if (!apps) return [];
  return APP_SERIES.map((s) => ({
    label: s.label,
    total: apps.weeks.reduce((n, w) => n + ((w[s.key as keyof AppsWeek] as AppStat | undefined)?.[measure] ?? 0), 0),
  })).filter((t) => t.total > 0).sort((a, b) => b.total - a.total);
}
