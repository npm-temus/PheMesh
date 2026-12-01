import { describe, expect, it, vi } from "vitest";
import { phenotypeTitle } from "@/features/phenotype-page/title";
import { APP_TITLE } from "@/lib/constants";

const LABELS: Readonly<Record<string, string>> = {
  fan31_bmi: "Body Mass Index",
  "Type 2 diabetes": "Type 2 diabetes",
  "ratio:a/b": "cis-Acetyl ratio",
};
const labelFor = (trait: string) => LABELS[trait] ?? null;

describe("phenotypeTitle", () => {
  it("names the phenotype in the site's 'Page · Site' form", () => {
    expect(phenotypeTitle("fan31_bmi", labelFor)).toBe(`Body Mass Index · ${APP_TITLE}`);
  });

  it("looks the label up by the DECODED trait, since App Router params arrive percent-encoded", () => {
    const lookup = vi.fn(labelFor);
    expect(phenotypeTitle("Type 2 diabetes", lookup)).toBe(`Type 2 diabetes · ${APP_TITLE}`);
    expect(lookup).toHaveBeenCalledExactlyOnceWith("Type 2 diabetes");
    expect(phenotypeTitle("ratio:a/b", labelFor)).toBe(`cis-Acetyl ratio · ${APP_TITLE}`);
  });

  it("keeps the label's own casing: the hero's leading capital is CSS only", () => {
    expect(phenotypeTitle("ratio:a/b", labelFor).startsWith("cis-")).toBe(true);
  });

  it("falls back to the plain site title for a trait the release does not have, rather than echoing it", () => {
    expect(phenotypeTitle("not_a_trait", labelFor)).toBe(APP_TITLE);
    expect(phenotypeTitle("<script>alert(1)</script>", labelFor)).toBe(APP_TITLE);
    expect(phenotypeTitle("", labelFor)).toBe(APP_TITLE);
  });

  it("treats an empty, blank or missing label as unknown, so the title never starts with a separator", () => {
    expect(phenotypeTitle("fan31_bmi", () => "")).toBe(APP_TITLE);
    expect(phenotypeTitle("fan31_bmi", () => "   ")).toBe(APP_TITLE);
    expect(phenotypeTitle("fan31_bmi", () => null)).toBe(APP_TITLE);
    expect(phenotypeTitle("fan31_bmi", () => undefined)).toBe(APP_TITLE);
  });

  it("writes the site name once, so a Next title template cannot be needed", () => {
    const title = phenotypeTitle("fan31_bmi", labelFor);
    expect(title.split(APP_TITLE)).toHaveLength(2);
  });

  it("passes literal percent escapes through unchanged rather than decoding identities twice", () => {
    const lookup = vi.fn(labelFor);
    expect(phenotypeTitle("fan31_bmi%", lookup)).toBe(APP_TITLE);
    expect(phenotypeTitle("%", lookup)).toBe(APP_TITLE);
    expect(lookup).toHaveBeenCalledWith("fan31_bmi%");
    expect(phenotypeTitle("literal%2Fname", (id) => id)).toBe(`literal%2Fname · ${APP_TITLE}`);
  });
});
