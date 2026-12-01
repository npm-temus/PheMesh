import "server-only";

import fs from "node:fs";

import type { AncestryDeclaration } from "@/lib/ancestry";

import { NoValidReleaseError } from "./paths";

/**
 * `ancestries.json`, the optional file beside `pheno-list.json` that says how to
 * present the release's strata. The data names them (an `ancestry` on every
 * `pheno-list.json` entry); this file adds what a name cannot say.
 *
 *     {
 *       "ancestries": [
 *         { "id": "Trans", "label": "Trans-ethnic", "pooled": true, "color": "#9467bd" },
 *         { "id": "EUR", "color": "#2d5da1" }
 *       ]
 *     }
 *
 * `id` is the spelling the data uses (any spelling that slugs to it works).
 * `label`, `color` (`#rrggbb`) and `pooled` are optional, and a stratum the file
 * does not mention keeps working with the defaults. The order of the array is
 * the order the site lists the strata in, and it breaks ties between them.
 *
 * Strict on purpose, like the release-notes parser: an unknown key is almost
 * always a typo (`pool` for `pooled`), and a typo here silently changes what a
 * page claims about a result. A file that does not parse stops the release, the
 * way a bad `pheno-list.json` does, rather than serving the wrong claim.
 */

const FILE_KEYS = new Set(["ancestries"]);
const ENTRY_KEYS = new Set(["id", "label", "color", "pooled"]);
const COLOR = /^#[0-9a-fA-F]{6}$/;
const MAX_LABEL_LENGTH = 40;

function fail(message: string): never {
  throw new NoValidReleaseError(`PheWeb data is not readable: ancestries.json ${message}.`);
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Validate a parsed `ancestries.json`. */
export function parseAncestryDeclarations(value: unknown): AncestryDeclaration[] {
  if (!isRecord(value)) fail("must be an object with an \"ancestries\" array");
  for (const key of Object.keys(value)) {
    if (!FILE_KEYS.has(key)) fail(`has an unknown key ${JSON.stringify(key)}`);
  }
  const entries = value.ancestries;
  if (!Array.isArray(entries)) fail("must have an \"ancestries\" array");

  return entries.map((entry, index): AncestryDeclaration => {
    const where = `entry ${index + 1}`;
    if (!isRecord(entry)) fail(`${where} must be an object`);
    for (const key of Object.keys(entry)) {
      if (!ENTRY_KEYS.has(key)) fail(`${where} has an unknown key ${JSON.stringify(key)}`);
    }
    const { id, label, color, pooled } = entry;
    if (typeof id !== "string" || id.trim().length === 0) fail(`${where} needs a non-empty "id"`);
    if (label !== undefined && (typeof label !== "string" || label.trim().length === 0 || label.length > MAX_LABEL_LENGTH)) {
      fail(`${where} ("${id}") has a "label" that is not 1-${MAX_LABEL_LENGTH} characters of text`);
    }
    if (color !== undefined && (typeof color !== "string" || !COLOR.test(color))) {
      fail(`${where} ("${id}") has a "color" that is not #rrggbb`);
    }
    if (pooled !== undefined && typeof pooled !== "boolean") {
      fail(`${where} ("${id}") has a "pooled" that is not true or false`);
    }
    return {
      id: id.trim(),
      ...(label === undefined ? {} : { label: (label as string).trim() }),
      ...(color === undefined ? {} : { color: color as string }),
      ...(pooled === undefined ? {} : { pooled: pooled as boolean }),
    };
  });
}

/** The declarations at `file`, or null when there is no such file (the file is optional). */
export function readAncestryDeclarations(file: string): AncestryDeclaration[] | null {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    fail("cannot be read");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    fail("is not valid JSON");
  }
  return parseAncestryDeclarations(parsed);
}
