"use client";
import { useMemo } from "react";
import type { ComparisonResult, JoinedAssociation } from "./contracts";
import { isPAtNumericFloor } from "./model";
import { pageOf } from "@/features/regional-page/model";
import { formatBeta, formatExponent, formatFreq, formatSe, P_UNDERFLOW } from "@/features/variant-page/format";
import { isPValueUnderflow } from "@/lib/pvalues";
import { cn, focusRing } from "@/lib/utils";

function formatComparisonPValue(p: number): string {
  if (isPAtNumericFloor(p)) return "≤ 1e−323";
  if (isPValueUnderflow(p)) return P_UNDERFLOW;
  return formatExponent(p);
}

const best = (row: JoinedAssociation) => Math.min(row.stats[0]?.p ?? 1, row.stats[1]?.p ?? 1);
export function ComparisonTable({ result, selected, onSelect, page, onPage, order, onOrder }: { result: ComparisonResult; selected: string | null; onSelect: (id: string) => void; page: number; onPage: (page: number) => void; order: "p" | "position"; onOrder: (order: "p" | "position") => void }) {
  const rows = useMemo(() => order === "p" ? [...result.rows].sort((a, b) => best(a) - best(b) || a.id.localeCompare(b.id)) : result.rows, [result.rows, order]);
  const shown = pageOf(rows, page, 25);
  return <section className="min-w-0 rounded-[6px] border border-[#e2e4e8] bg-white" aria-label="Joined comparison results">
    <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
      <div><h2 className="text-base font-bold">{result.query.mode === "region" ? "Joined regional rows" : "Joined retained summary points"}</h2><p className="mt-1 text-xs text-muted-foreground">{result.rows.length} distinct supplied variants. {result.query.mode === "miami" ? "Summary omissions do not establish missing underlying associations. Aggregate bins are not joined." : "Missing cells mean no row was supplied for that group."}</p></div>
      <label className="text-sm">Sort <select aria-label="Sort comparison rows" className={cn("min-h-11 rounded border border-[#e2e4e8] bg-white px-2", focusRing)} value={order} onChange={(event) => onOrder(event.target.value === "p" ? "p" : "position")}><option value="position">Position</option><option value="p">Strongest p</option></select></label>
    </div>
    <div role="region" aria-label="Associations by analysis group scroll region" tabIndex={0} className="overflow-x-auto border-t border-[#e2e4e8] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#584199]"><table className="w-full border-collapse text-left text-xs" aria-label="Associations by analysis group">
      <thead><tr><th scope="col" rowSpan={2} className="px-4 py-2">Variant</th>{result.panels.map((panel) => <th scope="colgroup" colSpan={6} key={panel.group} className="border-l border-[#e2e4e8] px-3 py-2">{panel.label}</th>)}</tr><tr>{result.panels.flatMap((panel) => ["P-value", "Beta", "SE", "AF", "N", "Source test"].map((label) => <th scope="col" key={`${panel.group}:${label}`} className="px-3 py-2">{label}</th>))}</tr></thead>
      <tbody>{shown.rows.map((row) => <tr key={row.id} className={selected === row.id ? "border-t border-[#e2e4e8] bg-[#584199]/[.08]" : "border-t border-[#e2e4e8]"}>
        <td className="px-4 py-2"><button type="button" aria-pressed={selected === row.id} className={cn("min-h-8 max-w-[260px] break-all rounded text-left font-mono font-semibold underline underline-offset-2", focusRing)} onClick={() => onSelect(row.id)}>{row.id}</button></td>
        {row.stats.map((stat, side) => stat === null ? <td key={side} colSpan={6} className="border-l border-[#e2e4e8] px-3 py-2 text-muted-foreground">Not supplied</td> : <GroupCells key={side} p={stat.p} beta={stat.beta} se={stat.se} af={stat.af} n={stat.n} test={stat.test} />)}
      </tr>)}</tbody>
    </table></div>
    {shown.rows.length === 0 ? <p className="px-4 py-5 text-sm text-muted-foreground">No comparison rows were supplied. Check each panel’s availability above.</p> : null}
    <div className="flex items-center justify-end gap-3 border-t border-[#e2e4e8] px-4 py-3 text-sm"><button type="button" className={cn("min-h-11 rounded border border-[#e2e4e8] bg-white px-3 hover:bg-muted disabled:opacity-40", focusRing)} aria-label="Previous comparison page" disabled={shown.page <= 1} onClick={() => onPage(shown.page - 1)}>Previous</button><span>{shown.page} / {shown.pages}</span><button type="button" className={cn("min-h-11 rounded border border-[#e2e4e8] bg-white px-3 hover:bg-muted disabled:opacity-40", focusRing)} aria-label="Next comparison page" disabled={shown.page >= shown.pages} onClick={() => onPage(shown.page + 1)}>Next</button></div>
  </section>;
}
function GroupCells({ p, beta, se, af, n, test }: { p: number; beta: number | null; se: number | null; af: number | null; n: number | null; test: string | null }) {
  return <><td className="border-l border-[#e2e4e8] px-3 py-2 font-mono">{formatComparisonPValue(p)}</td><td className="px-3 py-2">{formatBeta(beta)}</td><td className="px-3 py-2">{formatSe(se)}</td><td className="px-3 py-2">{formatFreq(af)}</td><td className="px-3 py-2">{n === null ? "—" : n.toLocaleString("en")}</td><td className="px-3 py-2">{test ?? "Not supplied"}</td></>;
}
