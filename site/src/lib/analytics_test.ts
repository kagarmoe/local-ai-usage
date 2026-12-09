import { assertStringIncludes } from "jsr:@std/assert@1.0.19";

// Google Analytics through Tag Manager: the same container (GTM-WMQCM997) as kimberlygarmoe.com.
const html = Deno.readTextFileSync(new URL("../../index.html", import.meta.url));

Deno.test("index.html loads Google Tag Manager with container id GTM-WMQCM997", () => {
  assertStringIncludes(html, '<script async src="https://www.googletagmanager.com/gtm.js?id=GTM-WMQCM997"></script>');
});

Deno.test("index.html initializes dataLayer and gtag", () => {
  assertStringIncludes(html, "window.dataLayer = window.dataLayer || [];");
  assertStringIncludes(html, "function gtag(){dataLayer.push(arguments);}");
  assertStringIncludes(html, "gtag('js', new Date());");
});
