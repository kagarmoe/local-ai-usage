// OpenAI API list prices for the Codex models: Standard tier, short context (≤272K input tokens), USD per
// million tokens. Two page formats: the docs page's Markdown (developers.openai.com/api/docs/pricing.md, the
// live source and archived since 2026-07-29) and its server-rendered HTML (archived snapshots before that,
// on developers.openai.com and earlier platform.openai.com). Each tier is its own table; only Standard is read.
import type { Rate } from "./prices.ts";

export const PRICING_MD = "https://developers.openai.com/api/docs/pricing.md";
const PRICING_HTML = ["developers.openai.com/api/docs/pricing", "platform.openai.com/docs/pricing"];

const money = (s: string): number | null => {
  const m = /\$\s*([0-9]+(?:\.[0-9]+)?)/.exec(s);
  return m ? Number(m[1]) : null;
};

/** "gpt-5.5 (<272K context length)" → "gpt-5.5". */
const modelName = (s: string) => s.replace(/\s*\(.*\)\s*$/, "").trim();

/** One table: header cells and rows of cells. Picks columns for the short-context Standard rates. */
function ratesFromTable(header: string[], rows: string[][]): Record<string, Rate> {
  const h = header.map((x) => x.toLowerCase().trim());
  const col = (...names: string[]) => h.findIndex((x) => names.includes(x));
  const iModel = col("model");
  const iInput = col("input", "short context input");
  const iCached = col("cached input", "short context cached input");
  const iOutput = col("output", "short context output");
  const iWrite = col("short context 30m write", "30m write");
  if (iModel < 0 || iInput < 0 || iOutput < 0) return {};
  const out: Record<string, Rate> = {};
  for (const r of rows) {
    const model = modelName(r[iModel] ?? "");
    const input = money(r[iInput] ?? ""), output = money(r[iOutput] ?? "");
    if (!model || input === null || output === null) continue;
    const cached = iCached >= 0 ? money(r[iCached] ?? "") : null;
    const write = iWrite >= 0 ? money(r[iWrite] ?? "") : null;
    // No cached price: cached tokens bill as input. No write price: cache writes bill as input.
    out[model] = { input, cacheRead: cached ?? input, cacheWrite: write ?? input, output };
  }
  return out;
}

/** Standard-tier text-token rates from the Markdown page: the tables under "### Standard pricing data". */
export function parsePricingMarkdown(md: string): Record<string, Rate> {
  const out: Record<string, Rate> = {};
  const sections = md.split(/^### /m).filter((s) => /^Standard pricing data/.test(s));
  // The first Standard section is the flagship text models; later ones (images) have a Modality column and no rates here.
  for (const section of sections.slice(0, 1)) {
    const lines = section.split("\n");
    let header: string[] | null = null;
    let rows: string[][] = [];
    const flush = () => {
      if (header) Object.assign(out, ratesFromTable(header, rows));
      header = null;
      rows = [];
    };
    for (const line of lines) {
      if (!line.trim().startsWith("|")) {
        flush();
        continue;
      }
      const cells = line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
      if (cells.every((c) => /^-+$/.test(c))) continue;
      if (!header) header = cells;
      else rows.push(cells);
    }
    flush();
  }
  return out;
}

const stripTags = (s: string) =>
  s.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/\s+/g, " ").trim();

/**
 * Standard-tier rates from the docs page's server-rendered HTML. Each tier's table follows its label (the tab
 * switcher writes "Batch Flex Standard Priority Batch", then each later table is preceded by its tier name), or
 * a content-switcher pane per tier. Every Standard text-token table is merged; the first price per model wins.
 */
export function parsePricingHtml(html: string): Record<string, Rate> {
  const out: Record<string, Rate> = {};
  const tables = [...html.matchAll(/<table[\s\S]*?<\/table>/g)];
  for (const t of tables) {
    const raw = html.slice(Math.max(0, t.index! - 8000), t.index!);
    // Two layouts: the tier's name as text right before its table (to 2026-03), or the table inside a
    // content-switcher pane with data-value="standard" (2026-04 on).
    const pane = [...raw.matchAll(/data-content-switcher-pane="true" data-value="([a-z]+)"/g)].pop()?.[1];
    const tier = pane ?? (/\bStandard$/.test(stripTags(raw.slice(-600))) ? "standard" : null);
    if (tier !== "standard") continue;
    const rowHtml = [...t[0].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)].map((m) => m[1]);
    // With grouped columns (Short context / Long context) the header has two rows: use the one naming Model.
    const headerRow = rowHtml.find((r) => /<th[^>]*>\s*(<[^>]+>\s*)*Model\b/.test(r)) ?? "";
    const header = [...headerRow.matchAll(/<th[^>]*>([\s\S]*?)<\/th>/g)].map((m) => stripTags(m[1]));
    const rows = rowHtml
      .map((r) => [...r.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/g)].map((c) => stripTags(c[1])))
      .filter((r) => r.length);
    // Text-token tables only: image, audio and fine-tuning tables have Modality or Training columns.
    if (header.some((h) => /^(modality|training|use case)$/i.test(h))) continue;
    // Standard can span several tables (flagship, then other models): merge, first price per model wins.
    for (const [model, rate] of Object.entries(ratesFromTable(header, rows))) out[model] ??= rate;
  }
  // 2026-04 on, grouped tables (e.g. the Codex models) are only in their components' serialized props.
  for (const [model, rate] of Object.entries(ratesFromIslands(html))) out[model] ??= rate;
  return out;
}

/** Astro's prop serialization: [0, value] (objects with encoded values) and [1, [encoded...]] (arrays). */
function astroDecode(v: unknown): unknown {
  if (Array.isArray(v) && v.length === 2 && typeof v[0] === "number") {
    const [type, data] = v;
    if (type === 1 && Array.isArray(data)) return data.map(astroDecode);
    if (type === 0 && data && typeof data === "object" && !Array.isArray(data)) {
      return Object.fromEntries(Object.entries(data).map(([k, x]) => [k, astroDecode(x)]));
    }
    return data;
  }
  return v;
}

const decodeEntities = (s: string) =>
  s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

/**
 * Rates from pricing components rendered client-side: each Standard-pane island's props hold `headings` and
 * row arrays [model, input, cached input, output] (grouped tables also have a Category heading for the group).
 */
export function ratesFromIslands(html: string): Record<string, Rate> {
  const out: Record<string, Rate> = {};
  for (const m of html.matchAll(/<astro-island\b[^>]*\bprops="([^"]*)"/g)) {
    const before = html.slice(Math.max(0, m.index! - 8000), m.index!);
    if ([...before.matchAll(/data-content-switcher-pane="true" data-value="([a-z]+)"/g)].pop()?.[1] !== "standard") continue;
    let props: unknown;
    try {
      // The props object itself is plain; each of its values is encoded.
      const parsed = JSON.parse(decodeEntities(m[1])) as Record<string, unknown>;
      props = Object.fromEntries(Object.entries(parsed).map(([k, v]) => [k, astroDecode(v)]));
    } catch {
      continue;
    }
    const walk = (node: unknown, headings: string[] | null) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) {
        for (const x of node) walk(x, headings);
        return;
      }
      const o = node as Record<string, unknown>;
      const h = Array.isArray(o.headings) && o.headings.every((x) => typeof x === "string")
        ? (o.headings as string[]).filter((x) => !/^category$/i.test(x))
        : headings;
      if (h && Array.isArray(o.rows) && !h.some((x) => /^(modality|training|use case)$/i.test(x))) {
        const rows = (o.rows as unknown[]).filter((r): r is unknown[] => Array.isArray(r) && typeof r[0] === "string")
          .map((r) => r.map((c) => (typeof c === "number" ? `$${c}` : String(c))));
        for (const [model, rate] of Object.entries(ratesFromTable(h, rows))) out[model] ??= rate;
      }
      for (const v of Object.values(o)) walk(v, h);
    };
    walk(props, null);
  }
  return out;
}

/** GET with up to 3 attempts: the Wayback Machine often answers 5xx or drops a connection once. */
async function get(url: string, fetcher: typeof fetch, attempts = 3): Promise<string> {
  let last: unknown;
  for (let i = 1; i <= attempts; i++) {
    try {
      const r = await fetcher(url);
      if (r.ok) return await r.text();
      last = new Error(`GET ${url}: HTTP ${r.status}`);
      await r.body?.cancel();
      if (r.status < 500 && r.status !== 429) break; // a 404 will not change
    } catch (e) {
      last = e;
    }
    if (i < attempts) await new Promise((res) => setTimeout(res, 1000 * 2 ** i));
  }
  throw last instanceof Error ? last : new Error(String(last));
}

/** The live Standard rates. */
export async function fetchCurrentRates(fetcher: typeof fetch = fetch): Promise<Record<string, Rate>> {
  const rates = parsePricingMarkdown(await get(PRICING_MD, fetcher));
  if (!Object.keys(rates).length) throw new Error(`No Standard rates found in ${PRICING_MD}`);
  return rates;
}

/**
 * Standard rates as archived nearest the 1st of `month` (YYYY-MM) in the Wayback Machine: the Markdown page when
 * there is a capture, else the HTML docs pages. Returns the rates and the capture used.
 */
export async function fetchArchivedRates(
  month: string,
  fetcher: typeof fetch = fetch,
): Promise<{ rates: Record<string, Rate>; capture: string } | null> {
  const sources: { url: string; parse: (t: string) => Record<string, Rate> }[] = [
    { url: PRICING_MD.replace(/^https:\/\//, ""), parse: parsePricingMarkdown },
    ...PRICING_HTML.map((url) => ({ url, parse: parsePricingHtml })),
  ];
  // Every format captured near the 1st is read and merged (first source wins per model): one capture can be
  // thin (a Markdown page without its component tables), another fills it in.
  const rates: Record<string, Rate> = {};
  const used: string[] = [];
  for (const s of sources) {
    const ts = await closestCapture(s.url, month, fetcher);
    if (!ts) continue;
    let parsed: Record<string, Rate> = {};
    try {
      parsed = s.parse(await get(`https://web.archive.org/web/${ts}id_/https://${s.url}`, fetcher));
    } catch {
      continue; // an unreachable capture: the other formats may still cover the month
    }
    if (!Object.keys(parsed).length) continue;
    for (const [model, rate] of Object.entries(parsed)) rates[model] ??= rate;
    used.push(`${ts} ${s.url}`);
  }
  return used.length ? { rates, capture: used.join("; ") } : null;
}

const DAY_MS = 86_400_000;
const ymd = (d: Date) => d.toISOString().slice(0, 10).replaceAll("-", "");

/**
 * The 200-status capture of `url` closest to the 1st of `month`, within 45 days either side (a capture from
 * another season is not that month's price list). Uses the CDX search API; the availability API is flakier.
 */
async function closestCapture(url: string, month: string, fetcher: typeof fetch): Promise<string | null> {
  const want = Date.UTC(+month.slice(0, 4), +month.slice(5, 7) - 1, 1);
  const from = ymd(new Date(want - 45 * DAY_MS)), to = ymd(new Date(want + 45 * DAY_MS));
  let rows: string[][] = [];
  try {
    rows = JSON.parse(await get(`https://web.archive.org/cdx/search/cdx?url=${url}&output=json&fl=timestamp&filter=statuscode:200&from=${from}&to=${to}`, fetcher) || "[]");
  } catch {
    return null;
  }
  const at = (ts: string) => Date.UTC(+ts.slice(0, 4), +ts.slice(4, 6) - 1, +ts.slice(6, 8), +ts.slice(8, 10) || 0);
  const stamps = rows.slice(1).map((r) => r[0]).filter((ts) => /^\d{14}$/.test(ts));
  if (!stamps.length) return null;
  return stamps.reduce((best, ts) => (Math.abs(at(ts) - want) < Math.abs(at(best) - want) ? ts : best));
}
