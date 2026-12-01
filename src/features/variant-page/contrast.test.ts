import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SIG_ON_TINT } from "@/features/variant-page/controls";

/**
 * jsdom cannot compute colour contrast, so the page's automated accessibility scan
 * runs with that rule off. This is the substitute for the failures that were found
 * by running axe in a real browser: small muted and "significant" text on the pale
 * highlight of a selected row, and the significant red on its own cell tint.
 *
 * The two text colours have only ~0.3 of headroom on white, so the limit is the BACKGROUND.
 */

const lin = (c: number) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const luminance = ([r, g, b]: readonly number[]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
const contrast = (a: readonly number[], b: readonly number[]) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const hex = (h: string) => [1, 3, 5].map((i) => Number.parseInt(h.slice(i, i + 2), 16));
const over = (fg: readonly number[], alpha: number, bg: readonly number[]) => fg.map((v, i) => v * alpha + bg[i] * (1 - alpha));
/** Browsers composite into 8-bit channels, and axe measures what they painted, so a pale tint must be rounded the same way. */
const painted = (fg: readonly number[], alpha: number, bg: readonly number[]) => over(fg, alpha, bg).map(Math.round);
/** The colour a Tailwind arbitrary class names: "text-[#d02020]" -> [208, 32, 32]. */
const colourOf = (utility: string) => hex(/#[0-9a-f]{6}/i.exec(utility)![0]);

const WHITE = [255, 255, 255];
const BRAND = hex("#584199");
const SIG = hex("#dc2626");
/** `text-muted-foreground` and `text-sig` (the significant p-value red): the two weakest text colours used on tints. */
const TEXT = { "muted #6b7280": hex("#6b7280"), "significant red #dc2626": SIG };

const SELECTED_ROW = painted(BRAND, 0.035, WHITE);
const SURFACES: Record<string, readonly number[]> = {
  "white": WHITE,
  "hover on a row, a header or an option": hex("#f9f8fc"),
  "sorted ancestry header": hex("#f9f8fc"),
  "selected table row (brand purple at 3.5%)": SELECTED_ROW,
  "'Significant only' pressed (brand purple at 3.5%)": over(BRAND, 0.035, WHITE),
  "mobile result cell": hex("#f8f9fb"),
  "inspector header": hex("#faf9fd"),
};

describe("small text on the page's tinted surfaces", () => {
  for (const [surface, background] of Object.entries(SURFACES)) {
    for (const [name, colour] of Object.entries(TEXT)) {
      it(`${name} on ${surface} meets 4.5:1`, () => {
        expect(contrast(colour, background)).toBeGreaterThanOrEqual(4.5);
      });
    }
  }

  it("agrees with the figure axe measured for the colours that failed", () => {
    // axe, in a real browser: #6b7280 on the first selected-row tint (7%) = 4.34.
    expect(contrast(hex("#6b7280"), over(BRAND, 0.07, WHITE))).toBeCloseTo(4.34, 1);
    expect(contrast(SIG, over(BRAND, 0.07, WHITE))).toBeCloseTo(4.33, 1);
    // And the flat significant tint, found in the redesign: --sig on its own red tint, then stacked on a selected row.
    expect(contrast(SIG, painted(SIG, 0.045, WHITE))).toBeCloseTo(4.49, 1);
    expect(contrast(SIG, painted(SIG, 0.045, SELECTED_ROW))).toBeCloseTo(4.27, 1);
  });

  it("does not bring back a highlight that is dark enough to fail", () => {
    const dir = join(process.cwd(), "src/features/variant-page");
    const sources = readdirSync(dir).filter((f) => (f.endsWith(".tsx") || f.endsWith(".ts")) && !f.includes(".test."));
    const code = sources.map((f) => readFileSync(join(dir, f), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")).join("\n");
    for (const known of ["#f6f3fb", "#f7f6fb", "#f5f2fa", "#f6f4fb", "#f4f0fb", "bg-[#584199]/[.07]"]) {
      expect(code, `${known} measured under 4.5:1 with the muted or significant text colour`).not.toContain(known);
    }
  });

  it("uses no foreground text so faint it fails on white", () => {
    // text-foreground/60 is #818181: 3.89:1 on white, found by axe on the route-failure code. That card is now
    // shared from src/components/associations, so that directory is read too; both use the muted token (4.83:1).
    const code = ["src/features/variant-page", "src/components/associations"].flatMap((relative) => {
      const dir = join(process.cwd(), relative);
      return readdirSync(dir).filter((f) => f.endsWith(".tsx") && !f.includes(".test."))
        .map((f) => readFileSync(join(dir, f), "utf8"));
    }).join("\n");
    expect(contrast(over(hex("#2d2d2d"), 0.6, WHITE), WHITE)).toBeLessThan(4.5); // the premise
    expect(contrast(over(hex("#2d2d2d"), 0.7, WHITE), WHITE)).toBeGreaterThanOrEqual(4.5); // what is allowed
    for (const faint of ["text-foreground/60", "text-foreground/55", "text-foreground/50", "text-foreground/40"]) {
      expect(code, `${faint} is under 4.5:1 on white`).not.toContain(faint);
    }
  });
});

describe("text in a significant cell, which sits on a red tint", () => {
  // The cell tint is rgba(220,38,38,.045). It lies over white, over the selected row's purple tint, or over a hovered row.
  const CELLS: Record<string, readonly number[]> = {
    "a significant cell": painted(SIG, 0.045, WHITE),
    "a significant cell in the selected row": painted(SIG, 0.045, SELECTED_ROW),
    "a significant cell in a hovered row": painted(SIG, 0.045, hex("#f9f8fc")),
  };

  for (const [cell, background] of Object.entries(CELLS)) {
    it(`the significant p-value colour meets 4.5:1 on ${cell}`, () => {
      expect(contrast(colourOf(SIG_ON_TINT), background)).toBeGreaterThanOrEqual(4.5);
    });
    it(`the beta label (#4b5563) meets 4.5:1 on ${cell}`, () => {
      expect(contrast(hex("#4b5563"), background)).toBeGreaterThanOrEqual(4.5);
    });
  }

  it("is the reason the page does not use the --sig token there", () => {
    // Premise: the token itself FAILS on the stacked tint. If it ever passes, SIG_ON_TINT is no longer needed.
    expect(contrast(SIG, CELLS["a significant cell in the selected row"])).toBeLessThan(4.5);
  });

  it("keeps the on-tint colour a shade of the same hue, so the page still reads as one red", () => {
    const [r, g, b] = colourOf(SIG_ON_TINT);
    expect(r).toBeGreaterThan(190);
    expect(Math.max(g, b)).toBeLessThan(60);
  });
});

describe("text on the hero", () => {
  const action = over(WHITE, 0.08, BRAND);
  it.each([
    ["white on the brand purple", WHITE, BRAND],
    ["the 'Variant' label, white at 85%", over(WHITE, 0.85, BRAND), BRAND],
    ["a fact's label (rsID, Nearest gene, Build), white at 78%", over(WHITE, 0.78, BRAND), BRAND],
    ["'by position' and '+N more', white at 78-85%", over(WHITE, 0.78, BRAND), BRAND],
    ["'No rsID on record', white at 85%", over(WHITE, 0.85, BRAND), BRAND],
    ["action buttons, white on white at 8%", WHITE, action],
  ] as const)("%s meets 4.5:1", (_name, fg, bg) => {
    // axe cannot evaluate these (the dotted background image), so they are computed here.
    expect(contrast(fg, bg)).toBeGreaterThanOrEqual(4.5);
  });
});

describe("text drawn on the canvas, which no DOM scan can see", () => {
  const band = over([30, 35, 60], 0.04, WHITE);
  it.each([
    ["axis tick labels on white", "#637086", WHITE],
    ["axis tick labels on an alternate category band", "#637086", band],
    ["lane titles on white", "#34303c", WHITE],
    ...["#dce9f4", "#f8e5d5", "#dcefdc", "#eadff2", "#f4e4e7", "#e8e5d8"].map(
      (tint) => [`category strip text on ${tint}`, "#374151", hex(tint)] as const,
    ),
  ] as const)("%s meets 4.5:1", (_name, fg, bg) => {
    expect(contrast(typeof fg === "string" ? hex(fg) : fg, bg)).toBeGreaterThanOrEqual(4.5);
  });
});
