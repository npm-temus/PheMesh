import PValue from "@/components/PValue";
import { isPValueUnderflow } from "@/lib/pvalues";

/**
 * A p-value as m x 10^e, or as the bound "< 10^-300" when it is too small to be one.
 *
 * `atFloor` marks a value the source could not represent (stored as 0, subnormal below
 * `SMALLEST_NORMAL`, or plotted at the -log10(p) = 323 cap). It is NOT an observed value, so it
 * is shown as an inequality, the way `PValue` shows every p that underflows. It used to be named
 * in words ("At or below floor"), amber and apart from its neighbours; researchers did not want a
 * label where a p-value goes, so it is drawn like any other p-value: same face, same size, bold
 * red when it is significant.
 */
export function PValueText({
  p,
  atFloor,
  significant = false,
  typographic = false,
  className,
}: {
  p: number;
  atFloor: boolean;
  significant?: boolean;
  /** The variant page's typography: a true minus sign in the exponent, and a 1px gap before it. */
  typographic?: boolean;
  className?: string;
}) {
  return <PValue pval={atFloor || isPValueUnderflow(p) ? 0 : p} significant={significant} typographic={typographic} className={className} />;
}
