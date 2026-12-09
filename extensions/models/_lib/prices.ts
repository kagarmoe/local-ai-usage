import { parse, stringify } from "jsr:@std/yaml@1.3.0";
import { z } from "npm:zod@4.3.6";

/** USD per million tokens. */
export const RateSchema = z.object({ input: z.number(), cacheRead: z.number(), cacheWrite: z.number(), output: z.number() });
/** prices.yaml as data. Scans placed on a worker take it as an argument: a worker has no checkout to read. */
const Table = z.record(z.string(), RateSchema);
export const PricesSchema = z.object({
  claude: Table,
  /** Codex rates entered by hand (models OpenAI does not list); they win over the monthly tables. */
  codex: Table,
  /** OpenAI list prices by month (YYYY-MM), fetched from the pricing page or its Wayback captures. */
  codexByMonth: z.record(z.string(), Table).optional(),
  /** Where each month's table came from (a Wayback capture or the live page, and when). */
  codexSources: z.record(z.string(), z.string()).optional(),
});
export type Rate = z.infer<typeof RateSchema>;
export type Prices = z.infer<typeof PricesSchema>;

const HEADER = "# USD per million tokens. claude: scans add missing models from cost-state records. codex: rates entered by hand\n" +
  "# (they win). codexByMonth: OpenAI list prices per month, fetched by prices fetchOpenAI.\n";

export function loadPrices(path: string): Prices {
  const p = (parse(Deno.readTextFileSync(path)) ?? {}) as Partial<Prices>;
  return {
    claude: p.claude ?? {},
    codex: p.codex ?? {},
    ...(p.codexByMonth ? { codexByMonth: p.codexByMonth } : {}),
    ...(p.codexSources ? { codexSources: p.codexSources } : {}),
  };
}

export function savePrices(path: string, p: Prices): void {
  Deno.writeTextFileSync(path, HEADER + stringify(p, { sortKeys: true }));
}

/** `prices` plus every rate in `added` for a model it lacks. Existing rates are kept unchanged. */
export function addRates(prices: Prices, added: Record<string, Rate>): { prices: Prices; models: string[] } {
  const models = Object.keys(added).filter((m) => !prices.claude[m]).sort();
  const claude = { ...prices.claude };
  for (const m of models) claude[m] = added[m];
  return { prices: { ...prices, claude }, models };
}

/** Cost of one call, or null when the model has no rate. Reasoning is inside output, so it is not priced again. */
export function priceCall(
  rates: Record<string, Rate>,
  c: { model: string; input: number; cacheRead: number; cacheWrite: number; output: number },
): number | null {
  const r = rates[c.model];
  return r ? (c.input * r.input + c.cacheRead * r.cacheRead + c.cacheWrite * r.cacheWrite + c.output * r.output) / 1e6 : null;
}

/** YYYY-MM of a date, in UTC. */
export const monthOf = (d: Date) => d.toISOString().slice(0, 7);

/**
 * The Codex rate for a model in a month: a hand-entered rate first, then that month's list price, then the
 * nearest earlier month that lists the model, then the nearest later one. Null when no table has it.
 */
export function codexRate(p: Pick<Prices, "codex" | "codexByMonth">, model: string, month: string): Rate | null {
  if (p.codex[model]) return p.codex[model];
  const byMonth = p.codexByMonth ?? {};
  const months = Object.keys(byMonth).filter((m) => byMonth[m][model]).sort();
  if (!months.length) return null;
  const earlier = months.filter((m) => m <= month);
  return byMonth[earlier.length ? earlier[earlier.length - 1] : months[0]][model];
}

/** Cost of one Codex call at its month's price, or null when the model has no rate. */
export function priceCodexCall(
  p: Pick<Prices, "codex" | "codexByMonth">,
  c: { ts: Date; model: string; input: number; cacheRead: number; cacheWrite: number; output: number },
): number | null {
  const r = codexRate(p, c.model, monthOf(c.ts));
  return r ? priceCall({ [c.model]: r }, c) : null;
}
