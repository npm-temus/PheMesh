import { useId } from "react";
import { useDataset } from "@/components/DatasetProvider";
import { P_UNDERFLOW } from "@/features/variant-page/format";
import { cn, focusRing } from "@/lib/utils";

/**
 * Four limits of this data drop, each a statement the page really follows. The
 * release id is part of the last one so a reader citing a result can cite the
 * release it came from.
 */
export function DataNotes({
  open,
  onToggle,
  releaseId,
  snapshotId,
}: {
  open: boolean;
  onToggle: () => void;
  releaseId: string;
  snapshotId?: string;
}) {
  const panelId = useId();
  const dataset = useDataset();
  const publicSource = dataset.source === "public";
  const resolvedSnapshotId = snapshotId?.trim() || null;
  const stampLabel = publicSource && resolvedSnapshotId ? "Source snapshot" : "Data release";
  const stampValue = publicSource && resolvedSnapshotId ? resolvedSnapshotId : releaseId;
  return (
    <section aria-labelledby={`${panelId}-heading`} className="rounded-[6px] border border-[#e2e4e8] bg-white">
      <h2 id={`${panelId}-heading`} className="text-[length:inherit]">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={onToggle}
          className={cn("flex min-h-12 w-full items-center justify-between gap-3 px-5 text-left text-sm font-semibold", focusRing)}
        >
          <span>Data notes</span>
          <span aria-hidden="true" className="text-lg text-[#637086]">{open ? "−" : "+"}</span>
        </button>
      </h2>
      {open ? (
        <ul id={panelId} className="grid gap-2 border-t border-[#eceef2] px-5 pb-[18px] pt-3.5 text-[13px] leading-[1.6] text-foreground/75">
          <li>{publicSource ? "Results belong to the selected study cohort. Sample sizes and coverage can differ by phenotype; missing results are not evidence of no association." : "Strata differ in coverage. Sample sizes are shown when supplied; a weaker result in a smaller stratum may reflect power rather than biology."}</li>
          <li>Nearest genes describe position. Effect sizes, frequencies and consequence annotations appear only when supplied by the source.</li>
          <li>P-values too small to represent are shown as {P_UNDERFLOW} and pinned at the top of the axis break (≥300, plotted at −log₁₀ p = 323); 323 is not an observed value.</li>
          <li>
            {`Genome build ${dataset.genomeBuild ?? "unconfirmed"} is configured for ${dataset.name}. ${stampLabel} `}
            <span className="break-all font-mono">{stampValue}</span>.
          </li>
        </ul>
      ) : null}
    </section>
  );
}
