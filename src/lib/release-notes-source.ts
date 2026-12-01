import "server-only";

import { readFile } from "node:fs/promises";
import type { Dataset } from "@/lib/datasets";
import { localDatasetFile } from "@/lib/pheweb/local-dataset";
import {
  formatProblems,
  parseReleaseNotes,
  type ParsedReleaseNotes,
  type ReleaseNotesData,
} from "@/lib/release-notes";

/**
 * The file, parsed, with every problem it has. The loader below hides a file
 * that has any; `release-notes-source.test.ts` calls this directly so CI fails on the
 * same input with the same line numbers.
 *
 * Dataset notes travel with the mounted data tree rather than the application
 * image, so the read is excluded from tracing.
 */
export async function readReleaseNotesFile(file: string): Promise<ParsedReleaseNotes> {
  // Dataset-specific notes are mounted at runtime, never bundled.
  const source = await readFile(/* turbopackIgnore: true */ file, "utf8");
  return parseReleaseNotes(source);
}

/**
 * What the home page renders. A bad or missing file is a content mistake, and
 * it must not take the front page down with it: log the line numbers and show
 * nothing, rather than a partial history that reads as complete. The sections
 * that matter more than this one never depend on it.
 *
 * This is a safety net, not the gate. CI flags a malformed edit
 * (`release-notes-source.test.ts`); whether that stops it shipping depends on
 * deploys being gated on CI, which .github/workflows/ci.yml says must be done.
 */
export async function loadReleaseNotes(file: string): Promise<ReleaseNotesData> {
  try {
    const { releases, notices, problems } = await readReleaseNotesFile(file);
    if (problems.length === 0) return { releases, notices };
    console.error(
      `[release-notes] ${file} has errors, so the release notes are not shown:\n${formatProblems(problems, file)}`,
    );
  } catch (error) {
    console.error(`[release-notes] could not read ${file}, so the release notes are not shown:`, error);
  }
  return { releases: [], notices: [] };
}

/** Never attach the repository's sample release-notes fixture to an unrelated mount. */
export async function loadDatasetReleaseNotes(dataset: Dataset): Promise<ReleaseNotesData> {
  if (dataset.source !== "local" || !dataset.releaseNotesFile) return { releases: [], notices: [] };
  return loadReleaseNotes(localDatasetFile(dataset.releaseNotesFile));
}
