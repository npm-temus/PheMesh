import {
  startNavigationFeedback,
  stopNavigationFeedback,
} from "@/lib/navigation-feedback";

/** Give up on the indicator if a navigation never commits (aborted, blocked by
 *  an auth redirect, or a route that simply never resolves). */
const FALLBACK_MS = 15_000;

let fallbackTimer: ReturnType<typeof setTimeout> | undefined;

function normalizePathname(pathname: string): string {
  return pathname.length > 1 ? pathname.replace(/\/+$/, "") || "/" : pathname;
}

export function onRouterTransitionStart(url: string) {
  const target = new URL(url, window.location.href);
  clearTimeout(fallbackTimer);

  // A same-URL transition commits nothing, so NavigationFeedback's effect won't
  // re-run to clear the bar — don't show it in the first place. Normalize
  // trailing slashes and query serialization (`%20` vs `+`) to match Next.js
  // `usePathname()` / `useSearchParams().toString()`.
  if (
    target.origin === window.location.origin &&
    normalizePathname(target.pathname) === normalizePathname(window.location.pathname) &&
    new URLSearchParams(target.search).toString() ===
      new URLSearchParams(window.location.search).toString()
  ) {
    stopNavigationFeedback();
    return;
  }

  startNavigationFeedback();
  fallbackTimer = setTimeout(() => stopNavigationFeedback(), FALLBACK_MS);
}
