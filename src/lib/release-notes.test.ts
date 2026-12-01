import { describe, expect, it } from "vitest";
import {
  formatProblems,
  formatReleaseDate,
  inlineText,
  parseReleaseNotes,
  type Inline,
} from "./release-notes";

/** Lines joined the way a file is, so a failing line number can be counted by eye. */
const doc = (...lines: string[]) => lines.join("\n");

/** Every problem as `line: message`, for assertions that care about both. */
const problemsOf = (source: string) => parseReleaseNotes(source).problems.map(({ line, message }) => `${line}: ${message}`);

const VALID = doc(
  "## v1.1 - 2026-11-02",
  "- Second release, first note.",
  "- Second release, second note.",
  "",
  "## v1.0 - 2026-07-29",
  "- First release.",
);

describe("parseReleaseNotes: a valid file", () => {
  it("returns the releases in file order, with their dates and notes as plain text", () => {
    const { releases, notices, problems } = parseReleaseNotes(VALID);

    expect(problems).toEqual([]);
    expect(notices).toEqual([]);
    expect(releases.map(({ version, date, notes }) => [version, date, notes.map(inlineText)])).toEqual([
      ["v1.1", "2026-11-02", ["Second release, first note.", "Second release, second note."]],
      ["v1.0", "2026-07-29", ["First release."]],
    ]);
  });

  it("joins a wrapped note onto one line with a single space", () => {
    const { releases, problems } = parseReleaseNotes(
      doc("## v1.0 - 2026-07-29", "- A long note that", "  wraps onto a second", "\t and a third line.", "- Next."),
    );

    expect(problems).toEqual([]);
    expect(releases[0].notes.map(inlineText)).toEqual(["A long note that wraps onto a second and a third line.", "Next."]);
  });

  it("accepts * bullets, an en or em dash in the heading, CRLF line endings and a byte-order mark", () => {
    const source = "\uFEFF## v2.0 \u2013 2026-08-01\r\n* Star bullet.\r\n\r\n## v1.0 \u2014 2026-07-29\r\n- Dash bullet.\r\n";
    const { releases, problems } = parseReleaseNotes(source);

    expect(problems).toEqual([]);
    expect(releases.map(({ version, date }) => `${version} ${date}`)).toEqual(["v2.0 2026-08-01", "v1.0 2026-07-29"]);
  });

  it("ignores a title, a horizontal rule, blank lines and HTML comments, however many lines they span", () => {
    const { releases, notices, problems } = parseReleaseNotes(
      doc(
        "<!-- one line -->",
        "# Release notes",
        "<!--",
        "  ## v9.9 - 2099-01-01",
        "  - an example that must not become a release",
        "-->",
        "",
        "## v1.0 - 2026-07-29",
        "---",
        "- Real note. <!-- trailing comment -->",
      ),
    );

    expect(problems).toEqual([]);
    expect(notices).toEqual([]);
    expect(releases.map(({ version }) => version)).toEqual(["v1.0"]);
    expect(releases[0].notes.map(inlineText)).toEqual(["Real note."]);
  });

  it("keeps line numbers right after a multi-line comment", () => {
    // The stray line is physically line 6; the comment above it spans lines 1-4.
    expect(
      problemsOf(doc("<!--", "line", "line", "-->", "## v1.0 - 2026-07-29", "stray text", "- ok")),
    ).toEqual([expect.stringMatching(/^6: this line is not part of a note/)]);
  });

  it("keeps characters the notes use literally", () => {
    const { releases, problems } = parseReleaseNotes(
      doc("## v1.0 - 2026-07-29", "- Allele count ≥ 5 (A1/A2) at p < 5e-8; 30X coverage [see below].", "- Unmatched ) and ( are text."),
    );

    expect(problems).toEqual([]);
    expect(releases[0].notes.map(inlineText)).toEqual([
      "Allele count ≥ 5 (A1/A2) at p < 5e-8; 30X coverage [see below].",
      "Unmatched ) and ( are text.",
    ]);
  });
});

describe("parseReleaseNotes: inline formatting", () => {
  const note = (text: string): readonly Inline[] => parseReleaseNotes(doc("## v1.0 - 2026-07-29", `- ${text}`)).releases[0].notes[0];

  it("turns **bold**, `code` and [links](https://...) into tokens and leaves the rest as text", () => {
    expect(note("Use **MAF** or `af` per [the docs](https://example.org/a?b=1) now.")).toEqual([
      { type: "text", text: "Use " },
      { type: "strong", text: "MAF" },
      { type: "text", text: " or " },
      { type: "code", text: "af" },
      { type: "text", text: " per " },
      { type: "link", text: "the docs", href: "https://example.org/a?b=1" },
      { type: "text", text: " now." },
    ]);
  });

  it("keeps an address with balanced parentheses whole, instead of cutting it at the first )", () => {
    expect(note("See [the entry](https://en.wikipedia.org/wiki/Foo_(bar)) here.")).toEqual([
      { type: "text", text: "See " },
      { type: "link", text: "the entry", href: "https://en.wikipedia.org/wiki/Foo_(bar)" },
      { type: "text", text: " here." },
    ]);
  });

  it("allows http and mailto links, in any letter case", () => {
    expect(note("[a](http://example.org) [b](mailto:data@example.org) [c](HTTPS://EXAMPLE.ORG)")
      .filter((token) => token.type === "link")
      .map((token) => token.type === "link" && token.href)).toEqual([
      "http://example.org",
      "mailto:data@example.org",
      "HTTPS://EXAMPLE.ORG",
    ]);
  });

  it.each([
    ["javascript:alert(1)", "a script"],
    ["/about", "a site-relative path"],
    ["//evil.example", "a protocol-relative address"],
    ["ftp://example.org", "another scheme"],
    ["example.org", "a bare host"],
    ["", "an empty address"],
  ])("rejects the link target %s (%s) and keeps the words as text", (href) => {
    const { releases, problems } = parseReleaseNotes(doc("## v1.0 - 2026-07-29", `- See [the page](${href}) now.`));

    expect(problems).toEqual([{ line: 2, message: expect.stringContaining("must start with https://, http:// or mailto:") }]);
    // Never a link, so the bad address cannot reach the page.
    expect(releases[0].notes[0].some((token) => token.type === "link")).toBe(false);
    expect(inlineText(releases[0].notes[0])).toBe("See the page now.");
  });

  it.each([
    ["an unclosed bold", "Some **bold text"],
    ["an unclosed code span", "Some `code"],
    ["a link with no closing bracket", "See [the page](https://example.org"],
    ["a link whose address contains a space", "See [the page](https://example.org/a b)"],
  ])("flags %s on its own line", (_name, text) => {
    expect(problemsOf(doc("## v1.0 - 2026-07-29", "- fine", `- ${text}`))).toEqual([
      expect.stringMatching(/^3: formatting that is not closed or not well formed/),
    ]);
  });
});

describe("parseReleaseNotes: notices", () => {
  const ARCHIVE = "> Earlier results are at [the archive](https://archive.example.org).";

  it("reads a notice with its link, wherever it sits in the file", () => {
    for (const source of [
      doc(ARCHIVE, "", "## v1.0 - 2026-07-29", "- Note."),
      doc("## v1.0 - 2026-07-29", "- Note.", "", ARCHIVE),
    ]) {
      const { notices, releases, problems } = parseReleaseNotes(source);

      expect(problems).toEqual([]);
      expect(releases).toHaveLength(1);
      expect(notices.map(inlineText)).toEqual(["Earlier results are at the archive."]);
      expect(notices[0]).toContainEqual({ type: "link", text: "the archive", href: "https://archive.example.org" });
    }
  });

  it("joins consecutive quote lines into one notice and splits on a blank quote line", () => {
    const { notices } = parseReleaseNotes(doc("> First line", "> and its second.", ">", "> Another notice."));

    expect(notices.map(inlineText)).toEqual(["First line and its second.", "Another notice."]);
  });

  it("ends the release above it, so a bullet below a notice is reported, not misfiled", () => {
    expect(problemsOf(doc("## v1.0 - 2026-07-29", "- In v1.0.", "> A notice.", "- Not in v1.0."))).toEqual([
      expect.stringMatching(/^4: this bullet is not under a release/),
    ]);
  });
});

describe("parseReleaseNotes: what a maintainer can get wrong", () => {
  it("names the expected shape when a heading is not 'version - date'", () => {
    expect(problemsOf(doc("## PheWeb release v1.1 (2026-11-02)", "- note"))).toEqual([
      expect.stringMatching(/^1: a release heading must look like "## v1\.0 - 2026-07-29".*"## PheWeb release v1\.1 \(2026-11-02\)"/),
    ]);
  });

  it.each([
    ["2026-7-9", /^1: the date "2026-7-9" must be written YYYY-MM-DD/],
    ["29/07/2026", /^1: the date "29\/07\/2026" must be written YYYY-MM-DD/],
    ["2026-02-30", /^1: "2026-02-30" is not a real calendar day/],
    ["2026-13-01", /^1: "2026-13-01" is not a real calendar day/],
  ])("rejects the date %s", (date, expected) => {
    expect(problemsOf(doc(`## v1.0 - ${date}`, "- note"))).toEqual([expect.stringMatching(expected)]);
  });

  it("rejects a version with characters it cannot name", () => {
    expect(problemsOf(doc("## v1,0 - 2026-07-29", "- note"))).toEqual([
      expect.stringMatching(/^1: the version "v1,0" may only use letters, digits and/),
    ]);
  });

  it("reports a rejected heading once, not once per bullet under it", () => {
    expect(problemsOf(doc("## v1.0 - 2026-02-30", "- one", "- two", "  wrapped", "- three"))).toHaveLength(1);
  });

  it("reports a bullet before any heading, an empty bullet, a nested bullet and a sub-heading", () => {
    expect(problemsOf(doc("- orphan", "", "## v1.0 - 2026-07-29", "-", "- parent", "  - child", "### Data", "- ok"))).toEqual([
      expect.stringMatching(/^1: this bullet is not under a release/),
      expect.stringMatching(/^4: this bullet is empty/),
      expect.stringMatching(/^6: nested bullets are not supported/),
      expect.stringMatching(/^7: sub-headings are not supported/),
    ]);
  });

  it("says how to wrap a line when a continuation was not indented", () => {
    expect(problemsOf(doc("## v1.0 - 2026-07-29", "- A note that", "runs onto an unindented line."))).toEqual([
      expect.stringMatching(/^3: this line is not part of a note\. Start each note with "- ", and indent a wrapped line by two spaces: runs onto/),
    ]);
  });

  it("flags text indented under nothing, even a blank line away from its bullet", () => {
    expect(problemsOf(doc("## v1.0 - 2026-07-29", "- ok", "", "   floating"))).toEqual([
      expect.stringMatching(/^4: indented text must continue the bullet directly above it/),
    ]);
  });

  it("flags a comment that is never closed, at the line it opens", () => {
    expect(problemsOf(doc("## v1.0 - 2026-07-29", "- note", "<!-- forgot to close"))).toEqual([
      expect.stringMatching(/^3: this comment is never closed/),
    ]);
  });

  it("flags a release with no notes at its heading", () => {
    expect(problemsOf(doc("## v1.1 - 2026-11-02", "", "## v1.0 - 2026-07-29", "- note"))).toEqual([
      "1: v1.1 has no notes; add at least one \"- \" bullet",
    ]);
  });

  it("flags a repeated version at the second heading and says where the first is", () => {
    expect(problemsOf(doc("## v1.0 - 2026-07-29", "- a", "## v1.0 - 2026-01-01", "- b"))).toEqual([
      "3: v1.0 is already listed on line 1; give each release its own version",
    ]);
  });

  it("flags a release dated after the one above it, because the first entry is the current release", () => {
    expect(problemsOf(doc("## v1.0 - 2026-01-01", "- a", "## v1.1 - 2026-07-29", "- b"))).toEqual([
      "3: v1.1 is dated 2026-07-29, after v1.0 (2026-01-01) above it; list releases newest first",
    ]);
  });

  it("allows two releases on the same day: file order still says which is current", () => {
    expect(parseReleaseNotes(doc("## v1.0.1 - 2026-07-29", "- a", "## v1.0 - 2026-07-29", "- b")).problems).toEqual([]);
  });

  it("reports every problem, in line order, instead of stopping at the first", () => {
    const { problems } = parseReleaseNotes(doc("## v1.0 - 2026-01-01", "- a", "## v1.1 - 2026-07-29", "- b", "stray"));

    expect(problems.map(({ line }) => line)).toEqual([3, 5]);
  });

  it("still returns the valid parts when the file has problems", () => {
    const { releases, problems } = parseReleaseNotes(doc("## v1.0 - 2026-07-29", "- good", "stray", "- also good"));

    expect(problems).toHaveLength(1);
    expect(releases[0].notes.map(inlineText)).toEqual(["good", "also good"]);
  });

  it("never throws, whatever it is given", () => {
    for (const junk of ["", "\n\n", "\u0000\u0001", "##", "## ", ">", "- ", "`".repeat(50), "[".repeat(50), "a".repeat(100_000)]) {
      expect(() => parseReleaseNotes(junk), JSON.stringify(junk.slice(0, 20))).not.toThrow();
    }
  });

  it("returns no releases for an empty file; deciding that is an error is the caller's job", () => {
    expect(parseReleaseNotes("")).toEqual({ releases: [], notices: [], problems: [] });
  });
});

describe("formatProblems", () => {
  it("prefixes each problem with the file and line, so a CI log links straight to it", () => {
    expect(
      formatProblems(
        [
          { line: 3, message: "first" },
          { line: 9, message: "second" },
        ],
        "content/release-notes.md",
      ),
    ).toBe("content/release-notes.md:3: first\ncontent/release-notes.md:9: second");
  });
});

describe("formatReleaseDate", () => {
  it("writes the calendar day it was given, in English", () => {
    expect(formatReleaseDate("2026-07-29")).toBe("July 29, 2026");
    expect(formatReleaseDate("2025-09-12")).toBe("September 12, 2025");
  });

  it("does not drop a leading zero into the day, or move a year boundary", () => {
    // The two days a time-zone shift would corrupt: the first of a year and the first of a month.
    expect(formatReleaseDate("2026-01-01")).toBe("January 1, 2026");
    expect(formatReleaseDate("2025-04-10")).toBe("April 10, 2025");
    expect(formatReleaseDate("2025-12-31")).toBe("December 31, 2025");
  });
});
