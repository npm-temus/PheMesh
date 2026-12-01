import type { ReactNode } from "react";

export interface SectionHeaderProps {
  eyebrow: string;
  title: string;
  description?: ReactNode;
  action?: ReactNode;
}

/** Eyebrow + title (+ optional blurb and right-aligned action) shared by landing-page sections. */
export default function SectionHeader({
  eyebrow,
  title,
  description,
  action,
}: SectionHeaderProps) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between sm:gap-6">
      <div className="min-w-0">
        <div className="mb-2 text-[11px] font-bold uppercase tracking-[0.09em] text-[#584199]">
          {eyebrow}
        </div>
        <h2 className="text-[22px] font-bold tracking-[-0.02em] text-foreground">
          {title}
        </h2>
        {description ? (
          <p className="mt-1.5 max-w-[65ch] text-[14px] leading-[1.55] text-foreground/70">
            {description}
          </p>
        ) : null}
      </div>
      {action ? (
        <div className="shrink-0 sm:pb-0.5">{action}</div>
      ) : null}
    </div>
  );
}
