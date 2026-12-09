import { z } from "npm:zod@4.3.6";
import { type AppMessage, appWeeks, chatgptMessages, CHARS_PER_TOKEN, claudeDesignMessages, claudeMessages, museMessages } from "./_lib/apps.ts";
import { type Ctx, expandDirs } from "./_lib/scan.ts";

const ARCHIVE = "~/ai-transcripts-archive/machines/*/imports";

const Apps = z.looseObject({ scannedAt: z.string(), charsPerToken: z.number(), weeks: z.array(z.looseObject({ week: z.string(), start: z.string() })) });

/** JSON files under `dir` whose names match `re`, recursively. */
function jsonFiles(dir: string, re: RegExp): string[] {
  const out: string[] = [];
  let entries: Deno.DirEntry[] = [];
  try {
    entries = [...Deno.readDirSync(dir)];
  } catch {
    return out;
  }
  for (const e of entries) {
    const p = `${dir}/${e.name}`;
    if (e.isDirectory) out.push(...jsonFiles(p, re));
    else if (e.isFile && re.test(e.name)) out.push(p);
  }
  return out;
}

const readJson = (p: string) => JSON.parse(Deno.readTextFileSync(p));

/** Every message in the app exports the patterns point at. */
export function readAppMessages(g: { chatgptDirs: string[]; claudeDirs: string[]; claudeDesignDirs: string[]; museDirs: string[] }): {
  messages: AppMessage[];
  files: number;
} {
  const messages: AppMessage[] = [];
  let files = 0;
  const each = (patterns: string[], re: RegExp, parse: (json: unknown) => AppMessage[]) => {
    for (const dir of patterns.flatMap(expandDirs)) {
      for (const f of jsonFiles(dir, re)) {
        files++;
        messages.push(...parse(readJson(f)));
      }
    }
  };
  each(g.chatgptDirs, /^conversations(-\d+)?\.json$/, (j) => Array.isArray(j) ? chatgptMessages(j) : []);
  each(g.claudeDirs, /^conversations\.json$/, (j) => Array.isArray(j) ? claudeMessages(j) : []);
  each(g.claudeDesignDirs, /\.json$/, (j) => claudeDesignMessages(j));
  each(g.museDirs, /^turns\.json$/, (j) => Array.isArray(j) ? museMessages(j) : []);
  return { messages, files };
}

export const model = {
  type: "@kagarmoe/local-ai-usage/app-chats",
  version: "2026.12.09.1",
  globalArguments: z.object({
    chatgptDirs: z.array(z.string()).default([`${ARCHIVE}/raw/chatgpt`]).describe("ChatGPT export dirs (patterns)"),
    claudeDirs: z.array(z.string()).default([`${ARCHIVE}/raw/claude_web`]).describe("Claude.ai export dirs (patterns)"),
    claudeDesignDirs: z.array(z.string()).default([`${ARCHIVE}/raw/claude_design`]).describe("Claude Design export dirs (patterns)"),
    museDirs: z.array(z.string()).default([`${ARCHIVE}/markdown/muse`]).describe("Dirs holding the merged Muse turns.json (patterns)"),
  }),
  upgrades: [
    {
      toVersion: "2026.12.09.1",
      description: "Initial baseline schema for app-chats globalArguments",
      upgradeAttributes: (old: Record<string, unknown>) => old,
    },
  ],
  resources: {
    apps: {
      description: "Weekly app chat activity (messages, conversations, estimated tokens) from the archived data exports",
      schema: Apps,
      lifetime: "infinite",
      garbageCollection: 5,
    },
  },
  methods: {
    scan: {
      description: "Count app chat messages per week from every archived export (estimated tokens: characters / 4)",
      arguments: z.object({}),
      execute: async (_args: Record<string, never>, ctx: Ctx) => {
        const { messages, files } = readAppMessages(ctx.globalArgs);
        const weeks = appWeeks(messages);
        ctx.logger.info("Read {messages} messages from {files} export files: {weeks} weeks", { messages: messages.length, files, weeks: weeks.length });
        const data = { scannedAt: new Date().toISOString(), charsPerToken: CHARS_PER_TOKEN, weeks };
        return { dataHandles: [await ctx.writeResource("apps", "apps", data)] };
      },
    },
  },
};
