/**
 * The single definition of a safe same-origin relative path.
 *
 * `raw.startsWith("/") && !raw.startsWith("//")` is not sufficient. Browsers and
 * `URL` treat a backslash as a path separator, so `/\evil.com` passes that test
 * and then resolves off-origin:
 *
 *   new URL("/\\evil.com", "https://app.example").href === "https://evil.com/"
 *
 * Anything not provably a single-slash, same-origin path falls back to "/".
 */

/** Backslash (an alternate path separator) or a C0/C7F control character, which
 *  browsers strip before parsing and can therefore smuggle past a prefix test.
 *  Deliberately NOT a general character allow-list: PheWeb paths legitimately
 *  contain hyphens, dots and colons (`/variant/1-15004-C-.`, `/pheno/250.11`). */
const UNSAFE_NEXT_CHARS = /[\\\u0000-\u001f\u007f]/;

export function safeNextPath(
  value: string | string[] | undefined | null,
): string {
  const raw = Array.isArray(value) ? value[0] : value;
  if (typeof raw !== "string" || raw.length === 0) return "/";

  // Must be an absolute path on this origin, and must not open with a second
  // separator of either kind — `//host` and `/\host` are both protocol-relative.
  if (raw[0] !== "/" || raw[1] === "/" || raw[1] === "\\") return "/";
  if (UNSAFE_NEXT_CHARS.test(raw)) return "/";

  // Confirm against the URL parser rather than trusting the string checks alone.
  try {
    const base = "https://pheweb.invalid";
    const resolved = new URL(raw, base);
    if (resolved.origin !== base) return "/";

    // The input guard above is not enough on its own. `new URL()` normalizes
    // away `.` and `..` segments, and that normalization can SYNTHESIZE the
    // very prefix the guard just rejected: `/.//evil.com` and `/a/..//evil.com`
    // both normalize to a pathname of `//evil.com`, which a browser resolves as
    // protocol-relative and follows off-origin. `resolved.origin` cannot catch
    // it, because the off-origin hop happens when the RETURNED string is
    // resolved again by the browser, not when `raw` is resolved here. So the
    // output gets the same double-separator test as the input.
    const path = `${resolved.pathname}${resolved.search}${resolved.hash}`;
    if (path[0] !== "/" || path[1] === "/" || path[1] === "\\") return "/";
    return path;
  } catch {
    return "/";
  }
}
