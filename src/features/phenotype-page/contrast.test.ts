import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CHROMOSOME_TONES, DENSITY_ALPHA_RANGE, SUMMARY_BIN_ALPHA, THRESHOLD_STYLES } from "@/features/phenotype-page/locus-plot";
import { SELECTED_ACCENT } from "@/features/phenotype-page/plot-marks";

/**
 * jsdom cannot compute colour contrast, so the page's automated accessibility
 * scan has to run with that rule off. This is the substitute, and the guard for
 * the failure a real-browser axe run found: small muted and "significant" text
 * on the pale highlight of the selected row, the active tile and a hovered row
 * or tile sat at 4.33-4.50:1, under the 4.5:1 AA minimum, though both text
 * colours are 4.83:1 on white.
 *
 * The two text colours have only ~0.3 of headroom, so the limit is the
 * BACKGROUND. The page uses the same tints as the variant page, which fixed the
 * same failure; its own contrast.test.ts is deliberately not imported.
 */

const lin = (c: number) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
const luminance = ([r, g, b]: readonly number[]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
const contrast = (a: readonly number[], b: readonly number[]) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const hex = (h: string) => [1, 3, 5].map((i) => Number.parseInt(h.slice(i, i + 2), 16));
const over = (fg: readonly number[], alpha: number, bg: readonly number[]) => fg.map((v, i) => v * alpha + bg[i] * (1 - alpha));

const WHITE = [255, 255, 255];
const BRAND = hex("#584199");
const FOREGROUND = hex("#2d2d2d");

/**
 * Text colours as a function of the surface they sit on, because a translucent
 * one (`text-foreground/70`) is composited over whatever is behind it, not
 * over white.
 */
const TEXT: Record<string, (surface: readonly number[]) => readonly number[]> = {
  "muted #6b7280 (text-muted-foreground)": () => hex("#6b7280"),
  "significant red #dc2626 (text-sig)": () => hex("#dc2626"),
  "secondary #4b5563": () => hex("#4b5563"),
  "link blue #2d5da1": () => hex("#2d5da1"),
  "brand purple #584199": () => BRAND,
  "foreground at 70%": (surface) => over(FOREGROUND, 0.7, surface),
};

const SURFACES: Record<string, readonly number[]> = {
  "white": WHITE,
  "page paper #fafbff": hex("#fafbff"),
  "active ancestry tile": hex("#f9f8fc"),
  "hover on a tile or a table row": hex("#f9f8fc"),
  "selected table row (brand purple at 3.5%)": over(BRAND, 0.035, WHITE),
  "inspector header and custom-range form": hex("#faf9fd"),
  "inspector footer": hex("#f8fafc"),
  "table header": hex("#f6f7f9"),
  "disabled ancestry tile": hex("#fafbfc"),
};

/** The tints this page began with, which are what the guard below keeps out. */
const RETIRED: Record<string, readonly number[]> = {
  "selected row, brand purple at 7%": over(BRAND, 0.07, WHITE),
  "active tile #f6f3fb": hex("#f6f3fb"),
  "hover #f7f6fb": hex("#f7f6fb"),
  "#f5f2fa": hex("#f5f2fa"),
  "#f6f4fb": hex("#f6f4fb"),
};

describe("the contrast maths", () => {
  it("matches the WCAG reference values", () => {
    expect(contrast([0, 0, 0], WHITE)).toBeCloseTo(21, 5);
    expect(contrast(hex("#767676"), WHITE)).toBeGreaterThanOrEqual(4.5); // the lightest grey that passes on white
    expect(contrast(hex("#777777"), WHITE)).toBeLessThan(4.5);
  });

  it("agrees with the figures axe measured in the browser for the tints that failed", () => {
    // #6b7280 on the old selected row = 4.34 and on the old active tile = 4.4; #dc2626 on the old selected row = 4.33.
    expect(contrast(hex("#6b7280"), RETIRED["selected row, brand purple at 7%"])).toBeCloseTo(4.34, 1);
    expect(contrast(hex("#6b7280"), RETIRED["active tile #f6f3fb"])).toBeCloseTo(4.4, 1);
    expect(contrast(hex("#dc2626"), RETIRED["selected row, brand purple at 7%"])).toBeCloseTo(4.33, 1);
    // ...and 4.49-4.50 for the hover tint, one hundredth short.
    expect(contrast(hex("#6b7280"), RETIRED["hover #f7f6fb"])).toBeCloseTo(4.5, 1);
  });

  it.each(Object.entries(RETIRED))("%s fails for muted or red text, so it must not come back", (_name, tint) => {
    const weakest = Math.min(contrast(hex("#6b7280"), tint), contrast(hex("#dc2626"), tint));
    expect(weakest).toBeLessThan(4.5);
  });
});

describe("small text on the page's surfaces", () => {
  for (const [surfaceName, surface] of Object.entries(SURFACES)) {
    for (const [textName, textColour] of Object.entries(TEXT)) {
      it(`${textName} on ${surfaceName} meets 4.5:1`, () => {
        expect(contrast(textColour(surface), surface)).toBeGreaterThanOrEqual(4.5);
      });
    }
  }

  it("keeps brand purple text readable on its own 8% tint, as on an active filter chip", () => {
    expect(contrast(BRAND, over(BRAND, 0.08, WHITE))).toBeGreaterThanOrEqual(4.5);
  });

  it.each([
    ["active MAF pill count text (#3f2c75)", "#3f2c75"],
    ["active MAF pill secondary count text (#4b5563)", "#4b5563"],
  ] as const)("%s meets 4.5:1 on the 8% brand tint", (_name, text) => {
    const activeChipSurface = over(BRAND, 0.08, WHITE);
    expect(contrast(hex(text), activeChipSurface)).toBeGreaterThanOrEqual(4.5);
  });

  it("explains why muted #6b7280 cannot be used for count text on active 8% brand pills", () => {
    expect(contrast(hex("#6b7280"), over(BRAND, 0.08, WHITE))).toBeLessThan(4.5);
  });

  it.each([
    ["rest state (#584199)", "#584199"],
    ["hover state (#4a3783)", "#4a3783"],
  ] as const)("the inspector's primary drill-down button meets 4.5:1 for white text in %s", (_name, background) => {
    expect(contrast(WHITE, hex(background))).toBeGreaterThanOrEqual(4.5);
  });

  it.each([
    ["stratum 1 teal (#0f766e)", "#0f766e"],
    ["stratum 2 sky (#0284c7)", "#0284c7"],
    ["stratum 3 amber (#b45309)", "#b45309"],
    ["stratum 4 plum (#701a75)", "#701a75"],
  ] as const)("QQ %s mark meets >= 3:1 (and >= 4:1 headroom) against white", (_name, color) => {
    const ratio = contrast(hex(color), WHITE);
    expect(ratio).toBeGreaterThanOrEqual(3);
    expect(ratio).toBeGreaterThanOrEqual(4);
  });

  it("keeps the QQ upstream cap dashed rule (#6b7280) at or above 3:1 against white", () => {
    expect(contrast(hex("#6b7280"), WHITE)).toBeGreaterThanOrEqual(3);
  });

  it.each([
    ["significance badge", "#b91c1c", "#fee2e2"],
    ["neutral badge", "#4b5563", "#f4f5f8"],
  ] as const)("the inspector's %s text meets 4.5:1", (_name, text, background) => {
    expect(contrast(hex(text), hex(background))).toBeGreaterThanOrEqual(4.5);
  });

  it("puts the line for translucent foreground text at 70%, where it holds on every tint", () => {
    expect(contrast(over(FOREGROUND, 0.6, WHITE), WHITE)).toBeLessThan(4.5); // 3.89:1 on white
    expect(contrast(over(FOREGROUND, 0.65, hex("#f9f8fc")), hex("#f9f8fc"))).toBeLessThan(4.5); // passes on white, fails on a tint
    expect(contrast(over(FOREGROUND, 0.7, hex("#f6f7f9")), hex("#f6f7f9"))).toBeGreaterThanOrEqual(4.5);
  });
});

describe("Manhattan plot WCAG 1.4.11 non-text contrast and visual parity", () => {
  const EVEN_BAND_TINT = over([30, 35, 60], 0.04, WHITE);
  const [oddTone, evenTone] = CHROMOSOME_TONES.map(hex);

  it("keeps solid odd and even chromosome tones well above WCAG 1.4.11 (3:1)", () => {
    expect(contrast(oddTone, WHITE)).toBeGreaterThanOrEqual(3);
    expect(contrast(evenTone, WHITE)).toBeGreaterThanOrEqual(3);
    expect(contrast(evenTone, EVEN_BAND_TINT)).toBeGreaterThanOrEqual(3);
  });

  it("keeps summary-bin alphas at or above 3:1 on white and even-band tint with balanced odd/even luminance", () => {
    const oddOnWhite = contrast(over(oddTone, SUMMARY_BIN_ALPHA[0], WHITE), WHITE);
    const evenOnTint = contrast(over(evenTone, SUMMARY_BIN_ALPHA[1], EVEN_BAND_TINT), EVEN_BAND_TINT);
    const evenOnWhite = contrast(over(evenTone, SUMMARY_BIN_ALPHA[1], WHITE), WHITE);
    expect(oddOnWhite).toBeGreaterThanOrEqual(3);
    expect(evenOnTint).toBeGreaterThanOrEqual(3);
    expect(evenOnWhite).toBeGreaterThanOrEqual(3);
    // Parity-balanced: odd and even summary layers stay within 1.25x contrast ratio of each other.
    expect(Math.max(oddOnWhite, evenOnTint) / Math.min(oddOnWhite, evenOnTint)).toBeLessThanOrEqual(1.25);
  });

  it("keeps density-layer minimum alphas at or above 3:1 for both odd and even chromosomes", () => {
    const oddMin = contrast(over(oddTone, DENSITY_ALPHA_RANGE[0][0], WHITE), WHITE);
    const evenMin = contrast(over(evenTone, DENSITY_ALPHA_RANGE[1][0], EVEN_BAND_TINT), EVEN_BAND_TINT);
    expect(oddMin).toBeGreaterThanOrEqual(3);
    expect(evenMin).toBeGreaterThanOrEqual(3);
  });

  it("keeps non-lead plotted dots (fillOpacity 0.78) at or above 3:1 on odd and even bands", () => {
    expect(contrast(over(oddTone, 0.78, WHITE), WHITE)).toBeGreaterThanOrEqual(3);
    expect(contrast(over(evenTone, 0.78, EVEN_BAND_TINT), EVEN_BAND_TINT)).toBeGreaterThanOrEqual(3);
  });

  it("keeps both threshold strokes >= 3:1 on white and even-band tint, and their badge text >= 4.5:1", () => {
    const badgeSurfaceOnEven = over(WHITE, 0.94, EVEN_BAND_TINT);
    for (const style of [THRESHOLD_STYLES.genomeWide, THRESHOLD_STYLES.candidate]) {
      expect(contrast(hex(style.stroke), WHITE)).toBeGreaterThanOrEqual(3);
      expect(contrast(hex(style.stroke), EVEN_BAND_TINT)).toBeGreaterThanOrEqual(3);
      expect(contrast(hex(style.badgeFill), WHITE)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(hex(style.badgeFill), badgeSurfaceOnEven)).toBeGreaterThanOrEqual(4.5);
    }
    expect(THRESHOLD_STYLES.genomeWide.strokeDasharray).not.toBe(THRESHOLD_STYLES.candidate.strokeDasharray);
  });

  it("keeps the brand purple selection mark >= 4.5:1 on white and even-band tint", () => {
    expect(contrast(hex(SELECTED_ACCENT), WHITE)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(hex(SELECTED_ACCENT), EVEN_BAND_TINT)).toBeGreaterThanOrEqual(4.5);
  });
});

/** Source with its comments removed, so a comment that names a bad tint is not taken for using one. */
const stripComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");

/** Every non-test component of the phenotype page, comments stripped. Read from disk, so a new file is scanned without a change here. */
function pageSources(): { file: string; code: string }[] {
  // jsdom gives `import.meta.url` an http scheme, so the directory comes from dirname, or from the repo root vitest runs in.
  const dir = import.meta.dirname ?? join(process.cwd(), "src/features/phenotype-page");
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".tsx") && !file.includes(".test."))
    .sort()
    .map((file) => ({ file, code: stripComments(readFileSync(join(dir, file), "utf8")) }));
}

/** text-foreground/40 to /65, and any bracketed opacity, which this scan cannot read. */
const FAINT = /text-foreground\/(?:\[|(?:0?\d|[1-5]\d|6[0-5])(?!\d))/;

describe("the page's source", () => {
  it("is actually being read", () => {
    const files = pageSources().map((source) => source.file);
    expect(files).toEqual(expect.arrayContaining(["loci-table.tsx", "ancestry-tiles.tsx", "about-section.tsx", "details-strip.tsx", "tile-pending.tsx"]));
  });

  it("strips comments but not the code around them", () => {
    expect(stripComments("a /* bg-[#f6f3fb] */ b\n// text-foreground/50\nc // bg-[#f7f6fb]")).not.toMatch(/f6f3fb|f7f6fb|foreground/);
    expect(stripComments('<a href="https://x.test" className="bg-[#f6f3fb]">')).toContain("bg-[#f6f3fb]");
  });

  it("flags the faint foregrounds it is meant to", () => {
    for (const bad of ["text-foreground/40", "text-foreground/5", "text-foreground/05", "text-foreground/55", "text-foreground/60", "text-foreground/65", "text-foreground/[.6]"]) {
      expect(FAINT.test(bad), bad).toBe(true);
    }
    for (const fine of ["text-foreground/70", "text-foreground/75", "text-foreground/100", "text-foreground", "text-foregroundish/60"]) {
      expect(FAINT.test(fine), fine).toBe(false);
    }
  });

  it.each(["#f6f3fb", "#f7f6fb", "#f5f2fa", "#f6f4fb", "bg-[#584199]/[.07]"])(
    "does not bring back %s, which measured under 4.5:1 with the muted or significant text colour",
    (known) => {
      const offenders = pageSources().filter(({ code }) => code.includes(known)).map(({ file }) => file);
      expect(offenders).toEqual([]);
    },
  );

  it("uses no foreground text so faint it fails on white or on a tint", () => {
    const offenders = pageSources().filter(({ code }) => FAINT.test(code)).map(({ file }) => file);
    expect(offenders).toEqual([]);
  });
});
