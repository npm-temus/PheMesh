"use client";

import { useEffect } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import {
  NAVIGATION_STATUS_ID,
  isNavigationPending,
  stopNavigationFeedback,
} from "@/lib/navigation-feedback";

/** Completes the global progress indicator once the new route has committed. */
export default function NavigationFeedback() {
  const pathname = usePathname();
  const search = useSearchParams().toString();

  useEffect(() => {
    // Only announce completion if a navigation was actually in flight —
    // otherwise this is the initial mount and there is nothing to report.
    stopNavigationFeedback(isNavigationPending() ? "Page loaded" : "");
  }, [pathname, search]);

  return (
    <span
      id={NAVIGATION_STATUS_ID}
      role="status"
      aria-live="polite"
      aria-atomic="true"
      className="sr-only"
    />
  );
}
