import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Under vitest `next/link` is the Pages-router build, whose `useLinkStatus`
 * always reports `pending: false`; the App Router's is swapped in only inside
 * Next's own bundle. So the status is mocked, or the spinner could never show.
 */
const link = vi.hoisted(() => ({ pending: false }));
vi.mock("next/link", () => ({ useLinkStatus: () => ({ pending: link.pending }) }));

import { TilePending } from "@/features/phenotype-page/tile-pending";

const spinner = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-slot="tile-pending"]');

beforeEach(() => { link.pending = false; });

describe("TilePending", () => {
  it("renders nothing while the link is idle, so the server HTML is empty", () => {
    const { container } = render(<TilePending />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows a spinner while the link's navigation is pending", () => {
    link.pending = true;
    const { container } = render(<TilePending />);
    expect(spinner(container)).toBeInTheDocument();
  });

  it("follows the link's status in both directions", () => {
    const { container, rerender } = render(<TilePending />);
    expect(spinner(container)).not.toBeInTheDocument();
    link.pending = true;
    rerender(<TilePending />);
    expect(spinner(container)).toBeInTheDocument();
    link.pending = false;
    rerender(<TilePending />);
    expect(spinner(container)).not.toBeInTheDocument();
  });

  it("is decoration: aria-hidden, with no text and no role to announce", () => {
    link.pending = true;
    const element = spinner(render(<TilePending />).container);
    expect(element).toHaveAttribute("aria-hidden", "true");
    expect(element).toBeEmptyDOMElement();
    expect(element).not.toHaveAttribute("role");
  });

  it("spins in the brand colour, and stops for a reader who asked for reduced motion", () => {
    link.pending = true;
    const element = spinner(render(<TilePending />).container);
    expect(element).toHaveClass("animate-spin", "motion-reduce:animate-none", "border-t-[#584199]");
  });

  it("waits a beat before appearing, so a warm navigation does not flash it", () => {
    link.pending = true;
    const element = spinner(render(<TilePending />).container);
    expect(element).toHaveClass("starting:opacity-0", "delay-150");
  });

  it("holds a fixed box on the right of the tile's header, so it moves nothing when it appears", () => {
    link.pending = true;
    const element = spinner(render(<TilePending />).container);
    expect(element).toHaveClass("ml-auto", "size-3", "flex-none");
  });
});
