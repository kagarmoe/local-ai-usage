import type { ReactNode } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

/** A chart card: the finding as its title, a one-sentence summary, the chart, and the chart's data as a table. `hint` is a visible line under the summary, such as how to use the chart. */
export function Section({ title, summary, hint, columns, rows, children }: {
  title: string;
  summary: string;
  hint?: string;
  columns?: string[];
  rows?: (string | number)[][];
  children: ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle><h3>{title}</h3></CardTitle>
        <CardDescription>{summary}</CardDescription>
        {hint && <p className="text-sm">{hint}</p>}
      </CardHeader>
      <CardContent className="min-w-0 space-y-4">
        {children}
        {columns && rows && (
          <details>
            <summary className="cursor-pointer text-sm">Show data table<span className="sr-only">: {title}</span></summary>
            <Table label={`${title} data`}>
              <TableHeader>
                <TableRow>{columns.map((c, j) => <TableHead key={c} className={j > 0 ? "text-right" : undefined}>{c}</TableHead>)}</TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={r[0]}>{r.map((v, j) => <TableCell key={j} className={j > 0 ? "text-right" : undefined}>{v}</TableCell>)}</TableRow>
                ))}
              </TableBody>
            </Table>
          </details>
        )}
      </CardContent>
    </Card>
  );
}
