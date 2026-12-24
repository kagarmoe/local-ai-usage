import { assertEquals } from "jsr:@std/assert@1.0.19";
import { countSwampVsShell } from "./tool_share.ts";

Deno.test("countSwampVsShell computes swamp-method vs raw-shell share with defined denominator", () => {
  const lines = [
    JSON.stringify({
      type: "assistant",
      message: {
        content: [
          { type: "tool_use", name: "Bash", input: { command: "swamp behavior run tracker comment" } },
          { type: "tool_use", name: "Bash", input: { command: "cd ~/repos/oikos && swamp data list" } },
          { type: "tool_use", name: "Bash", input: { command: "git status --short" } },
          { type: "tool_use", name: "Read", input: { file_path: "/tmp/x" } },
        ],
      },
    }),
  ];
  const res = countSwampVsShell([lines]);
  assertEquals(res.status, "live");
  assertEquals(res.swampMethodCalls, 2);
  assertEquals(res.rawShellCalls, 1);
  assertEquals(res.denominator, 3);
  assertEquals(res.swampSharePct, 66.7);

  const empty = countSwampVsShell([]);
  assertEquals(empty.status, "unavailable");
  assertEquals(empty.denominator, 0);
  assertEquals(empty.swampSharePct, null);
});
