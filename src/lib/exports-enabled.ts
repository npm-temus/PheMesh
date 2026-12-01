import "server-only";

import { enabledUnlessOff } from "@/lib/env-flag";

/**
 * The one switch for every download and export in the app: the Export menus on
 * the variant, phenotype and region pages, and the
 * `/api/visualizations/{phenotype,phewas,region}/export` endpoints behind them.
 *
 * ON unless turned off, because that is what the app did before this switch
 * existed. The spellings it accepts, and why an unrecognised value is OFF with
 * a warning, are `enabledUnlessOff`'s: this is a data-access control, and
 * `EXPORTS_ENABLED=flase` quietly leaving exports open is the worse way to get
 * it wrong.
 *
 * Read on every call, never cached, and deliberately not NEXT_PUBLIC_: that
 * prefix inlines the value into the client bundle at `next build`, and the
 * Docker image is built once and given its environment at runtime. The site
 * layout asks per request (after `connection()`) and hands the answer to client
 * components, so changing the variable needs a restart, not a rebuild.
 *
 * `server-only` is the guard that matters. A client file importing this would
 * read `undefined` in the browser, which means ON, and its buttons would
 * silently ignore the switch.
 */
export function exportsEnabled(): boolean {
  return enabledUnlessOff(process.env, "EXPORTS_ENABLED", { tag: "exports", consequence: "downloads and exports are OFF" });
}
