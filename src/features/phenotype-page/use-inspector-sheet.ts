"use client";

import { useEffect, useState, type RefObject } from "react";
import { mediaMatches } from "@/lib/utils";

/** From this width the inspector is a rail beside the page; below it, a sheet over the page. */
export const DESKTOP_QUERY = "(min-width: 1100px)";

/** Tags outside the sheet that should never be toggled `inert`. */
const NON_INTERACTIVE_TAGS = new Set(["SCRIPT", "STYLE", "LINK", "META", "NOSCRIPT", "TEMPLATE"]);

/**
 * Whether the inspector's sheet is up is the reader's last choice AND the viewport: a choice made on
 * a wide screen must not surface as a sheet when the window later narrows (zoom, rotation), and
 * widening dismisses it for good. `desktop` starts false so the server markup and the first client
 * render agree. Escape closes the sheet; it takes focus when it opens and gives focus back to its
 * opener when it closes. `close` must be stable.
 */
export function useInspectorSheet(input: Readonly<{
  open: boolean;
  close: () => void;
  rootRef: RefObject<HTMLElement | null>;
  closeRef: RefObject<HTMLButtonElement | null>;
  /** What the reader used to open the sheet, taken from the click itself. */
  openerRef: RefObject<HTMLElement | null>;
  /** The visible control for the current selection, for when the opener is gone or hidden. */
  selectedControl: (root: HTMLElement | null) => HTMLElement | null;
  /** When true at close time (e.g. "Locate in table"), leave focus management to the caller. */
  skipRestoreFocusRef?: RefObject<boolean>;
}>): { desktop: boolean; sheetShown: boolean } {
  const { open, close, rootRef, closeRef, openerRef, selectedControl, skipRestoreFocusRef } = input;

  const [desktop, setDesktop] = useState(false);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const query = window.matchMedia(DESKTOP_QUERY);
    const sync = () => {
      setDesktop(query.matches);
      if (query.matches) close();
    };
    sync();
    query.addEventListener?.("change", sync);
    return () => query.removeEventListener?.("change", sync);
  }, [close]);
  const sheetShown = open && !desktop;

  useEffect(() => {
    if (!sheetShown) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [sheetShown, close]);

  useEffect(() => {
    if (!sheetShown) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [sheetShown]);

  // Focus is only handed back if it is still in the sheet or nowhere: a reader who moved on is left
  // alone, and so is one who widened the window and carried on in the rail.
  useEffect(() => {
    if (!sheetShown) return;
    if (skipRestoreFocusRef) skipRestoreFocusRef.current = false;
    const root = rootRef.current;
    const closeButton = closeRef.current;
    const sheet = closeButton?.closest("aside") ?? root?.querySelector("aside") ?? null;
    const appliedInert: HTMLElement[] = [];
    if (sheet) {
      let current: HTMLElement | null = sheet;
      while (current && current !== document.body) {
        const parent: HTMLElement | null = current.parentElement;
        if (!parent) break;
        for (const child of Array.from(parent.children)) {
          if (child === current || !(child instanceof HTMLElement)) continue;
          if (child.inert || child.hasAttribute("inert")) continue;
          if (child.hasAttribute("aria-live") || child.dataset.visualizationExportLiveRegion === "true") continue;
          if (child.getAttribute("aria-hidden") === "true") continue;
          if (NON_INTERACTIVE_TAGS.has(child.tagName)) continue;
          child.inert = true;
          child.setAttribute("inert", "");
          appliedInert.push(child);
        }
        current = parent;
      }
    }
    closeButton?.focus();
    return () => {
      for (const element of appliedInert) {
        element.inert = false;
        element.removeAttribute("inert");
      }
      if (skipRestoreFocusRef?.current) {
        skipRestoreFocusRef.current = false;
        return;
      }
      const active = document.activeElement;
      // Widening closes the sheet too. The Close button is the one thing that leaves with it, so
      // focus on it has to go somewhere.
      if (mediaMatches(DESKTOP_QUERY) && active !== closeButton) return;
      const adrift = active === null || active === document.body || (sheet !== null && sheet.contains(active));
      if (!adrift) return;
      // eslint-disable-next-line react-hooks/exhaustive-deps -- the opener is read at close time on purpose: it is set by a click, not rendered by React
      const opener = openerRef.current?.isConnected ? openerRef.current : selectedControl(root);
      opener?.focus();
      // A mobile card can still be connected after widening while CSS has hidden it.
      if (document.activeElement !== opener) selectedControl(root)?.focus();
    };
  }, [sheetShown, rootRef, closeRef, openerRef, selectedControl, skipRestoreFocusRef]);

  return { desktop, sheetShown };
}
