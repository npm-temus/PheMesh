/**
 * The release notes shown on the home page: the format a maintainer edits, and
 * the parser that reads it.
 *
 * Dataset metadata chooses a Markdown file within its mounted data tree.
 * `content/release-notes.md` is a sample release-notes fixture for format
 * validation and is never automatically attached to a mounted dataset. This
 * parser handles the format without making claims about which cohort it describes.
 *
 * The first release in the file IS the current release, so there is no flag to
 * move when the next one is published.
 *
 * This module is the strict half of the contract and does no I/O: it returns
 * every problem it finds, with a line number, instead of guessing. The loader
 * (`release-notes-source.ts`) reads the file, and `release-notes-source.test.ts` fails
 * CI on any problem, so a typo is caught where the maintainer made it rather
 * than as a note that silently went missing from the page.
 */

/** One run of a note's text. Flat on purpose: bold, code and links do not nest. */
export type Inline =
  | { type: "text"; text: string }
  | { type: "strong"; text: string }
  | { type: "code"; text: string }
  | { type: "link"; text: string; href: string };

export interface ReleaseNote {
  /** As the maintainers name it, e.g. `v1.0`. */
  version: string;
  /** Release date as `YYYY-MM-DD`. */
  date: string;
  /** One entry per bullet. */
  notes: readonly (readonly Inline[])[];
}

export interface ReleaseNotesData {
  /** Newest first; the first entry is the current release. */
  releases: readonly ReleaseNote[];
  /** Standing notices, shown above the earlier releases (the archive pointer). */
  notices: readonly (readonly Inline[])[];
}

export interface Problem {
  /** 1-based line in the source file. */
  line: number;
  message: string;
}

export interface ParsedReleaseNotes extends ReleaseNotesData {
  /** Empty when the file is valid. Sorted by line. */
  problems: readonly Problem[];
}

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
] as const;

/**
 * `2026-07-29` -> `July 29, 2026`.
 *
 * Plain string work on purpose. A release date is a calendar day, not an
 * instant, and going through `Date` or `Intl` puts a time zone and a locale
 * between the stored value and the page: `2026-07-29` reads as "July 28" on a
 * server west of UTC, and a reader's locale can disagree with the server's.
 */
export function formatReleaseDate(isoDate: string): string {
  const [year, month, day] = isoDate.split("-").map(Number);
  return `${MONTHS[month - 1]} ${day}, ${year}`;
}

/** The text of a note with its formatting removed. */
export function inlineText(tokens: readonly Inline[]): string {
  return tokens.map((token) => token.text).join("");
}

/** `content/release-notes.md:14: message`, one per line, for a CI log. */
export function formatProblems(problems: readonly Problem[], file: string): string {
  return problems.map(({ line, message }) => `${file}:${line}: ${message}`).join("\n");
}

/**
 * Only addresses a reader can follow without surprises. Nothing here is
 * rendered as HTML (every token becomes a React element), so this is not the
 * only line of defence against `javascript:`; it is the one that turns a typo
 * into a CI failure instead of a dead link.
 */
const SAFE_HREF = /^(?:https?:\/\/\S+|mailto:\S+)$/i;

/** A real calendar day: `2026-02-30` passes the shape and fails the round trip. */
function isRealDay(date: string): boolean {
  const parsed = new Date(`${date}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
}

/**
 * `[text](address)`, `**bold**` or `` `code` ``. The address may hold one level
 * of balanced parentheses, so `.../Foo_(bar)` stays whole instead of being cut
 * at the first `)`.
 */
const INLINE = /\[([^\]\n]+)\]\(((?:[^()\s]|\([^()\s]*\))*)\)|\*\*([^*\n]+)\*\*|`([^`\n]+)`/g;

/** Text left over after the tokens above were taken out, yet still holding their syntax. */
const UNFINISHED_FORMATTING = /\]\(|\*\*|`/;

function parseInline(raw: string, line: number, problems: Problem[]): Inline[] {
  const tokens: Inline[] = [];
  let last = 0;

  const pushText = (text: string) => {
    if (text === "") return;
    if (UNFINISHED_FORMATTING.test(text)) {
      problems.push({
        line,
        message: `formatting that is not closed or not well formed near "${text.trim()}": write **bold**, \`code\` or [text](https://link)`,
      });
    }
    tokens.push({ type: "text", text });
  };

  for (const match of raw.matchAll(INLINE)) {
    pushText(raw.slice(last, match.index));
    const [whole, linkText, href, strong, code] = match;
    if (linkText !== undefined) {
      if (SAFE_HREF.test(href)) {
        tokens.push({ type: "link", text: linkText, href });
      } else {
        problems.push({
          line,
          message: `the link "${href}" must start with https://, http:// or mailto:`,
        });
        tokens.push({ type: "text", text: linkText });
      }
    } else if (strong !== undefined) {
      tokens.push({ type: "strong", text: strong });
    } else {
      tokens.push({ type: "code", text: code });
    }
    last = match.index + whole.length;
  }
  pushText(raw.slice(last));
  return tokens;
}

/** `## v1.0 - 2026-07-29` without the leading `##`. En and em dashes are accepted: they survive a paste from a word processor. */
function parseHeading(
  rest: string,
  line: number,
  problems: Problem[],
): { version: string; date: string } | null {
  const match = /^(\S+)\s+[-\u2013\u2014]\s+(\S+)$/.exec(rest.trim());
  if (!match) {
    problems.push({
      line,
      message: `a release heading must look like "## v1.0 - 2026-07-29" (version, a dash, then the date), but this is "## ${rest.trim()}"`,
    });
    return null;
  }

  const [, version, date] = match;
  let valid = true;
  if (!/^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(version)) {
    problems.push({
      line,
      message: `the version "${version}" may only use letters, digits and . _ + - (for example v1.0)`,
    });
    valid = false;
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    problems.push({
      line,
      message: `the date "${date}" must be written YYYY-MM-DD, for example 2026-07-29`,
    });
    valid = false;
  } else if (!isRealDay(date)) {
    problems.push({ line, message: `"${date}" is not a real calendar day` });
    valid = false;
  }
  return valid ? { version, date } : null;
}

/**
 * Parse the Markdown subset the notes use.
 *
 * Line-oriented and deliberately small: a `##` heading opens a release, `- `
 * lines are its notes (a two-space indent continues the previous note), and a
 * `> ` line is a notice. A `# ` title, `---` rules, blank lines and HTML
 * comments are ignored. Everything else is a problem, because the failure this
 * guards against is a note that vanishes without anyone noticing.
 *
 * Never throws. Valid parts are returned even when `problems` is not empty, so
 * a caller decides what to do with a half-valid file; the loader shows nothing.
 */
export function parseReleaseNotes(source: string): ParsedReleaseNotes {
  const problems: Problem[] = [];
  const releases: { version: string; date: string; notes: Inline[][] }[] = [];
  const headingLines: number[] = [];
  const notices: Inline[][] = [];

  // Comments are blanked, not removed, so every later line keeps its number.
  const blank = (comment: string) => comment.replace(/[^\n]/g, "");
  let text = source
    .replace(/^\uFEFF/, "")
    .replace(/<!--[\s\S]*?-->/g, blank);
  const unclosed = text.indexOf("<!--");
  if (unclosed !== -1) {
    problems.push({
      line: text.slice(0, unclosed).split("\n").length,
      message: "this comment is never closed; end it with -->",
    });
    // An HTML renderer hides everything after it, so do the same: one mistake, one problem.
    text = text.slice(0, unclosed) + blank(text.slice(unclosed));
  }

  let open: { notes: Inline[][] } | null = null;
  // Set after a rejected heading, so the bullets under it are not reported again.
  let skipping = false;
  let bullet: { line: number; text: string } | null = null;
  let quote: { line: number; text: string } | null = null;

  const flushBullet = () => {
    if (bullet && open) open.notes.push(parseInline(bullet.text, bullet.line, problems));
    bullet = null;
  };
  const flushQuote = () => {
    if (quote) notices.push(parseInline(quote.text, quote.line, problems));
    quote = null;
  };
  const flush = () => {
    flushBullet();
    flushQuote();
  };

  text.split("\n").forEach((rawLine, index) => {
    const line = index + 1;
    const content = rawLine.replace(/\s+$/, "");

    if (content === "" || /^#\s/.test(content) || /^([-*_])\1{2,}$/.test(content)) {
      flush();
      return;
    }

    const heading = /^##\s+(.*)$/.exec(content);
    if (heading) {
      flush();
      const parsed = parseHeading(heading[1], line, problems);
      if (parsed) {
        const release = { ...parsed, notes: [] as Inline[][] };
        releases.push(release);
        headingLines.push(line);
        open = release;
        skipping = false;
      } else {
        open = null;
        skipping = true;
      }
      return;
    }

    if (/^#{3,}\s/.test(content)) {
      flush();
      problems.push({
        line,
        message: "sub-headings are not supported; write each note as a bullet",
      });
      return;
    }

    const quoted = /^>\s?(.*)$/.exec(content);
    if (quoted) {
      // A notice sits between releases, so it ends the one above it.
      flushBullet();
      open = null;
      skipping = false;
      if (quoted[1].trim() === "") {
        flushQuote();
      } else {
        quote = quote
          ? { line: quote.line, text: `${quote.text} ${quoted[1].trim()}` }
          : { line, text: quoted[1].trim() };
      }
      return;
    }

    const item = /^[-*](?:\s+(.*))?$/.exec(content);
    if (item) {
      flush();
      if (!open) {
        if (!skipping) {
          problems.push({
            line,
            message: `this bullet is not under a release; start the release with a heading like "## v1.0 - 2026-07-29"`,
          });
        }
        return;
      }
      if ((item[1] ?? "").trim() === "") {
        problems.push({ line, message: "this bullet is empty" });
        return;
      }
      bullet = { line, text: item[1].trim() };
      return;
    }

    const indented = /^[ \t]+(\S.*)$/.exec(content);
    if (indented) {
      if (/^[-*]\s/.test(indented[1])) {
        problems.push({
          line,
          message: "nested bullets are not supported; write it as a bullet of its own",
        });
      } else if (bullet) {
        bullet.text += ` ${indented[1].trim()}`;
      } else if (!skipping) {
        problems.push({
          line,
          message: "indented text must continue the bullet directly above it",
        });
      }
      return;
    }

    flush();
    if (!skipping) {
      problems.push({
        line,
        message: `this line is not part of a note. Start each note with "- ", and indent a wrapped line by two spaces: ${content}`,
      });
    }
  });
  flush();

  const seen = new Map<string, number>();
  releases.forEach((release, position) => {
    const line = headingLines[position];
    if (release.notes.length === 0) {
      problems.push({ line, message: `${release.version} has no notes; add at least one "- " bullet` });
    }
    const firstLine = seen.get(release.version);
    if (firstLine === undefined) {
      seen.set(release.version, line);
    } else {
      problems.push({
        line,
        message: `${release.version} is already listed on line ${firstLine}; give each release its own version`,
      });
    }
    const above = releases[position - 1];
    if (above && release.date > above.date) {
      problems.push({
        line,
        message: `${release.version} is dated ${release.date}, after ${above.version} (${above.date}) above it; list releases newest first`,
      });
    }
  });

  problems.sort((a, b) => a.line - b.line);
  return { releases, notices, problems };
}
