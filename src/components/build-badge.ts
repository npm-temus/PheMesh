import type { GenomeBuild } from "@/lib/genomics/genome-build";

/**
 * Tailwind colours of a dataset's genome-build tag: purple for GRCh38, slate for GRCh37, muted when
 * the build is unconfirmed. A plain module (no "use client"), so server and client directory
 * components share it.
 */
export function buildBadgeClasses(build: GenomeBuild | null): string {
  if (build === "GRCh38") {
    return "border-[#cfc0ea] bg-[#ede6f9] text-[#452c87]";
  }
  if (build === "GRCh37") {
    return "border-[#d8dce3] bg-[#f1f3f6] text-[#475060]";
  }
  return "border-[#e3dfec] bg-[#f7f5fb] text-[#655d70]";
}
