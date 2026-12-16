import { assertEquals } from "jsr:@std/assert@1.0.19";
import { checkFreshness, failureRecord } from "./archive_health.ts";

const DAY = 864e5;
const now = new Date("2026-12-16T12:00:00Z");

function tree(ages: Record<string, number | null>): string {
  const root = Deno.makeTempDirSync();
  for (const [machine, age] of Object.entries(ages)) {
    Deno.mkdirSync(`${root}/${machine}/claude/deep`, { recursive: true });
    if (age === null) continue;
    const old = `${root}/${machine}/claude/old.jsonl`, deep = `${root}/${machine}/claude/deep/new.jsonl`;
    Deno.writeTextFileSync(old, "{}");
    Deno.writeTextFileSync(deep, "{}");
    Deno.utimeSync(old, new Date(now.getTime() - 30 * DAY), new Date(now.getTime() - 30 * DAY));
    Deno.utimeSync(deep, new Date(now.getTime() - age * DAY), new Date(now.getTime() - age * DAY));
  }
  return root;
}

Deno.test("freshness takes each machine's newest file across subfolders and alarms past the limit", () => {
  const f = checkFreshness(tree({ boudicca: 6, hestia: 8, hippolyta: 7 }), 7, now);
  assertEquals(f.machines.map((m) => [m.machine, m.alarm]), [["boudicca", false], ["hestia", true], ["hippolyta", false]]);
  assertEquals(f.machines[0].newest, new Date(now.getTime() - 6 * DAY).toISOString());
  assertEquals(f.alarm, true);
});

Deno.test("a machine with no files and a missing root are alarms, not exceptions", () => {
  const empty = checkFreshness(tree({ hestia: null }), 7, now);
  assertEquals([empty.alarm, empty.machines[0].newest, empty.machines[0].reason], [true, null, "no files"]);
  const missing = checkFreshness("/nonexistent/archive/root", 7, now);
  assertEquals([missing.alarm, missing.machines.length, missing.error?.startsWith("cannot read")], [true, 0, true]);
});

Deno.test("a failure record names the workflow, run and the command that shows the failing step", () => {
  const r = failureRecord({ kind: "workflow-failed", workflow: "local-ai-usage-weekly", runId: "r-1", now });
  assertEquals(r, {
    kind: "workflow-failed",
    workflow: "local-ai-usage-weekly",
    runId: "r-1",
    at: "2026-12-16T12:00:00.000Z",
    details: "swamp report get @swamp/workflow-summary --workflow local-ai-usage-weekly --json",
  });
});
