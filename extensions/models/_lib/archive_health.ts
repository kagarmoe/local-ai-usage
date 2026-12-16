// Pure checks behind the archive-health model: how fresh each machine's transcript archive is, and the failure
// record a workflow run leaves when it fails. Nothing here reads a vault, so a vault outage cannot silence it.

export type MachineFreshness = { machine: string; newest: string | null; ageDays: number | null; alarm: boolean; reason?: string };
export type Freshness = { root: string; maxAgeDays: number; checkedAt: string; alarm: boolean; machines: MachineFreshness[]; error?: string };
export type FailureRecord = { kind: string; workflow: string; runId: string; at: string; details: string; stale?: string[] };

/** Newest file mtime under dir, recursively; null when it holds no files. Unreadable entries are skipped. */
function newestMtime(dir: string): number | null {
  let newest: number | null = null;
  const walk = (d: string) => {
    let entries: Deno.DirEntry[];
    try {
      entries = [...Deno.readDirSync(d)];
    } catch {
      return;
    }
    for (const e of entries) {
      const p = `${d}/${e.name}`;
      if (e.isDirectory) walk(p);
      else if (e.isFile) {
        try {
          const t = Deno.statSync(p).mtime?.getTime();
          if (t !== undefined && (newest === null || t > newest)) newest = t;
        } catch { /* vanished mid-walk */ }
      }
    }
  };
  walk(dir);
  return newest;
}

/**
 * Each machine folder under root, with its newest file. A machine is in alarm when that file is more than maxAgeDays
 * old or the folder has no files; an unreadable root is an alarm too. Never throws.
 */
export function checkFreshness(root: string, maxAgeDays: number, now: Date): Freshness {
  const base = { root, maxAgeDays, checkedAt: now.toISOString() };
  let machines: string[];
  try {
    machines = [...Deno.readDirSync(root)].filter((e) => e.isDirectory).map((e) => e.name).sort();
  } catch (e) {
    return { ...base, alarm: true, machines: [], error: `cannot read ${root}: ${e instanceof Error ? e.message : String(e)}` };
  }
  const rows = machines.map((machine): MachineFreshness => {
    const t = newestMtime(`${root}/${machine}`);
    if (t === null) return { machine, newest: null, ageDays: null, alarm: true, reason: "no files" };
    const ageDays = (now.getTime() - t) / 864e5;
    return { machine, newest: new Date(t).toISOString(), ageDays: Math.round(ageDays * 10) / 10, alarm: ageDays > maxAgeDays };
  });
  return { ...base, alarm: rows.some((m) => m.alarm), machines: rows };
}

/** What a failed run leaves behind: enough to find the failing step with the workflow summary report. */
export function failureRecord(o: { kind: string; workflow: string; runId: string; now: Date; stale?: string[] }): FailureRecord {
  return {
    kind: o.kind,
    workflow: o.workflow,
    runId: o.runId,
    at: o.now.toISOString(),
    details: `swamp report get @swamp/workflow-summary --workflow ${o.workflow} --json`,
    ...(o.stale ? { stale: o.stale } : {}),
  };
}
