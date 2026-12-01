"use client";

import { RetryButton } from "@/components/associations/RetryableAssociationDataUnavailable";
import { CapabilityNotice } from "@/features/visualizations-next/components/capability-notice";
import type { CapabilityIssue } from "@/features/visualizations-next/contracts";

/** A typed outcome from the source (limit exceeded, invalid source, missing object...). */
export function VariantIssue({ issue }: { issue: CapabilityIssue }) {
  return (
    <div className="app-container pt-7">
      {/* `viz-next` supplies the card tokens (background, radius, border colour) the
          notice is built from; outside it the card is transparent with a black border. */}
      <div className="viz-next mx-auto max-w-[560px]">
        <CapabilityNotice issue={issue} />
        {issue.status === "error" ? <div className="text-center"><RetryButton /></div> : null}
      </div>
    </div>
  );
}
