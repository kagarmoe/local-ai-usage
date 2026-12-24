import { allInput, fmt, type ProviderStatusEntry, type ToolShareSummary } from "@/lib/shape";

const BADGE: Record<ProviderStatusEntry["status"], string> = {
  live: "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  unavailable: "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300",
  disabled: "border-muted-foreground/30 bg-muted text-muted-foreground",
};

export function ProviderStatus({
  entries,
  toolShare,
  reconciliation,
}: {
  entries?: ProviderStatusEntry[];
  toolShare?: ToolShareSummary;
  reconciliation?: { timezone: string; dayBoundary: string };
}) {
  if (!entries || entries.length === 0) {
    return (
      <section aria-labelledby="provider-status" className="space-y-2">
        <h2 id="provider-status" className="text-xl font-semibold">Provider status & quota windows</h2>
        <p className="text-sm text-muted-foreground">Provider status is unavailable in this snapshot (regenerate summary to populate).</p>
      </section>
    );
  }
  return (
    <section aria-labelledby="provider-status" className="space-y-4">
      <div className="space-y-1">
        <h2 id="provider-status" className="text-xl font-semibold">Provider status & quota windows</h2>
        <p className="text-sm text-muted-foreground">
          Live local readings alongside explicit unavailable and disabled states across configured providers.
        </p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {entries.map((entry) => (
          <article key={entry.id} className="space-y-2 rounded-lg border p-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-medium">{entry.label}</h3>
              <span className={`rounded-full border px-2 py-0.5 text-xs font-medium ${BADGE[entry.status]}`}>
                {entry.status}
              </span>
            </div>
            <p className="text-sm text-muted-foreground">{entry.summary}</p>
            {entry.windows && entry.windows.length > 0 && (
              <ul className="space-y-1 text-sm">
                {entry.windows.map((w) => (
                  <li key={w.name} className="flex items-center justify-between">
                    <span>{w.name}</span>
                    <span className="font-mono">{w.usedPercent}% used</span>
                  </li>
                ))}
              </ul>
            )}
            {entry.tokens && (
              <p className="font-mono text-xs text-muted-foreground">
                {entry.calls !== undefined ? `${entry.calls.toLocaleString()} calls · ` : ""}
                {fmt(allInput(entry.tokens))} in · {fmt(entry.tokens.output)} out
              </p>
            )}
            {entry.seats && entry.seats.length > 0 && (
              <ul className="space-y-1 border-t pt-2 text-xs">
                {entry.seats.map((s) => (
                  <li key={s.seat} className="flex items-center justify-between gap-2">
                    <span className="font-mono">{s.seat}</span>
                    <span className="text-muted-foreground">
                      {s.status === "live"
                        ? `${s.calls ?? 0} calls${s.windows?.length ? ` · ${s.windows.map((w) => `${w.name} ${w.usedPercent}%`).join(", ")}` : ""}`
                        : "unavailable"}
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {entry.reason && (
              <p className="text-xs text-muted-foreground">Note: {entry.reason}</p>
            )}
          </article>
        ))}
      </div>
      {toolShare && (
        <div className="rounded-lg border p-4 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium">Swamp-method vs raw-shell share</span>
            <span className="font-mono">
              {toolShare.status === "live" && toolShare.swampSharePct !== null
                ? `${toolShare.swampSharePct}% swamp (${toolShare.swampMethodCalls} / ${toolShare.denominator}; raw-shell ${toolShare.rawShellCalls})`
                : `unavailable (${toolShare.reason ?? "no data"})`}
            </span>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">Denominator: {toolShare.definition}</p>
        </div>
      )}
      {reconciliation && (
        <p className="text-xs text-muted-foreground">
          Daily buckets use {reconciliation.dayBoundary} in {reconciliation.timezone}.
        </p>
      )}
    </section>
  );
}
