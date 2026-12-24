export type ToolShareSummary = {
  status: "live" | "unavailable";
  swampMethodCalls: number;
  rawShellCalls: number;
  denominator: number;
  swampSharePct: number | null;
  definition: string;
  reason?: string;
};

const DEFINITION = "swampMethodCalls / (swampMethodCalls + rawShellCalls) across Claude Code Bash tool_use commands";

function isSwampCommand(cmd: string): boolean {
  return /(?:^|&&\s*|;\s*)(?:[A-Z_]+=\S+\s+)*(?:\/[^\s]*\/)?swamp(?:\s|$)/.test(cmd.trim());
}

export function countSwampVsShell(linesList: string[][]): ToolShareSummary {
  let swampMethodCalls = 0;
  let rawShellCalls = 0;

  for (const lines of linesList) {
    for (const line of lines) {
      if (!line.trim()) continue;
      let row: Record<string, unknown>;
      try {
        row = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (row.type !== "assistant") continue;
      const msg = row.message as { content?: unknown } | undefined;
      if (!Array.isArray(msg?.content)) continue;
      for (const block of msg.content) {
        if (!block || typeof block !== "object") continue;
        const b = block as { type?: string; name?: string; input?: { command?: unknown } };
        if (b.type !== "tool_use" || b.name !== "Bash") continue;
        const cmd = typeof b.input?.command === "string" ? b.input.command : "";
        if (!cmd.trim()) continue;
        if (isSwampCommand(cmd)) swampMethodCalls++;
        else rawShellCalls++;
      }
    }
  }

  const denominator = swampMethodCalls + rawShellCalls;
  if (denominator === 0) {
    return {
      status: "unavailable",
      swampMethodCalls: 0,
      rawShellCalls: 0,
      denominator: 0,
      swampSharePct: null,
      definition: DEFINITION,
      reason: "No Claude Code Bash tool_use invocations found locally",
    };
  }

  return {
    status: "live",
    swampMethodCalls,
    rawShellCalls,
    denominator,
    swampSharePct: Math.round((swampMethodCalls / denominator) * 1000) / 10,
    definition: DEFINITION,
  };
}

export function collectToolShare(home = Deno.env.get("HOME") ?? ""): ToolShareSummary {
  if (!home) return countSwampVsShell([]);
  const linesList: string[][] = [];
  const projectsDir = `${home}/.claude/projects`;
  try {
    for (const proj of Deno.readDirSync(projectsDir)) {
      if (!proj.isDirectory) continue;
      const dir = `${projectsDir}/${proj.name}`;
      try {
        for (const f of Deno.readDirSync(dir)) {
          if (!f.isFile || !f.name.endsWith(".jsonl")) continue;
          try {
            linesList.push(Deno.readTextFileSync(`${dir}/${f.name}`).split("\n"));
          } catch {
            continue;
          }
        }
      } catch {
        continue;
      }
    }
  } catch {
    return countSwampVsShell([]);
  }
  return countSwampVsShell(linesList);
}
