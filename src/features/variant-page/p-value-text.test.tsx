import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import PValue from "@/components/PValue";
import { PValueText } from "@/features/variant-page/p-value-text";
import {
  formatPUnderflowText,
  formatPValueExponent,
  getPValueDisplayParts,
  P_VALUE_UNDERFLOW_EXPONENT,
  TYPOGRAPHIC_MINUS,
} from "@/lib/pvalues";

describe("the exponent's sign", () => {
  it("is a hyphen by default, as every page but the variant page writes it", () => {
    expect(formatPValueExponent(-14)).toBe("-14");
    expect(formatPValueExponent(-14, "-")).toBe("-14");
    expect(formatPValueExponent(3)).toBe("+3");
  });

  it("can be the true minus sign (U+2212), which a number does not break across lines at", () => {
    expect(TYPOGRAPHIC_MINUS).toBe("−");
    expect(formatPValueExponent(-14, TYPOGRAPHIC_MINUS)).toBe("−14");
    expect(formatPValueExponent(3, TYPOGRAPHIC_MINUS)).toBe("+3");
  });
});

describe("a p-value on the page", () => {
  it("keeps the hyphen and the 2px gap where the design is not the variant page's", () => {
    render(<PValue pval={1e-14} />);
    const exponent = screen.getByText("-14");
    expect(exponent.className).toContain("ml-0.5");
    expect(exponent.className).not.toContain("ml-px");
  });

  it("takes the true minus and a 1px gap when asked, in a plain p-value and in the page's own wording", () => {
    render(
      <>
        <PValue pval={1e-14} typographic />
        <PValueText p={3e-9} atFloor={false} typographic />
      </>,
    );
    for (const text of ["−14", "−9"]) {
      const exponent = screen.getByText(text);
      expect(exponent.className).toContain("ml-px");
      expect(exponent.className).not.toContain("ml-0.5");
    }
    expect(screen.queryByText("-14")).not.toBeInTheDocument();
  });

  it("says the same words to a screen reader either way", () => {
    const { container } = render(<><PValue pval={1e-14} /><PValue pval={1e-14} typographic /></>);
    const spoken = Array.from(container.querySelectorAll(".sr-only")).map((node) => node.textContent);
    expect(spoken).toEqual(["1.00 times 10 to the power of minus 14", "1.00 times 10 to the power of minus 14"]);
  });

  it("shows a value at the floor as the bound it is, never as a word, with the page's typography when asked", () => {
    const { container } = render(<PValueText p={0} atFloor typographic />);
    expect(container).toHaveTextContent("< 10−308");
    expect(container.querySelector(".sr-only")).toHaveTextContent("less than 10 to the power of minus 308");
    expect(container.textContent).not.toMatch(/floor/i);
    expect(screen.getByText("−308").className).toContain("ml-px");
  });

  it("draws it like any other p-value: the same face as its neighbours, and bold red when it is significant", () => {
    const { container } = render(<><PValueText p={0} atFloor /><PValueText p={0} atFloor significant /></>);
    const [plain, significant] = Array.from(container.children);
    for (const node of [plain, significant]) {
      expect(node.className).toContain("font-mono");
      expect(node.className).not.toContain("text-caution");
    }
    expect(plain.className).not.toContain("text-sig");
    expect(significant.className).toContain("font-bold");
    expect(significant.className).toContain("text-sig");
  });

  it("goes by the flag, not the number: a p flagged at the floor is a bound even when it is not exactly 0", () => {
    const { container } = render(<><PValueText p={5e-324} atFloor /><PValueText p={3e-9} atFloor={false} /></>);
    const [flagged, ordinary] = Array.from(container.children);
    expect(flagged).toHaveTextContent("< 10-308");
    expect(ordinary).toHaveTextContent("3.00×10-9");
  });

  it("shows the smallest representable values as under 10 to the minus 308, with the same sign", () => {
    render(<PValue pval={5e-324} typographic />);
    expect(screen.getByText("−308").className).toContain("ml-px");
  });

  it("shows subnormal p-values as the underflow bound even when atFloor is false", () => {
    const { container } = render(<PValueText p={1e-320} atFloor={false} typographic />);
    expect(container).toHaveTextContent("< 10−308");
    expect(container.querySelector(".sr-only")).toHaveTextContent("less than 10 to the power of minus 308");
  });

  it("does not apply font-bold or text-sig to an empty p-value when significant is true", () => {
    const { container } = render(<PValue pval={null} significant />);
    const root = container.firstElementChild!;
    expect(root.className).toContain("text-muted-foreground");
    expect(root.className).not.toContain("font-bold");
    expect(root.className).not.toContain("text-sig");
  });
});

describe("the bound as plain text", () => {
  it("reads '< 1e-308' with a hyphen, or a true minus when the page writes one, and the space never breaks", () => {
    expect(formatPUnderflowText().replace(/\s/g, " ")).toBe("< 1e-308");
    expect(formatPUnderflowText(TYPOGRAPHIC_MINUS).replace(/\s/g, " ")).toBe("< 1e−308");
    expect(formatPUnderflowText()).toContain(String.fromCharCode(0xa0));
  });

  it("is the bound the component draws, so a p of zero reads the same in a table and in a sentence", () => {
    expect(getPValueDisplayParts(0)).toEqual({ kind: "underflow", exponent: P_VALUE_UNDERFLOW_EXPONENT });
    expect(formatPUnderflowText().endsWith(`1e${P_VALUE_UNDERFLOW_EXPONENT}`)).toBe(true);
  });
});
