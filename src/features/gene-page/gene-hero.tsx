import type { ReactNode } from "react";
import type { CoarseGeneAnnotation } from "@/features/visualizations-next/gene-locus/contracts";
import { DatasetBuildValue } from "@/components/DatasetProvider";
import { geneLengthBp } from "@/lib/pheweb/genes";
import { heroBandStyle } from "@/lib/utils";

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0 border-l border-white/25 px-4 first:border-l-0 first:pl-0 last:pr-0">
      <dt className="text-[11px] font-semibold uppercase tracking-[0.06em] text-white/[.78]">{label}</dt>
      <dd className="mt-0.5 text-[15px] font-semibold">{children}</dd>
    </div>
  );
}

export function GeneHero({
  symbol,
  annotation = null,
}: {
  symbol: string;
  annotation?: CoarseGeneAnnotation | null;
}) {
  return (
    <section
      aria-label="Gene"
      className="pt-[clamp(18px,2.6vw,28px)] pb-[clamp(18px,2.6vw,26px)] leading-[normal] text-white"
      style={heroBandStyle()}
    >
      <div className="app-container">
        <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4">
          <div className="min-w-0">
            <p className="mb-1.5 text-xs font-bold uppercase tracking-[0.08em] text-white/85">Gene</p>
            <h1
              className="break-words font-mono text-[length:clamp(24px,3.8vw,36px)] font-bold leading-[1.1] tracking-[-0.01em] [overflow-wrap:anywhere]"
              style={{ fontFamily: "var(--font-geist-mono, ui-monospace, monospace)" }}
            >
              {symbol}
            </h1>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
          <dl className="flex min-w-0 flex-wrap gap-y-2.5">
            {annotation ? (
              <>
                <Fact label="Region">
                  <span className="font-mono [overflow-wrap:anywhere]">
                    {annotation.chrom}:{annotation.start_pos.toLocaleString("en-US")}-{annotation.end_pos.toLocaleString("en-US")}
                  </span>
                </Fact>
                <Fact label="Length">
                  <span className="font-mono">{geneLengthBp({ start: annotation.start_pos, end: annotation.end_pos }).toLocaleString("en-US")} bp</span>
                </Fact>
              </>
            ) : null}
            {annotation?.gene_id ? (
              <Fact label="Ensembl ID">
                <span className="font-mono [overflow-wrap:anywhere]">{annotation.gene_id}</span>
              </Fact>
            ) : null}
            <Fact label="Build">
              <span title="Configured for this site, not attested by the source data"><DatasetBuildValue /></span>
            </Fact>
          </dl>
        </div>
      </div>
    </section>
  );
}
