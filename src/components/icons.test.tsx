import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { HitIcon, PhenotypeIcon, SharedTraitsIcon } from "./icons";

const ICONS = [
  ["PhenotypeIcon", PhenotypeIcon],
  ["HitIcon", HitIcon],
  ["SharedTraitsIcon", SharedTraitsIcon],
] as const;

function svgOf(container: HTMLElement) {
  const svg = container.querySelector("svg");
  expect(svg).not.toBeNull();
  return svg as SVGSVGElement;
}

describe.each(ICONS)("%s", (_name, Icon) => {
  it("is decorative: hidden from assistive technology and out of the tab order", () => {
    const { container } = render(<Icon />);

    expect(svgOf(container)).toHaveAttribute("aria-hidden", "true");
    expect(svgOf(container)).toHaveAttribute("focusable", "false");
  });

  it("takes its colour from the surrounding text, so the card's purple badge applies", () => {
    const { container } = render(<Icon />);

    expect(svgOf(container)).toHaveAttribute("stroke", "currentColor");
    // A fixed colour anywhere in the markup would ignore the badge's tint.
    expect(container.innerHTML).not.toMatch(/#[0-9a-f]{3,8}\b|rgb|hsl|oklch/i);
    for (const el of container.querySelectorAll("[fill]")) {
      expect(["none", "currentColor"]).toContain(el.getAttribute("fill"));
    }
  });

  it("sizes itself with attributes, 24px by default", () => {
    const { container, rerender } = render(<Icon />);
    expect(svgOf(container)).toHaveAttribute("width", "24");
    expect(svgOf(container)).toHaveAttribute("height", "24");

    rerender(<Icon size={18} />);
    expect(svgOf(container)).toHaveAttribute("width", "18");
    expect(svgOf(container)).toHaveAttribute("height", "18");
    // Resizing must not touch the drawing grid.
    expect(svgOf(container)).toHaveAttribute("viewBox", "0 0 24 24");
  });

  it("passes other SVG props through", () => {
    const { container } = render(<Icon className="shrink-0" data-testid="icon" />);

    expect(svgOf(container)).toHaveClass("shrink-0");
    expect(svgOf(container)).toHaveAttribute("data-testid", "icon");
  });
});

it("draws distinct icons", () => {
  const phenotype = render(<PhenotypeIcon />).container.innerHTML;
  const hit = render(<HitIcon />).container.innerHTML;
  const sharedTraits = render(<SharedTraitsIcon />).container.innerHTML;

  expect(new Set([phenotype, hit, sharedTraits]).size).toBe(3);
});
