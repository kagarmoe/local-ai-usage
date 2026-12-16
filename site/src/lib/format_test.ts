import { assertEquals } from "jsr:@std/assert@1.0.19";
import { formatPacific, isStale } from "./format.ts";

// 03:00 UTC on 16 Dec is 19:00 on 15 Dec in Pacific time, so a helper that ignores timeZone shows the wrong date.
const AT = "2026-12-16T03:00:00Z";
const DAY = 864e5;

Deno.test("formatPacific shows the instant in the given time zone, Pacific by default", () => {
  assertEquals(formatPacific(AT), "Dec 15, 2026, 7:00 PM");
  assertEquals(formatPacific(AT, "UTC"), "Dec 16, 2026, 3:00 AM");
});

Deno.test("isStale holds only when generatedAt is more than the given days before now", () => {
  const now = Date.parse(AT);
  assertEquals([isStale(new Date(now - 6 * DAY).toISOString(), now, 7), isStale(new Date(now - 8 * DAY).toISOString(), now, 7)], [false, true]);
});
