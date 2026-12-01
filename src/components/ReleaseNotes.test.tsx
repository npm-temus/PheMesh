import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import ReleaseNotes from "./ReleaseNotes";
import { formatReleaseDate, parseReleaseNotes } from "@/lib/release-notes";

const FIXTURE = [
  "> Results for earlier releases (v0.9) can be found at [the archive](https://archive.example.org).",
  "",
  "## v1.1 - 2026-11-02",
  "- Added **phenotypes** and renamed `MAF` to `AAF`.",
  "- See [the docs](https://example.org/docs) or [email us](mailto:data@example.org).",
  "",
  "## v1.0 - 2026-07-29",
  "- First.",
  "- Second.",
  "",
  "## v0.9 - 2026-01-16",
  "- Third.",
].join("\n");

/** What the home page hands the component: the parsed file, minus its problem list. */
function notes(source = FIXTURE) {
  const { problems, ...data } = parseReleaseNotes(source);
  expect(problems).toEqual([]);
  return data;
}

describe("ReleaseNotes", () => {
  it("shows the newest release first and marks it, and only it, as the current one", () => {
    render(<ReleaseNotes {...notes()} />);

    expect(screen.getByRole("heading", { level: 2, name: "Release notes" })).toBeInTheDocument();
    const heading = screen.getByRole("heading", { level: 3, name: "PheWeb release v1.1" });
    const badges = screen.getAllByText("Current release");
    expect(badges).toHaveLength(1);
    // The badge sits in the same header as the newest release's name.
    expect(heading.parentElement).toContainElement(badges[0]);
  });

  it("lists every earlier release under 'Previous releases', newest first", () => {
    render(<ReleaseNotes {...notes()} />);

    const label = screen.getByRole("heading", { level: 3, name: "Previous releases" });
    const earlier = screen.getAllByRole("heading", { level: 4 });
    expect(earlier.map((heading) => heading.textContent)).toEqual(["PheWeb release v1.0", "PheWeb release v0.9"]);
    // In reading order the label comes first, so the outline nests the h4s under it.
    expect(label.compareDocumentPosition(earlier[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("renders every note as a list item and every date as a machine-readable <time>", () => {
    const { container } = render(<ReleaseNotes {...notes()} />);

    expect(screen.getAllByRole("listitem")).toHaveLength(5);
    expect([...container.querySelectorAll("time")].map((time) => [time.getAttribute("datetime"), time.textContent])).toEqual(
      ["2026-11-02", "2026-07-29", "2026-01-16"].map((date) => [date, formatReleaseDate(date)]),
    );
  });

  it("renders bold and code as elements, never as their Markdown characters", () => {
    const { container } = render(<ReleaseNotes {...notes()} />);

    expect(container.querySelector("strong")).toHaveTextContent("phenotypes");
    expect([...container.querySelectorAll("code")].map((code) => code.textContent)).toEqual(["MAF", "AAF"]);
    expect(container).not.toHaveTextContent("**");
    expect(container).not.toHaveTextContent("`");
  });

  it("opens a web link in a new tab and says so, but leaves a mail link in place", () => {
    render(<ReleaseNotes {...notes()} />);

    const web = screen.getByRole("link", { name: "the docs (opens in a new tab)" });
    expect(web).toHaveAttribute("href", "https://example.org/docs");
    expect(web).toHaveAttribute("target", "_blank");
    expect(web.getAttribute("rel")).toContain("noreferrer");

    const mail = screen.getByRole("link", { name: "email us" });
    expect(mail).toHaveAttribute("href", "mailto:data@example.org");
    expect(mail).not.toHaveAttribute("target");
  });

  it("shows the archive notice above the earlier releases, with its link", () => {
    render(<ReleaseNotes {...notes()} />);

    const notice = screen.getByText(/Results for earlier releases \(v0\.9\)/);
    const link = within(notice).getByRole("link", { name: "the archive (opens in a new tab)" });
    expect(link).toHaveAttribute("href", "https://archive.example.org");
    const firstEarlier = screen.getAllByRole("heading", { level: 4 })[0];
    expect(notice.compareDocumentPosition(firstEarlier) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("has no 'Previous releases' block when there is one release and no notice", () => {
    render(<ReleaseNotes {...notes("## v1.0 - 2026-07-29\n- Only.")} />);

    expect(screen.getByRole("heading", { level: 3, name: "PheWeb release v1.0" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Previous releases" })).not.toBeInTheDocument();
  });

  it("still shows a notice when no earlier release is listed", () => {
    render(<ReleaseNotes {...notes("> Results are archived.\n\n## v1.0 - 2026-07-29\n- Only.")} />);

    expect(screen.getByRole("heading", { level: 3, name: "Previous releases" })).toBeInTheDocument();
    expect(screen.getByText("Results are archived.")).toBeInTheDocument();
  });

  it("renders nothing at all when there are no releases, not a heading over an empty panel", () => {
    const { container } = render(<ReleaseNotes releases={[]} notices={[]} />);

    expect(container).toBeEmptyDOMElement();
  });

  it("shows markup in a note as text: nothing a maintainer writes is injected as HTML", () => {
    const { container } = render(
      <ReleaseNotes {...notes("## v1.0 - 2026-07-29\n- <img src=x onerror=alert(1)> and <b>bold</b>")} />,
    );

    expect(container.querySelector("img, b, script")).toBeNull();
    expect(screen.getByText("<img src=x onerror=alert(1)> and <b>bold</b>")).toBeInTheDocument();
  });
});

/**
 * jsdom cannot compute colour contrast, so the pairs this component relies on
 * are checked here, as the contrast tests under src/features do for their pages.
 * The tint behind the current release carries small muted text (the date), and
 * the design's pale tints (#f6f3fb, #f7f6fb, brand at 7%) measured 4.3-4.5:1
 * against it, below the 4.5:1 AA minimum.
 */
describe("ReleaseNotes colours", () => {
  const lin = (c: number) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  const luminance = ([r, g, b]: readonly number[]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  const contrast = (a: readonly number[], b: readonly number[]) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  const hex = (h: string) => [1, 3, 5].map((i) => Number.parseInt(h.slice(i, i + 2), 16));
  const over = (fg: readonly number[], alpha: number, bg: readonly number[]) => fg.map((v, i) => v * alpha + bg[i] * (1 - alpha));

  const WHITE = [255, 255, 255];
  const CURRENT_CARD = hex("#f9f8fc");
  /** The body background: the "Previous releases" label and the notice sit directly on it. */
  const PAGE = hex("#fafbff");
  const FOREGROUND = hex("#2d2d2d");

  it.each([
    ["muted date on the current card", hex("#6b7280"), CURRENT_CARD],
    ["muted date on an earlier card", hex("#6b7280"), WHITE],
    ["muted 'Previous releases' label on the page background", hex("#6b7280"), PAGE],
    ["notice text (foreground at 70%) on the page background", over(FOREGROUND, 0.7, PAGE), PAGE],
    ["note text on the current card", FOREGROUND, CURRENT_CARD],
    ["link in the notice, on the page background", hex("#2d5da1"), PAGE],
    ["link on the current card", hex("#2d5da1"), CURRENT_CARD],
    ["link on an earlier card", hex("#2d5da1"), WHITE],
    ["brand version number on the current card", hex("#584199"), CURRENT_CARD],
    ["white on the brand badge", WHITE, hex("#584199")],
    ["code chip text on the current card", FOREGROUND, over(FOREGROUND, 0.06, CURRENT_CARD)],
  ])("%s meets 4.5:1", (_name, text, background) => {
    expect(contrast(text, background)).toBeGreaterThanOrEqual(4.5);
  });

  it("does not use a tint the design file ships that fails against muted text", () => {
    const source = readFileSync(join(process.cwd(), "src/components/ReleaseNotes.tsx"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");

    for (const known of ["#f6f3fb", "#f7f6fb", "#f5f2fa", "#f6f4fb", "bg-[#584199]/[.07]", "bg-[#584199]/[.08]"]) {
      expect(source, `${known} is under 4.5:1 with the muted text colour`).not.toContain(known);
    }
  });
});
