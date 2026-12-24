import type { ProviderTokens } from "./provider_status.ts";

export type MuseModelTotal = {
  model: string;
  calls: number;
  tokens: ProviderTokens;
};

export type MuseAttributionResult = {
  status: "live" | "unavailable";
  sessions: number;
  assigned: number;
  unreportedZero: number;
  unmatchedOrAmbiguous: number;
  byModel: MuseModelTotal[];
  tokens: ProviderTokens;
  reason?: string;
};

type Quantity = {
  input_tokens?: number;
  output_tokens?: number;
  reasoning_tokens?: number;
  cached_tokens?: number;
  reported?: boolean;
};

type AttrRecord = {
  runId: string;
  ownerId: string;
  ownerRunId: string;
  ownerSessionId: string;
  input: number;
  output: number;
  reasoning: number;
  cached: number;
};

type ModelCompleted = {
  runId: string;
  sessionId: string;
  model: string;
  input: number;
  output: number;
  reasoning: number;
  cached: number;
};

type ChildLink = {
  childSessionId: string;
  parentRunId: string;
  parentSessionId: string;
};

function usageKey(runId: string, input: number, output: number, reasoning: number, cached: number): string {
  return `${runId}|${input}|${output}|${reasoning}|${cached}`;
}

export function aggregateMuseLines(linesList: string[][]): MuseAttributionResult {
  const attrs: AttrRecord[] = [];
  const completedByKey = new Map<string, Set<string>>();
  const modelsBySession = new Map<string, Set<string>>();
  const childLinks = new Map<string, ChildLink[]>();
  let sessions = 0;
  let unreportedZero = 0;

  for (const lines of linesList) {
    let sawEvent = false;
    for (const line of lines) {
      if (!line.trim()) continue;
      let row: Record<string, unknown>;
      try {
        row = JSON.parse(line) as Record<string, unknown>;
      } catch {
        continue;
      }
      const stream = row.stream as { id?: string } | undefined;
      const payload = row.payload as Record<string, unknown> | undefined;
      const event = payload?.event as Record<string, unknown> | undefined;
      const kind = event?.kind;
      if (typeof kind !== "string") continue;
      sawEvent = true;

      if (kind === "model_completed") {
        const runId = typeof payload?.run_id === "string" ? payload.run_id : "";
        const sessionId = typeof stream?.id === "string" ? stream.id : "";
        const model = typeof event?.model === "string" ? event.model : "";
        const u = (event?.usage ?? {}) as Quantity;
        if (!runId || !model) continue;
        const key = usageKey(
          runId,
          u.input_tokens ?? 0,
          u.output_tokens ?? 0,
          u.reasoning_tokens ?? 0,
          u.cached_tokens ?? 0,
        );
        const set = completedByKey.get(key) ?? new Set<string>();
        set.add(model);
        completedByKey.set(key, set);
        if (sessionId) {
          const sSet = modelsBySession.get(sessionId) ?? new Set<string>();
          sSet.add(model);
          modelsBySession.set(sessionId, sSet);
        }
      } else if (kind === "memory_reminder_child_session_linked") {
        const childSessionId = typeof event?.child_session_id === "string" ? event.child_session_id : "";
        const parentRunId = typeof event?.parent_run_id === "string" ? event.parent_run_id : "";
        const parentSessionId = typeof event?.parent_session_id === "string" ? event.parent_session_id : "";
        if (!childSessionId || !parentRunId || !parentSessionId) continue;
        const list = childLinks.get(childSessionId) ?? [];
        list.push({ childSessionId, parentRunId, parentSessionId });
        childLinks.set(childSessionId, list);
      } else if (kind === "goal_usage_attribution") {
        const rec = (event?.record ?? {}) as Record<string, unknown>;
        const q = (rec.quantity ?? {}) as Quantity;
        if (!q.reported) {
          unreportedZero++;
          continue;
        }
        const owner = (rec.owner ?? {}) as Record<string, unknown>;
        attrs.push({
          runId: typeof payload?.run_id === "string" ? payload.run_id : "",
          ownerId: typeof owner.owner_id === "string" ? owner.owner_id : "",
          ownerRunId: typeof owner.run_id === "string" ? owner.run_id : "",
          ownerSessionId: typeof owner.session_id === "string" ? owner.session_id : "",
          input: q.input_tokens ?? 0,
          output: q.output_tokens ?? 0,
          reasoning: q.reasoning_tokens ?? 0,
          cached: q.cached_tokens ?? 0,
        });
      }
    }
    if (sawEvent) sessions++;
  }

  let assigned = 0;
  let unmatchedOrAmbiguous = 0;
  const byModelMap = new Map<string, { calls: number; input: number; cacheRead: number; output: number; reasoning: number }>();

  for (const a of attrs) {
    let model: string | null = null;
    const direct = completedByKey.get(usageKey(a.runId, a.input, a.output, a.reasoning, a.cached));
    if (direct && direct.size === 1) {
      model = [...direct][0]!;
    } else if (!direct || direct.size === 0) {
      const links = (childLinks.get(a.ownerId) ?? []).filter(
        (l) => a.ownerRunId === a.ownerSessionId && a.ownerSessionId === l.parentRunId,
      );
      if (links.length === 1) {
        const parentModels = modelsBySession.get(links[0]!.parentSessionId);
        if (parentModels && parentModels.size === 1) {
          model = [...parentModels][0]!;
        }
      }
    }

    if (!model) {
      unmatchedOrAmbiguous++;
      continue;
    }
    assigned++;
    const cur = byModelMap.get(model) ?? { calls: 0, input: 0, cacheRead: 0, output: 0, reasoning: 0 };
    cur.calls++;
    cur.input += Math.max(0, a.input - a.cached);
    cur.cacheRead += a.cached;
    cur.output += a.output;
    cur.reasoning += a.reasoning;
    byModelMap.set(model, cur);
  }

  const byModel: MuseModelTotal[] = [...byModelMap.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([model, t]) => ({
      model,
      calls: t.calls,
      tokens: { input: t.input, cacheRead: t.cacheRead, cacheWrite: 0, output: t.output, reasoning: t.reasoning },
    }));

  const totals = byModel.reduce<ProviderTokens>(
    (acc, m) => ({
      input: acc.input + m.tokens.input,
      cacheRead: acc.cacheRead + m.tokens.cacheRead,
      cacheWrite: 0,
      output: acc.output + m.tokens.output,
      reasoning: (acc.reasoning ?? 0) + (m.tokens.reasoning ?? 0),
    }),
    { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0 },
  );

  if (assigned === 0 || unmatchedOrAmbiguous > 0) {
    return {
      status: "unavailable",
      sessions,
      assigned,
      unreportedZero,
      unmatchedOrAmbiguous,
      byModel: [],
      tokens: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0 },
      reason: unmatchedOrAmbiguous > 0
        ? `Fail-closed: ${unmatchedOrAmbiguous} reported Muse attribution(s) unmatched or ambiguous`
        : "No reported Muse usage attribution records found",
    };
  }

  return {
    status: "live",
    sessions,
    assigned,
    unreportedZero,
    unmatchedOrAmbiguous: 0,
    byModel,
    tokens: totals,
  };
}
