/**
 * The DOM contract for the global route-progress indicator, in one place.
 *
 * The indicator is started by Next's `onRouterTransitionStart` hook (a plain
 * module, see `src/instrumentation-client.ts`) and cleared by a React effect
 * once the route commits (`src/components/NavigationFeedback.tsx`). Those two
 * can't import each other, so the attribute name, the status element id, and
 * the mutations themselves live here rather than being restated in both.
 *
 * `data-navigation-pending` is also what the progress bar in `globals.css`
 * keys off — renaming it means changing that selector too.
 */

export const NAVIGATION_STATUS_ID = "navigation-status";

/** Maps to the `data-navigation-pending` attribute the stylesheet selects on. */
const PENDING_KEY = "navigationPending";

function announce(text: string): void {
  const status = document.getElementById(NAVIGATION_STATUS_ID);
  if (status) status.textContent = text;
}

export function isNavigationPending(): boolean {
  return document.documentElement.dataset[PENDING_KEY] === "true";
}

export function startNavigationFeedback(): void {
  document.documentElement.dataset[PENDING_KEY] = "true";
  announce("Loading page…");
}

/**
 * Hide the indicator. `message` is what's left in the live region: the
 * route-committed path announces completion, the timed-out and same-URL paths
 * clear it silently so nothing stale is read out.
 */
export function stopNavigationFeedback(message = ""): void {
  delete document.documentElement.dataset[PENDING_KEY];
  announce(message);
}
