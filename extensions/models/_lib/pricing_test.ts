import { assert, assertEquals } from "jsr:@std/assert@1.0.19";
import { model as codex } from "../codex.ts";
import { fetchArchivedRates, parsePricingHtml, parsePricingMarkdown, ratesFromIslands } from "./openai_prices.ts";
import { codexRate, priceCodexCall } from "./prices.ts";
import { repriceSnapshot } from "./reprice.ts";
import { buildSnapshots, type WeeklySnapshot } from "./scan.ts";
import { call } from "./test_util.ts";

const r = (input: number) => ({ input, cacheRead: input / 10, cacheWrite: input, output: input * 5 });

Deno.test("parsePricingMarkdown reads the first Standard section's short-context columns", () => {
  const md = [
    "### Standard pricing data",
    "",
    "| Model | Short context input | Short context output | Short context cached input | Short context 30m write | Long context input |",
    "| --- | --- | --- | --- | --- | --- |",
    "| gpt-6.2-astra | $8.00 | $40.00 | $0.40 | $10.00 | $16.00 |",
    "| gpt-5.5 (<272K context length) | $5.00 | $30.00 | $0.50 | - | $10.00 |",
    "",
    "| Model | Input | Output | Cached input |",
    "| --- | --- | --- | --- |",
    "| gpt-5-pro | $15.00 | $120.00 | - |",
    "",
    "### Batch pricing data",
    "| Model | Input | Output | Cached input |",
    "| --- | --- | --- | --- |",
    "| gpt-5-pro | $7.50 | $60.00 | - |",
  ].join("\n");
  assertEquals(parsePricingMarkdown(md), {
    "gpt-6.2-astra": { input: 8, cacheRead: 0.4, cacheWrite: 10, output: 40 },
    "gpt-5.5": { input: 5, cacheRead: 0.5, cacheWrite: 5, output: 30 },
    "gpt-5-pro": { input: 15, cacheRead: 15, cacheWrite: 15, output: 120 },
  });
});

Deno.test("parsePricingHtml takes the table labelled Standard, not Batch", () => {
  const table = (rows: string) =>
    `<table><thead><tr><th>Model</th><th>Input</th><th>Cached input</th><th>Output</th></tr></thead><tbody>${rows}</tbody></table>`;
  const html = `<div>Batch Flex Standard Priority Batch</div>${table("<tr><td>gpt-5.2</td><td>$0.875</td><td>$0.0875</td><td>$7.00</td></tr>")}` +
    `<p>Flex</p>${table("<tr><td>gpt-5.2</td><td>$0.875</td><td>$0.0875</td><td>$7.00</td></tr>")}` +
    `<p>Standard</p>${table("<tr><td>gpt-5.2</td><td>$1.75</td><td>$0.175</td><td>$14.00</td></tr>")}`;
  assertEquals(parsePricingHtml(html), { "gpt-5.2": { input: 1.75, cacheRead: 0.175, cacheWrite: 1.75, output: 14 } });
});

Deno.test("fetchArchivedRates uses each format's capture nearest the 1st and merges them", async () => {
  const urls: string[] = [];
  const fake = (url: string | URL | Request) => {
    const u = String(url);
    urls.push(u);
    if (u.includes("/cdx/search/cdx") && u.includes("pricing.md")) return Promise.resolve(new Response("[]"));
    if (u.includes("/cdx/search/cdx") && u.includes("developers.openai.com")) {
      return Promise.resolve(new Response(JSON.stringify([["timestamp"], ["20260210041738"], ["20260304030314"]])));
    }
    if (u.includes("/cdx/search/cdx")) return Promise.resolve(new Response(JSON.stringify([["timestamp"], ["20260227000000"]])));
    const model = u.includes("platform.openai.com") ? "gpt-5.1-codex-mini" : "gpt-5.4";
    return Promise.resolve(new Response(
      `<p>Standard</p><table><tr><th>Model</th><th>Input</th><th>Cached input</th><th>Output</th></tr><tr><td>${model}</td><td>$2.50</td><td>$0.25</td><td>$15.00</td></tr></table>`,
    ));
  };
  const got = await fetchArchivedRates("2026-03", fake as typeof fetch);
  assertEquals(got?.capture, "20260304030314 developers.openai.com/api/docs/pricing; 20260227000000 platform.openai.com/docs/pricing");
  assertEquals(Object.keys(got!.rates).sort(), ["gpt-5.1-codex-mini", "gpt-5.4"]);
  assert(urls.some((u) => u.startsWith("https://web.archive.org/web/20260304030314id_/")));
  assert(urls.some((u) => u.includes("from=20260115") && u.includes("to=20260415")));
});

Deno.test("codexRate: hand-entered rate first, then the call's month, then the nearest month that lists the model", () => {
  const p = {
    codex: { "codex-auto-review": r(0.2) },
    codexByMonth: { "2026-01": { "gpt-5.2-codex": r(1.75) }, "2026-07": { "gpt-5.2-codex": r(1.5), "gpt-6-luna": r(0.1) } },
  };
  assertEquals(codexRate(p, "codex-auto-review", "2026-03")?.input, 0.2);
  assertEquals(codexRate(p, "gpt-5.2-codex", "2026-03")?.input, 1.75); // the price in effect then
  assertEquals(codexRate(p, "gpt-5.2-codex", "2026-08")?.input, 1.5);
  assertEquals(codexRate(p, "gpt-6-luna", "2026-02")?.input, 0.1); // listed later only: the earliest listing
  assertEquals(codexRate(p, "unknown", "2026-02"), null);
  const c = { ts: new Date("2026-03-10T00:00:00Z"), model: "gpt-5.2-codex", input: 1e6, cacheRead: 0, cacheWrite: 0, output: 0 };
  assertEquals(priceCodexCall(p, c), 1.75);
});

/** A codex week from calls, with costs stripped (as stored before Codex had prices). */
function unpricedWeek(calls: ReturnType<typeof call>[]): WeeklySnapshot {
  const [snap] = buildSnapshots({ tool: "codex", weeks: ["2026-W11"], calls: calls.map((c) => ({ ...c, costUSD: null })), oldest: new Date(2026, 0, 1), now: new Date(2026, 5, 1), skipped: 0 });
  return snap;
}

Deno.test("repriceSnapshot splits each model's prompt tokens in the day's proportions and marks the estimate", () => {
  const day = "2026-03-10T10:00:00";
  const snap = unpricedWeek([
    call(day, { model: "a", input: 100, cacheRead: 900, cacheWrite: 0, output: 10 }),
    call(day, { model: "b", input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }),
  ]);
  assertEquals(snap.summary!.costUSD, null);
  const est = repriceSnapshot(snap, (m) => (m === "a" ? { input: 1e6, cacheRead: 1e5, cacheWrite: 1e6, output: 1e6 } : null));
  // Model a: 1000 prompt tokens, 10% uncached (100 × $1) and 90% cached (900 × $0.1), plus 10 output × $1.
  assertEquals(est.summary!.costUSD, 100 + 90 + 10);
  assertEquals(est.summary!.models.a.costUSD, 200);
  assertEquals(est.summary!.models.b.costUSD, null);
  assertEquals(est.summary!.perDay.find((d) => d.calls)!.costUSD, 200);
  assertEquals(est.summary!.perHour[0].costUSD, 200);
  assertEquals(est.repriced?.approximate, true);
});

Deno.test("codex reprice estimates unpriced weeks without logs and leaves priced weeks alone", async () => {
  const unpriced = unpricedWeek([call("2026-03-10T10:00:00", { model: "gpt-5.2-codex", input: 1e6, cacheRead: 0, output: 0 })]);
  const priced = { ...unpricedWeek([call("2026-03-17T10:00:00")]), week: "2026-W12" };
  priced.summary = { ...priced.summary!, costUSD: 3 };
  const written: { name: string; data: WeeklySnapshot }[] = [];
  const ctx = {
    globalArgs: { sessionsDirs: ["/nonexistent/*/codex"], pricesFile: "prices.yaml" },
    definition: { name: "codex" },
    repoDir: "/nonexistent",
    logger: { info() {} },
    queryData: () => Promise.resolve([unpriced, priced]),
    writeResource: (_spec: string, name: string, data: unknown) => {
      written.push({ name, data: data as WeeklySnapshot });
      return Promise.resolve({ name });
    },
  };
  await codex.methods.reprice.execute({ prices: { claude: {}, codex: {}, codexByMonth: { "2026-03": { "gpt-5.2-codex": r(1.75) } } } }, ctx);
  assertEquals(written.map((w) => [w.name, w.data.summary!.costUSD, w.data.repriced?.approximate]), [["weekly-2026-W11", 1.75, true]]);
});

Deno.test("ratesFromIslands reads grouped tables from the Standard pane's serialized props", () => {
  const props = (headings: string[], groups: [string, (string | number)[][]][]) =>
    JSON.stringify({
      headings: [1, headings.map((h) => [0, h])],
      groups: [1, groups.map(([name, rows]) => [0, { model: [0, name], rows: [1, rows.map((r) => [1, r.map((c) => [0, c])])] }])],
    }).replace(/"/g, "&quot;");
  const island = (tier: string, p: string) =>
    `<div data-content-switcher-pane="true" data-value="${tier}"><astro-island component-export="GroupedPricingTable" props="${p}"></astro-island></div>`;
  const html = island("batch", props(["Category", "Model", "Input", "Cached input", "Output"], [["Codex", [["gpt-5.2-codex", 0.875, 0.0875, 7]]]])) +
    island("standard", props(["Category", "Model", "Input", "Cached input", "Output"], [["Codex", [["gpt-5.2-codex", 1.75, 0.175, 14], ["gpt-5.1-codex-mini", 0.25, 0.025, 2]]]])) +
    island("standard", props(["Model", "Modality", "Input", "Output"], [["Images", [["gpt-image-2", "Image", 8, 30]]]]));
  assertEquals(ratesFromIslands(html), {
    "gpt-5.2-codex": { input: 1.75, cacheRead: 0.175, cacheWrite: 1.75, output: 14 },
    "gpt-5.1-codex-mini": { input: 0.25, cacheRead: 0.025, cacheWrite: 0.25, output: 2 },
  });
});
