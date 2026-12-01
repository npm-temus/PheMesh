import { Loader2Icon } from "lucide-react";
import { LD_POPULATION_LABEL, type LdPopulation } from "@/features/regional-page/contracts";
import { LD_BINS, LD_NO_DATA_COLOR, LD_REFERENCE_COLOR } from "@/features/regional-page/ld";
import type { LdStatus } from "@/features/regional-page/use-region-data";
import { formatCount } from "@/features/variant-page/format";
import { cn, focusRing } from "@/lib/utils";

/**
 * What the colours mean, and where they came from. Swatches are drawn with inline
 * styles: a legend that loses its stylesheet is a row of unlabelled grey, and the
 * colours are the whole point of it.
 */
function Swatch({ color, diamond = false }: { color: string; diamond?: boolean }) {
  return (
    <span
      aria-hidden="true"
      style={{
        display: "inline-block",
        width: diamond ? 9 : 10,
        height: diamond ? 9 : 10,
        borderRadius: diamond ? 1 : 999,
        background: color,
        transform: diamond ? "rotate(45deg) scale(1.1)" : undefined,
        flex: "none",
      }}
    />
  );
}

/** Words for a failure to color by LD. Each says what the reader sees and, where there is one, what to do. */
export function ldStatusText(status: LdStatus, pop: LdPopulation, referenceLabel: string | null): string {
  switch (status.state) {
    case "loading":
      return "Loading linkage disequilibrium…";
    case "ready":
      return `r² with ${referenceLabel ?? "the reference"} from 1000 Genomes ${LD_POPULATION_LABEL[pop]}. ${formatCount(status.matched)} of ${formatCount(status.total)} variants in this window have an r² in that panel; the rest are gray.`;
    case "unavailable":
      if (status.reason === "ref_not_in_panel") return "The reference variant is not in the 1000 Genomes panel, so there is no r² to color by. Choose another variant as the reference.";
      if (status.reason === "disabled") return "Linkage disequilibrium is switched off on this server, so the variants are not colored by it.";
      if (status.reason === "ref_not_in_window") return "The reference variant is outside this window.";
      if (status.reason === "auth_expired") return "Your session has ended. Sign in again to load linkage disequilibrium.";
      if (status.reason === "invalid_request") return "Linkage disequilibrium is not available for this window or reference variant.";
      return "The linkage disequilibrium service could not be reached, so the variants are shown without LD colors.";
    default:
      return referenceLabel === null ? "There is no reference variant in this window, so there is no LD to color by." : "";
  }
}

/** The swatches: what each color is, for the reference the LD is against. */
function ColourKey({ referenceLabel }: { referenceLabel: string | null }) {
  return (
    <ul aria-label="Color key" className="m-0 flex list-none flex-wrap items-center gap-x-4 gap-y-1.5 p-0 text-xs text-[#4b5563]">
      <li className="inline-flex items-center gap-1.5 font-semibold text-foreground">
        LD r²
        <span className="font-normal text-muted-foreground">with</span>
        <span className="font-mono font-semibold">{referenceLabel ?? "no reference"}</span>
      </li>
      <li className="inline-flex items-center gap-1.5"><Swatch color={LD_REFERENCE_COLOR} diamond /> Reference</li>
      {LD_BINS.map((bin) => (
        <li key={bin.min} className="inline-flex items-center gap-1.5 whitespace-nowrap font-mono">
          <Swatch color={bin.color} /> {bin.label}
        </li>
      ))}
      <li className="inline-flex items-center gap-1.5"><Swatch color={LD_NO_DATA_COLOR} /> No r² data</li>
    </ul>
  );
}

export function RegionLegend({
  referenceLabel,
  pop,
  status,
  offscreen,
  onUseLead,
  onRetry,
  showKey,
}: {
  referenceLabel: string | null;
  pop: LdPopulation;
  status: LdStatus;
  /** The reference is outside the window the rows are for. */
  offscreen: boolean;
  /** Switch the reference to the strongest variant in view; omitted/null when no variant is in view. */
  onUseLead?: (() => void) | null;
  /** Ask again after a transient LD service outage or request error. */
  onRetry?: () => void;
  /**
   * Whether the colour key (the swatches) is shown. Only the key hides: the line under it says what the colours are
   * coloured by, or why there are none (loading, no reference, the service down), and has to stay readable.
   */
  showKey: boolean;
}) {
  const isLoading = !offscreen && status.state === "loading";
  const note = offscreen
    ? `The LD reference (${referenceLabel}) is outside this window, so variants that have not been colored stay gray.`
    : ldStatusText(status, pop, referenceLabel);
  const canRetry =
    !offscreen &&
    status.state === "unavailable" &&
    (status.reason === "service_unavailable" || status.reason === "error") &&
    typeof onRetry === "function";
  if (!showKey && !note) return null;
  return (
    <div className="border-b border-[#eceef2] bg-white px-4 py-2.5">
      {showKey ? <ColourKey referenceLabel={referenceLabel} /> : null}
      {note ? (
        <p role="status" className={cn("mb-0 text-xs leading-[1.5] text-muted-foreground", isLoading && "flex items-center gap-1.5", showKey ? "mt-1.5" : "mt-0")}>
          {isLoading ? <Loader2Icon className="size-3.5 shrink-0 animate-spin text-[#584199] motion-reduce:animate-none" aria-hidden="true" /> : null}
          {note}
          {offscreen && typeof onUseLead === "function" ? (
            <>
              {" "}
              <button type="button" onClick={onUseLead} className={cn("rounded font-semibold text-[#2d5da1] hover:text-[#584199] hover:underline", focusRing)}>
                Use the strongest variant in view
              </button>
            </>
          ) : null}
          {canRetry ? (
            <>
              {" "}
              <button type="button" onClick={onRetry} className={cn("rounded font-semibold text-[#2d5da1] hover:text-[#584199] hover:underline", focusRing)}>
                Try again
              </button>
            </>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}
