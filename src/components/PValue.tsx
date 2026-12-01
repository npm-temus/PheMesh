import { cn } from "@/lib/utils";
import {
  formatPValueAriaLabel,
  formatPValueExponent,
  getPValueDisplayParts,
  TYPOGRAPHIC_MINUS,
} from "@/lib/pvalues";

export interface PValueProps {
  pval: number | null | undefined;
  significant?: boolean;
  className?: string;
  size?: "table" | "stat" | "tooltip";
  /** The variant page's typography: a true minus sign instead of a hyphen, and a 1px gap before the exponent. */
  typographic?: boolean;
}

const sizeClasses: Record<NonNullable<PValueProps["size"]>, string> = {
  table: "text-sm",
  stat: "text-xl",
  tooltip: "text-xs",
};

const exponentClasses: Record<NonNullable<PValueProps["size"]>, string> = {
  table: "text-[0.86em] -top-[0.35em]",
  stat: "text-[0.78em] -top-[0.4em]",
  tooltip: "text-[0.86em] -top-[0.35em]",
};

export default function PValue({
  pval,
  significant = false,
  className = "",
  size = "table",
  typographic = false,
}: PValueProps) {
  const parts = getPValueDisplayParts(pval);

  const classes = cn(
    "inline-flex items-baseline whitespace-nowrap font-mono tabular-nums leading-none",
    sizeClasses[size],
    className,
    significant && parts.kind !== "empty" && "font-bold text-sig",
    parts.kind === "empty" && "text-muted-foreground",
  );

  if (parts.kind === "empty") {
    return (
      <span className={classes}>
        <span className="sr-only">{formatPValueAriaLabel(parts)}</span>
        <span aria-hidden="true">&mdash;</span>
      </span>
    );
  }

  return (
    <span className={classes}>
      <span className="sr-only">{formatPValueAriaLabel(parts)}</span>
      <span aria-hidden="true" className="inline-flex items-baseline whitespace-nowrap">
        {parts.kind === "underflow" ? (
          <>
            <span>&lt;&nbsp;10</span>
            <Exponent exponent={parts.exponent} size={size} typographic={typographic} />
          </>
        ) : (
          <>
            <span>{parts.mantissa}</span>
            <span className="mx-1">&times;</span>
            <span>10</span>
            <Exponent exponent={parts.exponent} size={size} typographic={typographic} />
          </>
        )}
      </span>
    </span>
  );
}

function Exponent({
  exponent,
  size,
  typographic,
}: {
  exponent: number;
  size: NonNullable<PValueProps["size"]>;
  typographic: boolean;
}) {
  return (
    <span className={cn("relative leading-none", typographic ? "ml-px" : "ml-0.5", exponentClasses[size])}>
      {formatPValueExponent(exponent, typographic ? TYPOGRAPHIC_MINUS : "-")}
    </span>
  );
}
