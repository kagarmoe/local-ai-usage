// Cost for weeks that were stored without one, when their raw logs are gone. A stored week keeps, per day,
// each model's prompt tokens (input + cache read + cache write together) and output, and the day's totals by
// token type, but not each model's split by type. So each model's prompt tokens are split in the day's
// proportions: an estimate, marked on the snapshot.
import type { ModelStat, ToolWeek } from "./aggregate.ts";
import type { Rate } from "./prices.ts";
import type { WeeklySnapshot } from "./scan.ts";
import { isoDow } from "./week.ts";

type Mix = Record<string, ModelStat>;
type Shares = { input: number; cacheRead: number; cacheWrite: number };

const add = (a: number | null, b: number | null) => (b === null ? a : (a ?? 0) + b);

function shares(t: { input: number; cacheRead: number; cacheWrite: number }): Shares {
  const total = t.input + t.cacheRead + t.cacheWrite;
  return total ? { input: t.input / total, cacheRead: t.cacheRead / total, cacheWrite: t.cacheWrite / total } : { input: 1, cacheRead: 0, cacheWrite: 0 };
}

function modelCost(s: ModelStat, sh: Shares, r: Rate | null): number | null {
  if (!r) return null;
  return (s.input * (sh.input * r.input + sh.cacheRead * r.cacheRead + sh.cacheWrite * r.cacheWrite) + s.output * r.output) / 1e6;
}

/** Price a mix in place with the given shares; returns its total (null when nothing in it is priced). */
function priceMix(mix: Mix, sh: Shares, rate: (model: string) => Rate | null, totals?: Map<string, number | null>): number | null {
  let total: number | null = null;
  for (const [model, s] of Object.entries(mix)) {
    s.costUSD = modelCost(s, sh, rate(model));
    total = add(total, s.costUSD);
    if (totals) totals.set(model, add(totals.get(model) ?? null, s.costUSD));
  }
  return total;
}

/**
 * The snapshot with estimated costs: per day, per hour, per model and for the week. `rate(model, date)` gives
 * the price in effect on a YYYY-MM-DD date. Weeks without a summary are returned as they are.
 */
export function repriceSnapshot(snap: WeeklySnapshot, rate: (model: string, date: string) => Rate | null): WeeklySnapshot {
  if (!snap.summary) return snap;
  const s: ToolWeek = structuredClone(snap.summary);
  const main = new Map<string, number | null>(), sub = new Map<string, number | null>();
  const dayShares = new Map<number, { sh: Shares; date: string }>();
  let week: number | null = null;
  for (const d of s.perDay) {
    const sh = shares(d.tokens);
    const at = (m: string) => rate(m, d.date);
    dayShares.set(isoDow(new Date(`${d.date}T12:00:00`)), { sh, date: d.date });
    d.costUSD = add(priceMix(d.models, sh, at, main), priceMix(d.subagentModels, sh, at, sub));
    week = add(week, d.costUSD);
  }
  for (const h of s.perHour) {
    const day = dayShares.get(h.dow);
    const sh = day?.sh ?? { input: 1, cacheRead: 0, cacheWrite: 0 };
    const at = (m: string) => rate(m, day?.date ?? s.perDay[0]?.date ?? "");
    h.costUSD = add(priceMix(h.models, sh, at), priceMix(h.subagentModels, sh, at));
  }
  for (const [m, stat] of Object.entries(s.models)) stat.costUSD = main.get(m) ?? null;
  for (const [m, stat] of Object.entries(s.subagentModels)) stat.costUSD = sub.get(m) ?? null;
  s.costUSD = week;
  return { ...snap, summary: s, repriced: { approximate: true, at: new Date().toISOString() } };
}
