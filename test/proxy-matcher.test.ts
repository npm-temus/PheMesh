import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The request matcher is a regex, and because PheWeb URLs carry user-controlled
 * identifiers that may contain dots (such as `/gene/foo.json`), the matcher
 * must never exempt paths by file extension.
 *
 * These cases regression-test the explicit allowlist boundary.
 */

const testDir = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(testDir, "..");

/**
 * Read the matcher out of the source rather than importing it. Next requires
 * `config.matcher` to be a statically analysable literal, so the source text is
 * the artifact Next actually compiles.
 */
function readMatcher(): string {
  const source = readFileSync(path.join(projectRoot, "src/proxy.ts"), "utf8");
  const matchers = [...source.matchAll(/^\s*['"](\/\(\(\?!.*)['"],$/gm)].map((m) => m[1]);
  expect(matchers, "proxy.ts must declare exactly one matcher").toHaveLength(1);
  // The captured text is still source-escaped (`\\.` for a literal dot). Decode
  // it the way the JS parser would, so the test exercises the pattern Next runs
  // rather than one backslash-level off from it.
  return JSON.parse(`"${matchers[0]}"`) as string;
}

const MATCHER = readMatcher();

/** Whether the proxy inspects this path. */
function isInspected(pathname: string): boolean {
  return new RegExp(`^${MATCHER}$`).test(pathname);
}

const INSPECTED = [
  // Ordinary pages.
  "/",
  "/phenotypes",
  "/top-hits",
  "/about",
  // Dot-shaped PheWeb identifiers: must never match an extension-based bypass.
  "/pheno/250.11/eur",
  "/variant/1-15004-C-.",
  "/variant/chr1:15004:C:T",
  "/region/T2D/chr1:1-200000",
  "/region/T2D/gene/BRCA1",
  // A user-controlled segment that merely ends in an asset extension is data,
  // not a static file.
  "/gene/foo.json",
  "/gene/BRCA1.css",
  "/pheno/T2D.json",
  "/pheno/T2D/eas.json",
  "/variant/1:15004:C:T.map",
  "/top-hits.txt",
  "/phenotypes.json",
  // Every data route.
  "/api/search/autocomplete",
  "/api/region/association",
  "/api/region/context",
  "/api/region/ld",
  "/api/variant/links",
  "/api/visualizations/region/export",
  "/api/visualizations/phewas/export",
  "/api/visualizations/phenotype/export",
  // Near-misses on the allowlist entries must not slip through.
  "/api/healthz",
  "/api/health/foo",
  "/favicon.ico/foo",
  "/icon.svg/foo",
  "/nested/favicon.ico",
  "/nested/icon.svg",
];

const OPEN = [
  "/api/health",
  "/api/health/",
  "/favicon.ico",
  "/favicon.ico/",
  "/icon.svg",
  "/icon.svg/",
  // Next's own asset routes — verified against the requests a real page load
  // makes, including webpack hot-update files in dev.
  "/_next/static/chunks/app/layout.js",
  "/_next/static/css/app/layout.css",
  "/_next/static/media/22a5144ee8d83bca-s.p.woff2",
  "/_next/static/webpack/webpack.f193ec0b0325f4ea.hot-update.js",
  "/_next/image",
];

describe("proxy request matcher", () => {
  it("inspects every application path before applying routing policy", () => {
    for (const pathname of INSPECTED) {
      expect(isInspected(pathname), `${pathname} must be inspected`).toBe(true);
    }
  });

  it("skips only Next asset routes, icons, and the health endpoint", () => {
    for (const pathname of OPEN) {
      expect(isInspected(pathname), `${pathname} must be skipped`).toBe(false);
    }
  });

  it("does not exempt paths by file extension", () => {
    // Guards the specific regression: an extension list re-entering the matcher.
    for (const extension of [
      "ico", "svg", "png", "jpg", "jpeg", "gif", "webp", "avif", "css", "js",
      "map", "txt", "xml", "json", "woff", "woff2", "ttf", "otf", "eot",
    ]) {
      expect(
        isInspected(`/gene/SOMEGENE.${extension}`),
        `a gene segment ending in .${extension} must still be inspected`,
      ).toBe(true);
    }
  });
});
