import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { EvidenceHeader, EXPORT_NOTE, SINGLE_COHORT_EXPORT_NOTE } from "@/features/variant-page/evidence-header";
import type { Closest, Verdict } from "@/features/variant-page/verdict";

const verdictWith = (closest: Closest): Verdict => ({
  headline: "No phenotype passes its ancestry’s threshold",
  closest,
  rule: "Each ancestry is tested against its own Bonferroni threshold (0.05 ÷ phenotypes tested in it).",
  absent: null,
});

const sentence = () => screen.getByText(/^Closest:/, { selector: "p" });

describe("the nearest miss", () => {
  const base = { label: "Alpha trait", ancestry: "bangladesh", ancestryLabel: "Bangladesh", threshold: 1e-4 } as const;

  it("is stated with an equals sign before a number", () => {
    render(<EvidenceHeader verdict={verdictWith({ ...base, p: 0.03, atFloor: false })} exportItems={[]} />);
    expect(sentence()).toHaveTextContent(/^Closest: Alpha trait in Bangladesh, p = 3\.00 times 10 to the power of minus 2/);
  });

  it("is stated with a less-than sign before a bound, never as 'p = <'", () => {
    render(<EvidenceHeader verdict={verdictWith({ ...base, p: 0, atFloor: true })} exportItems={[]} />);
    expect(sentence()).toHaveTextContent(/^Closest: Alpha trait in Bangladesh, p less than 10 to the power of minus 308< 10−308/);
    expect(sentence().textContent).not.toMatch(/=\s*</);
    expect(sentence().textContent).not.toMatch(/floor/i);
  });

  it("omits 'in <cohort>' for a single-cohort nearest miss", () => {
    render(
      <EvidenceHeader
        verdict={verdictWith({ label: "Alpha trait", ancestry: "all", ancestryLabel: "Study cohort", p: 0.03, atFloor: false, threshold: 1e-4, singleCohort: true })}
        exportItems={[]}
        singleCohort
      />,
    );
    expect(sentence()).toHaveTextContent(/^Closest: Alpha trait, p = 3\.00 times 10 to the power of minus 2/);
    expect(sentence().textContent).not.toContain("Study cohort");
  });
});

describe("the export note", () => {
  const verdict: Verdict = {
    headline: "1 of 2 phenotypes are significant",
    closest: null,
    rule: "Bonferroni threshold: 0.05 ÷ 2 phenotypes tested (p < 2.50e−2).",
    absent: null,
  };

  it("uses the multi-ancestry export note by default and the single-cohort note when singleCohort is true", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<EvidenceHeader verdict={verdict} exportItems={[{ label: "Results · CSV", onSelect: () => {} }]} />);
    await user.click(screen.getByRole("button", { name: "Export" }));
    expect(screen.getByText(EXPORT_NOTE)).toBeInTheDocument();
    unmount();

    render(<EvidenceHeader verdict={verdict} exportItems={[{ label: "Results · CSV", onSelect: () => {} }]} singleCohort />);
    await user.click(screen.getByRole("button", { name: "Export" }));
    expect(screen.getByText(SINGLE_COHORT_EXPORT_NOTE)).toBeInTheDocument();
  });

  it("surfaces the ADD-CONDTL badge only when conditionalMainEffect is set", () => {
    const { unmount } = render(<EvidenceHeader verdict={verdict} exportItems={[]} />);
    expect(screen.queryByText("Conditional main effect · ADD-CONDTL")).toBeNull();
    unmount();

    render(<EvidenceHeader verdict={verdict} exportItems={[]} conditionalMainEffect />);
    expect(screen.getByText("Conditional main effect · ADD-CONDTL")).toBeInTheDocument();
  });
});
