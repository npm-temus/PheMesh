/**
 * Shared "is there real signal?" affordances. The dataset is overwhelmingly
 * null, so significance and credibility are first-class everywhere — a chip
 * marks the rare genuine hits; everything else is deliberately quiet.
 */

/** Compact significance count for table rows / cards. */
export function SigChip({
  count,
  className = "",
}: {
  count: number;
  className?: string;
}) {
  if (count > 0) {
    const expanded = `${count} genome-wide significant ${count === 1 ? "locus" : "loci"}`;
    return (
      <>
        <span
          className={`inline-flex items-center gap-1 rounded-md border border-[#bbf7d0] bg-[#f0fdf4] px-2.5 py-0.5 text-xs font-semibold tabular-nums text-[#166534] ${className}`}
          title={expanded}
        >
          <svg
            aria-hidden="true"
            focusable="false"
            className="h-3 w-3 shrink-0"
            viewBox="0 0 12 12"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M2.5 6.25L4.75 8.5L9.5 3.5" />
          </svg>
          {count} sig.
        </span>
        <span className="sr-only"> ({expanded})</span>
      </>
    );
  }
  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 text-xs text-muted-foreground ${className}`}
      title="No genome-wide significant loci"
    >
      none
    </span>
  );
}
