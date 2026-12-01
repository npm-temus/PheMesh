import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import type { CSSProperties } from "react";

/** Merge conditional class names and de-dupe conflicting Tailwind utilities. */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * Keyboard-focus ring for the site chrome and the landing page. Solid brand
 * purple (7.98:1 on white), not the older `ring-accent-secondary/30`, whose 30%
 * opacity is far below the 3:1 a focus indicator needs.
 */
export const focusRing =
  "focus-visible:outline-2 focus-visible:outline-transparent focus-visible:ring-2 focus-visible:ring-[#584199] focus-visible:ring-offset-2";

/**
 * Hover for a clickable card on the landing page: lifts and picks up a purple
 * edge. A lift rather than a purple fill, because cards carry several text
 * colours that would be unreadable on a filled background. Pair with `focusRing`.
 */
export const cardLift =
  "transition-[transform,border-color,box-shadow] duration-150 ease-out hover:-translate-y-0.5 hover:border-[#584199]/35 hover:shadow-[0_6px_16px_rgba(45,45,45,0.07)] motion-reduce:hover:translate-y-0";

/**
 * Format an upstream phenotype category for display: split raw pipe-delimited
 * multi-domain strings (e.g. CLSA) with spaces around slashes so narrow lists
 * wrap cleanly, while callers keep the exact raw string for filter values/URLs.
 */
export function formatCategoryLabel(category: string): string {
  const formatted = category
    .split("|")
    .map((part) => part.trim())
    .filter(Boolean)
    .join(" / ");
  const text = formatted || category.trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

/**
 * A dynamic route param, for the copy of a not-found page. `not-found.tsx` is
 * handed neither props nor params, but the URL still says what was asked for,
 * so the page reads it with `useParams`.
 *
 * The client hook may hand the segment percent-encoded or already decoded, and
 * what a reader typed can hold a literal `%`: decode if it decodes, otherwise
 * keep it as it is. No usable value (no params, a catch-all array, an empty or
 * blank segment) is null, so the page falls back to its generic wording.
 */
export function readRouteParam(value: string | string[] | undefined): string | null {
  if (typeof value !== "string") return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    decoded = value;
  }
  return decoded.trim() === "" ? null : decoded;
}

/** `matchMedia` is absent in some embedded and test environments; treat that as "no". */
export function mediaMatches(query: string): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(query).matches;
}

/**
 * How a programmatic scroll should move: smooth, unless the reader asked for reduced motion. globals.css turns
 * transitions off under `prefers-reduced-motion`, but a scripted smooth scroll is not a CSS transition, so it is
 * not covered by that.
 */
export function preferredScrollBehavior(): ScrollBehavior {
  return mediaMatches("(prefers-reduced-motion: reduce)") ? "auto" : "smooth";
}

/**
 * The purple band behind every page hero and its loading skeleton: brand purple under a faint dot grid. Inline, not
 * a class, so the dot grid cannot vanish with a stale stylesheet and leave white text on white. A function, not a
 * shared object: React's RSC serializer dedupes a repeated object identity within a response, so a skeleton and the
 * hero it stands in for would no longer serialize the same way they do today.
 */
export function heroBandStyle(): CSSProperties {
  return {
    backgroundColor: "#584199",
    backgroundImage: "radial-gradient(circle, rgba(255,255,255,.08) 1.6px, transparent 1.7px)",
    backgroundSize: "30px 30px",
  };
}
