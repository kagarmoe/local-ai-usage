import { z } from "npm:zod@4.3.6";
import { fetchArchivedRates, fetchCurrentRates } from "./_lib/openai_prices.ts";
import { addRates, loadPrices, monthOf, type Prices, PricesSchema, type Rate, savePrices } from "./_lib/prices.ts";
import type { Ctx } from "./_lib/scan.ts";

/**
 * prices.yaml on the orchestrator's checkout, as data. `load` hands it to scans that run on a worker; `merge` writes
 * back the rates those scans fitted (their `calibration` resource), so prices.yaml stays the reviewed source of truth.
 */
export const model = {
  type: "@kagarmoe/local-ai-usage/prices",
  version: "2026.12.09.1",
  globalArguments: z.object({
    pricesFile: z.string().default("prices.yaml"),
    calibrationSources: z.array(z.string()).default(["claude-code"]),
  }),
  upgrades: [
    {
      toVersion: "2026.10.16.1",
      description: "Initial baseline schema for prices globalArguments",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
    {
      toVersion: "2026.12.09.1",
      description: "prices gains codexByMonth and codexSources (OpenAI list prices by month); globalArguments unchanged",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
  ],
  resources: {
    prices: {
      description: "prices.yaml as last loaded or merged",
      schema: PricesSchema,
      lifetime: "infinite",
      garbageCollection: 10,
    },
  },
  methods: {
    load: {
      description: "Read prices.yaml into data",
      arguments: z.object({}),
      execute: async (_args: Record<string, never>, ctx: Ctx) => {
        const prices = loadPrices(`${ctx.repoDir}/${ctx.globalArgs.pricesFile}`);
        return { dataHandles: [await ctx.writeResource("prices", "prices", prices)] };
      },
    },
    fetchOpenAI: {
      description:
        "Record OpenAI's current list prices (Standard, short context) as this month's Codex table in prices.yaml; with backfill, also each listed month from its Wayback capture nearest the 1st",
      arguments: z.object({
        backfill: z.array(z.string().regex(/^\d{4}-\d{2}$/)).default([]).describe(
          "Months (YYYY-MM) to fill from the Wayback Machine; months already in prices.yaml are kept",
        ),
      }),
      execute: async (args: { backfill: string[] }, ctx: Ctx) => {
        const path = `${ctx.repoDir}/${ctx.globalArgs.pricesFile}`;
        const loaded = loadPrices(path);
        const prices = { ...loaded, codexByMonth: loaded.codexByMonth ?? {}, codexSources: loaded.codexSources ?? {} };
        const month = monthOf(new Date());
        // The current month follows the live page, so a price change this month replaces it; weeks already
        // priced keep the cost they were scanned with.
        prices.codexByMonth[month] = await fetchCurrentRates();
        prices.codexSources[month] = `live ${new Date().toISOString().slice(0, 10)} developers.openai.com/api/docs/pricing.md`;
        const filled: string[] = [], missing: string[] = [];
        for (const m of args.backfill) {
          if (prices.codexByMonth[m]) continue;
          const archived = await fetchArchivedRates(m);
          if (!archived) {
            missing.push(m);
            continue;
          }
          prices.codexByMonth[m] = archived.rates;
          prices.codexSources[m] = `wayback ${archived.capture}`;
          filled.push(m);
        }
        savePrices(path, prices);
        ctx.logger.info("OpenAI prices: {month} live ({n} models); backfilled {filled}; no capture for {missing}", {
          month,
          n: Object.keys(prices.codexByMonth[month]).length,
          filled: filled.join(", ") || "none",
          missing: missing.join(", ") || "none",
        });
        return { dataHandles: [await ctx.writeResource("prices", "prices", prices satisfies Prices)] };
      },
    },
    merge: {
      description: "Add fitted rates from the calibration sources to prices.yaml for models it lacks, then reload",
      arguments: z.object({}),
      execute: async (_args: Record<string, never>, ctx: Ctx) => {
        const path = `${ctx.repoDir}/${ctx.globalArgs.pricesFile}`;
        const fitted: Record<string, Rate> = {};
        for (const name of ctx.globalArgs.calibrationSources as string[]) {
          const rows = await ctx.queryData(`modelName == "${name}" && specName == "calibration"`, "content");
          for (const r of rows) Object.assign(fitted, ((typeof r === "string" ? JSON.parse(r) : r) as { claude: Record<string, Rate> }).claude);
        }
        const { prices, models } = addRates(loadPrices(path), fitted);
        if (models.length) {
          savePrices(path, prices);
          ctx.logger.info("Added Claude model rates to {file}: {models}", { file: path, models: models.join(", ") });
        }
        return { dataHandles: [await ctx.writeResource("prices", "prices", prices satisfies Prices)] };
      },
    },
  },
};
