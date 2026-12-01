import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VariantSkeleton } from "@/features/variant-page/variant-skeleton";

const params = vi.hoisted(() => ({ current: null as Record<string, string> | null }));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useParams: () => params.current,
}));

afterEach(() => { params.current = null; });

describe("the loading skeleton's identity band", () => {
  it("shows the real variant straight away, from the URL, before any data has loaded", () => {
    params.current = { id: "11%3A5226943%3AC%3AT" };
    render(<VariantSkeleton />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("11:5,226,943 C→T");
    // The band has no breadcrumb any more: the position IS the identity.
    expect(screen.queryByRole("navigation", { name: "Breadcrumb" })).not.toBeInTheDocument();
    expect(screen.getByText("Build")).toBeInTheDocument();
    // The outbound links are known from the URL too.
    expect(screen.getByRole("link", { name: /gnomAD/ })).toHaveAttribute("href", expect.stringContaining("11-5226943-C-T"));
  });

  it("claims nothing it does not know: no rsID, no 'no rsID' statement, no gene, no consequence", () => {
    params.current = { id: "11:5226943:C:T" };
    render(<VariantSkeleton />);
    expect(screen.queryByText("No rsID on record")).not.toBeInTheDocument();
    expect(screen.queryByText("rsID")).not.toBeInTheDocument();
    expect(screen.queryByText("Nearest gene")).not.toBeInTheDocument();
    expect(screen.queryByText("Consequence")).not.toBeInTheDocument();
  });

  it("falls back to an empty band of the same colour when the id cannot be read", () => {
    params.current = null;
    const { container } = render(<VariantSkeleton />);
    expect(screen.queryByRole("heading", { level: 1 })).not.toBeInTheDocument();
    expect(container.querySelector("section[aria-hidden='true']")).toBeInTheDocument();
  });

  it("falls back the same way for an id that is not a variant", () => {
    params.current = { id: "garbage" };
    render(<VariantSkeleton />);
    expect(screen.queryByRole("heading", { level: 1 })).not.toBeInTheDocument();
  });

  it("still announces that results are loading", () => {
    params.current = { id: "11:5226943:C:T" };
    render(<VariantSkeleton />);
    const message = screen.getByText("Loading phenotype associations for this variant");
    expect(message.closest("[role='status']")).toHaveAttribute("aria-live", "polite");
  });
});
