import { Section } from "@/components/Section";
import { DAYS, fmt } from "@/lib/shape";

const HOURS = Array.from({ length: 24 }, (_, h) => String(h).padStart(2, "0"));

/** 7 × 24 HTML table: one hue at increasing strength, and each cell prints its value. `scope` says which weeks the grid sums. */
export function Heatmap({ grid, scope }: { grid: number[][]; scope: string }) {
  const max = Math.max(...grid.flat());
  const peak = grid.flatMap((r, d) => r.map((v, h) => ({ v, d, h }))).reduce((a, b) => (b.v > a.v ? b : a));
  const title = max ? `Busiest hour: ${DAYS[peak.d]} ${HOURS[peak.h]}:00` : "No input recorded by weekday and hour";
  return (
    <Section
      title={title}
      summary={`Input tokens by weekday and hour (Pacific time), Claude Code and Codex combined, ${scope}. Stronger color means more input.`}
    >
      <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={`${title} data`}>
        <table className="border-separate border-spacing-0.5 text-xs tabular-nums">
          <caption className="sr-only">Input tokens by weekday and hour</caption>
          <thead>
            <tr>
              <td />
              {HOURS.map((h) => <th key={h} scope="col" className="font-normal">{h}</th>)}
            </tr>
          </thead>
          <tbody>
            {grid.map((row, d) => (
              <tr key={DAYS[d]}>
                <th scope="row" className="pr-1 text-left font-normal">{DAYS[d]}</th>
                {row.map((v, h) => {
                  const pct = max ? Math.round((v / max) * 100) : 0;
                  return (
                    <td key={h} className="h-7 min-w-8 px-0.5 text-center"
                      style={{ background: `color-mix(in oklch, var(--chart-1) ${Math.round(pct * 0.85)}%, transparent)` }}>
                      {v ? fmt(v) : ""}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Section>
  );
}
