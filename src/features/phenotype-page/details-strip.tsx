import { Fragment } from "react";
import Link from "@/components/DatasetLink";
import type { Ancestry } from "@/lib/ancestry";
import { DatasetBuildValue, DatasetGroupName } from "@/components/DatasetProvider";
import { cn, formatCategoryLabel } from "@/lib/utils";

export type PhenotypeDetails = Readonly<{
  category: string | null;
  trait: string;
  phenocode: string;
  ancestryLabel: string;
  ancestry: Ancestry;
  lambda: number | null;
  numSamples?: number | null;
  numCases?: number | null;
  numControls?: number | null;
  /** Source-reported association test name (e.g. ADD or ADD-CONDTL), if supplied. */
  sourceTest?: string | null;
  /**
   * What goes with λ when this ancestry pools the others (`lambdaCaveat`), or null for any other.
   * Built where the release's strata are known, so this strip needs no list of them.
   */
  pooledCaveat: string | null;
}>;

const MONO = "font-mono text-[13px] tabular-nums";

const DESKTOP_GRID = {
  five: "min-[1100px]:grid-cols-[minmax(160px,1.35fr)_minmax(150px,1.25fr)_minmax(150px,1.2fr)_minmax(110px,0.65fr)_minmax(90px,0.55fr)]",
  sixTrait: "min-[1100px]:grid-cols-[minmax(150px,1.15fr)_minmax(130px,0.95fr)_minmax(210px,1.55fr)_minmax(160px,1.2fr)_minmax(105px,0.6fr)_minmax(85px,0.55fr)]",
  sixSample: "min-[1100px]:grid-cols-[minmax(150px,1.2fr)_minmax(110px,0.85fr)_minmax(130px,1fr)_minmax(220px,1.75fr)_minmax(105px,0.65fr)_minmax(85px,0.55fr)]",
  seven: "min-[1100px]:grid-cols-[minmax(130px,1.1fr)_minmax(110px,0.85fr)_minmax(155px,1.2fr)_minmax(130px,1fr)_minmax(195px,1.55fr)_minmax(100px,0.65fr)_minmax(80px,0.55fr)]",
} as const;

/** Allow clean line breaks after dots on narrow viewports without altering `textContent`. */
function breakableCode(code: string): React.ReactNode {
  if (!code.includes(".")) return code;
  return code.split(/(?<=\.)/).map((segment, index) => (
    <Fragment key={index}>{index > 0 ? <wbr /> : null}{segment}</Fragment>
  ));
}

function formatSampleSize(details: PhenotypeDetails): React.ReactNode {
  if (details.numCases != null && details.numControls != null) {
    const casesText = details.numCases.toLocaleString("en-US");
    const controlsText = details.numControls.toLocaleString("en-US");
    const total = details.numSamples ?? details.numCases + details.numControls;
    return (
      <span
        className="inline-flex flex-wrap items-baseline gap-x-1"
        title={`Total N = ${total.toLocaleString("en-US")}`}
      >
        <span className="whitespace-nowrap">
          {casesText}{" "}
          <span className="font-sans text-xs font-normal text-muted-foreground">cases</span>
        </span>
        <span className="font-sans text-xs font-normal text-muted-foreground">{" / "}</span>
        <span className="whitespace-nowrap">
          {controlsText}{" "}
          <span className="font-sans text-xs font-normal text-muted-foreground">controls</span>
        </span>
      </span>
    );
  }
  return details.numSamples!.toLocaleString("en-US");
}

/**
 * Key facts that identify the series on screen. The category is a link: it is
 * the quickest way to the other phenotypes that share it.
 *
 * Trait ID is omitted when it equals the phenocode so single-code studies do
 * not repeat the same code twice; sample size is included when case/control or
 * total counts are supplied by the study.
 *
 * λ for a pooled stratum carries an asterisk and the page-level caveat: whether
 * a pooled stratum such as All-mega is a meta-analysis or one pooled regression
 * is not established by the data, and the two imply different things about
 * inflation, so the number is shown with its caveat rather than suppressed or
 * presented unqualified.
 */
export function DetailsStrip({ details }: { details: PhenotypeDetails }) {
  const pooled = details.pooledCaveat !== null;
  const distinctTrait = details.trait !== details.phenocode;
  const hasCasesControls = details.numCases != null && details.numControls != null;
  const hasSampleSize = hasCasesControls || details.numSamples != null;

  const items: ReadonlyArray<Readonly<{ label: string; value: React.ReactNode; mono?: boolean }>> = [
    {
      label: "Category",
      value: details.category ? (
        <Link
          href={`/phenotypes?cat=${encodeURIComponent(details.category)}`}
          prefetch={false}
          className="inline-flex min-h-6 items-center text-[#2d5da1] hover:text-[#584199] hover:underline"
        >
          {formatCategoryLabel(details.category)}
        </Link>
      ) : "—",
    },
    ...(distinctTrait ? [{ label: "Trait ID", value: breakableCode(details.trait), mono: true }] : []),
    { label: "Phenocode", value: breakableCode(details.phenocode), mono: true },
    { label: "Ancestry", value: details.ancestryLabel },
    ...(hasSampleSize ? [{ label: "Sample size", value: formatSampleSize(details), mono: true }] : []),
    { label: "Genome build", value: <DatasetBuildValue />, mono: true },
    {
      label: "λGC",
      value: details.lambda === null ? "—" : `${details.lambda.toFixed(3)}${pooled ? " *" : ""}`,
      mono: true,
    },
  ];

  const desktopGrid = distinctTrait
    ? hasSampleSize ? DESKTOP_GRID.seven : DESKTOP_GRID.sixTrait
    : hasSampleSize ? DESKTOP_GRID.sixSample : DESKTOP_GRID.five;

  return (
    <section aria-label="Phenotype details">
      <dl
        className={cn(
          "m-0 grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] overflow-hidden rounded-[6px] border border-[#e2e4e8] bg-white",
          desktopGrid,
        )}
      >
        {items.map((item) => (
          <div key={item.label} className="min-w-0 px-4 py-2.5 shadow-[inset_0_1px_0_#eceef2,inset_-1px_0_0_#eceef2]">
            <dt className="text-xs text-muted-foreground">
              {item.label === "Ancestry" ? (
                <DatasetGroupName />
              ) : item.label === "λGC" ? (
                <>λ<sub className="text-[0.75em] font-medium">GC</sub></>
              ) : (
                item.label
              )}
            </dt>
            <dd className={cn("mt-1 break-words text-sm font-semibold", item.mono && MONO, "leading-[1.35]")}>{item.value}</dd>
          </div>
        ))}
      </dl>
      {pooled && details.lambda !== null ? (
        <p className="mt-2 text-xs leading-[1.5] text-muted-foreground">* {details.pooledCaveat}</p>
      ) : null}
    </section>
  );
}
