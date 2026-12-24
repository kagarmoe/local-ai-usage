import { assertEquals } from "jsr:@std/assert@1.0.19";

Deno.test("site/vercel.json sets baseline defensive headers on all routes", () => {
  const cfg = JSON.parse(Deno.readTextFileSync(new URL("../../vercel.json", import.meta.url)));
  const catchAll = (cfg.headers as { source: string; headers: { key: string; value: string }[] }[])
    .find((h) => h.source === "/(.*)");
  const map = Object.fromEntries((catchAll?.headers ?? []).map((h) => [h.key, h.value]));
  assertEquals(map["X-Content-Type-Options"], "nosniff");
  assertEquals(map["Referrer-Policy"], "strict-origin-when-cross-origin");
  assertEquals(map["X-Frame-Options"], "DENY");
  assertEquals(map["Permissions-Policy"], "camera=(), microphone=(), geolocation=()");
});
