"use client";

import { useDatasetRouter as useRouter } from "@/lib/dataset-router";
import { useTransition } from "react";
import { cn, focusRing } from "@/lib/utils";
import { AssociationDataUnavailableMessage } from "./AssociationDataUnavailable";

/** Re-runs the server render. Disabled while it does, so a slow retry is not fired twice. */
export function RetryButton() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <button
      type="button"
      disabled={pending}
      onClick={() => startTransition(() => router.refresh())}
      className={cn(
        "mt-5 min-h-11 rounded-[6px] border border-[#e2e4e8] bg-white px-5 text-[13px] font-semibold hover:bg-muted disabled:opacity-60",
        focusRing,
      )}
    >
      {pending ? "Retrying…" : "Retry"}
    </button>
  );
}

/**
 * The route-level failure of the phenotype and variant pages: loading the page's
 * data threw, and the only public fact is that it is unavailable. Same copy and
 * code as every other data route (`AssociationDataUnavailable`), plus the way out
 * they cannot offer.
 */
export function RetryableAssociationDataUnavailable() {
  return (
    <div className="app-container pt-7">
      <div role="alert" className="mx-auto max-w-[560px] rounded-[6px] border border-[#e2e4e8] bg-white p-8 text-center">
        <AssociationDataUnavailableMessage />
        <RetryButton />
      </div>
    </div>
  );
}
