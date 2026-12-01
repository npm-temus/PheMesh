"use client";

import { useLinkStatus } from "next/link";

/**
 * The spinner a stratum tile shows while its navigation is in flight.
 *
 * A tile is `<Link prefetch={false}>` to a dynamic route, so Next gives no
 * in-place feedback of its own (only the site's thin top bar), and a stratum
 * that has never been scanned takes seconds. `useLinkStatus` reads the status of
 * the nearest ancestor Link, so this must render inside the tile's Link.
 *
 * Nothing renders while idle, so the server HTML is unchanged. The spinner fades
 * in after a short delay (`starting:opacity-0`) so a warm navigation, a few
 * hundred ms, does not flash it. It is decoration, hence aria-hidden.
 */
export function TilePending() {
  const { pending } = useLinkStatus();
  if (!pending) return null;
  return (
    <span
      data-slot="tile-pending"
      aria-hidden="true"
      className="ml-auto size-3 flex-none animate-spin rounded-full border-2 border-[#584199]/25 border-t-[#584199] transition-opacity delay-150 duration-150 starting:opacity-0 motion-reduce:animate-none"
    />
  );
}
