import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { formatProblems, inlineText, parseReleaseNotes } from "./release-notes";
import { loadReleaseNotes, readReleaseNotesFile } from "./release-notes-source";

/** Historical upstream notes, kept in the repository for archival format validation only. */
const RELEASE_NOTES_FILE = "content/release-notes.md";
const REPOSITORY_NOTES = path.join(process.cwd(), RELEASE_NOTES_FILE);

describe(RELEASE_NOTES_FILE, () => {
  /**
   * THE GATE. CI runs every test under src/, so a malformed edit to the notes
   * fails here with the file and line of each mistake instead of shipping as a
   * home page that quietly lost a release.
   */
  it("is valid, and CI says which line is not", async () => {
    const { releases, problems } = await readReleaseNotesFile(REPOSITORY_NOTES);

    expect(problems, `\n${formatProblems(problems, RELEASE_NOTES_FILE)}\n`).toEqual([]);
    expect(releases.length, "the file must list at least one release").toBeGreaterThan(0);
  });

  it("does not turn the example in its instructions into a release", async () => {
    const { releases } = await readReleaseNotesFile(REPOSITORY_NOTES);

    expect(releases.flatMap((release) => release.notes.map(inlineText))).not.toContain("First note.");
  });

  it("keeps the example in its instructions valid, so copying it works", async () => {
    const source = await readFile(REPOSITORY_NOTES, "utf8");
    const header = /<!--([\s\S]*?)-->/.exec(source)?.[1];
    expect(header, "the file should open with its instructions comment").toBeDefined();

    const example = /^## .+\n(?:- .*\n?)+/m.exec(header ?? "")?.[0];
    expect(example, "the instructions should include a '## version - date' block to copy").toBeDefined();

    const parsed = parseReleaseNotes(example ?? "");
    expect(parsed.problems).toEqual([]);
    expect(parsed.releases).toHaveLength(1);
  });
});

describe("loadReleaseNotes", () => {
  const scratch: string[] = [];

  afterEach(async () => {
    await Promise.all(scratch.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  /**
   * The path of `content/release-notes.md` in a throwaway project root, on the
   * real filesystem, holding `source` (or not there at all).
   */
  async function projectWith(source: string | null): Promise<string> {
    const root = await mkdtemp(path.join(tmpdir(), "release-notes-"));
    scratch.push(root);
    const file = path.join(root, RELEASE_NOTES_FILE);
    if (source !== null) {
      await mkdir(path.dirname(file));
      await writeFile(file, source, "utf8");
    }
    return file;
  }

  it("returns the real file's releases and notices, without the problems list", async () => {
    const loaded = await loadReleaseNotes(REPOSITORY_NOTES);

    expect(loaded.releases.length).toBeGreaterThan(0);
    expect(Object.keys(loaded).sort()).toEqual(["notices", "releases"]);
  });

  it("reads the file it is given", async () => {
    const file = await projectWith("## v7.7 - 2030-01-02\n- From the temp project.\n");

    const { releases } = await loadReleaseNotes(file);

    expect(releases.map(({ version }) => version)).toEqual(["v7.7"]);
  });

  it("shows nothing, and logs each line number, when the file has a mistake", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const file = await projectWith("## v1.0 - 2026-07-29\n- fine\nstray line\n");

    // Not a partial history: a missing release must not read as a complete one.
    await expect(loadReleaseNotes(file)).resolves.toEqual({ releases: [], notices: [] });
    expect(error).toHaveBeenCalledTimes(1);
    expect(String(error.mock.calls[0][0])).toContain(`${RELEASE_NOTES_FILE}:3: this line is not part of a note`);
  });

  it("shows nothing, and logs, when the file is missing", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const file = await projectWith(null);

    await expect(loadReleaseNotes(file)).resolves.toEqual({ releases: [], notices: [] });
    expect(error).toHaveBeenCalledWith(expect.stringContaining("could not read"), expect.objectContaining({ code: "ENOENT" }));
  });

  it("does not log when the file is fine", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});

    await loadReleaseNotes(REPOSITORY_NOTES);

    expect(error).not.toHaveBeenCalled();
  });
});
