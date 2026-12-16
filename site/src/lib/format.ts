// Pure time formatting. No imports, so Deno tests it directly.

/** An ISO instant as "Dec 15, 2026, 7:00 PM" in the given time zone (Pacific by default), whatever the process time zone. */
export const formatPacific = (iso: string, timeZone = "America/Los_Angeles") =>
  new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone }).format(new Date(iso)).replace(/ /g, " ");

/** True when generatedAt is more than `days` days before now (ms since the epoch). */
export const isStale = (generatedAt: string, now: number, days: number) => now - Date.parse(generatedAt) > days * 864e5;
