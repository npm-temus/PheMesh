import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ExportsEnabledProvider } from "@/components/ExportsEnabledProvider";
import { formatBeta, formatFreq } from "@/features/variant-page/format";
import { INTERACTION_DATA as data } from "./test-fixtures";
import { InteractionExplorer } from "./explorer";

const inspector = () => screen.getByRole("complementary", { name: "Selected interaction variant" });

describe("interaction-only result exploration", () => {
  it("uses the shared chart and inspector while preserving interaction labels and per-row N", () => {
    render(<InteractionExplorer data={data} />);
    expect(screen.getByRole("img", { name: /Interaction Manhattan plot for Smoking, genotype by sex/ })).toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Interaction β" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "1:100:A:G" }));
    expect(screen.getByRole("button", { name: "1:100:A:G" })).toHaveAttribute("aria-pressed", "true");
    expect(within(inspector()).getByText(formatBeta(-1.5), { exact: false })).toBeInTheDocument();
    expect(within(inspector()).getByText("977")).toBeInTheDocument();
    expect(within(inspector()).queryByText("1,000")).not.toBeInTheDocument();
    expect(within(inspector()).getByText("Source-reported interaction")).toBeInTheDocument();
    expect(within(inspector()).queryByText(/Candidate locus|Genome-wide significant|Significant in locus/)).not.toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("preserves source AF, missing values, weak rows and numeric-floor p-values", () => {
    render(<InteractionExplorer data={data} />);
    const table = screen.getByRole("table");
    expect(within(table).getByText(formatFreq(0.8))).toBeInTheDocument();
    expect(within(table).getAllByText("Not supplied").length).toBeGreaterThan(0);
    expect(within(table).getByText("less than 10 to the power of minus 308")).toBeInTheDocument();
    expect(within(table).getByRole("button", { name: "1:101:C:T" })).toBeInTheDocument();
    expect(screen.getByText(/unknown variant counts/)).toHaveTextContent(/conventional reference guides/);
    expect(within(inspector()).getByText("Samples (N)").nextElementSibling).toHaveTextContent("Not supplied");
  });

  it("steps through every supplied point and searches within the interaction view", () => {
    render(<InteractionExplorer data={data} />);
    const chart = screen.getByRole("img", { name: /Interaction Manhattan plot/ });
    fireEvent.keyDown(chart, { key: "ArrowRight" });
    expect(screen.getByRole("button", { name: "1:100:A:G" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.keyDown(chart, { key: "End" });
    expect(screen.getByRole("button", { name: "1:101:C:T" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.change(screen.getByRole("searchbox", { name: "Find a reported variant, rsID or nearest gene" }), { target: { value: "GENE1" } });
    expect(screen.getByRole("button", { name: "1:100:A:G" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "1:101:C:T" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "2:200:C:T" })).not.toBeInTheDocument();
    expect(screen.queryByRole("link")).not.toBeInTheDocument();
  });

  it("opens the familiar mobile sheet and restores the selected row's focus on Escape", () => {
    render(<InteractionExplorer data={data} />);
    const row = screen.getByRole("button", { name: "1:100:A:G" });
    fireEvent.click(row);
    expect(inspector()).toHaveAttribute("data-open", "true");
    expect(within(inspector()).getByRole("button", { name: "Close" })).toHaveFocus();
    expect(screen.getByRole("table").closest("[inert]")).not.toBeNull();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(inspector()).toHaveAttribute("data-open", "false");
    expect(row).toHaveFocus();
  });

  it("offers the source summary through the shared export menu", () => {
    render(<InteractionExplorer data={data} />);
    fireEvent.click(screen.getAllByRole("button", { name: "Export" })[0]);
    expect(screen.getByRole("menuitem", { name: "Supplied interaction summary · JSON" })).toBeInTheDocument();
    expect(screen.getByText(/complete interaction GWAS file is not supplied/)).toBeInTheDocument();
  });

  it("respects the site export visibility policy", () => {
    render(<ExportsEnabledProvider enabled={false}><InteractionExplorer data={data} /></ExportsEnabledProvider>);
    expect(screen.queryByRole("button", { name: "Export" })).not.toBeInTheDocument();
  });

  it("caps the client export filename stem to 120 characters matching the server route", async () => {
    const createObjectURL = vi.fn(() => "blob:interaction");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL, revokeObjectURL }));
    vi.stubGlobal("fetch", vi.fn(async () => new Response('{"rows":[]}', { status: 200, headers: { "Content-Type": "application/json" } })));
    const clicked: string[] = [];
    const origClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function click(this: HTMLAnchorElement) { clicked.push(this.download); };
    try {
      const longData = {
        ...data,
        trait: "long_trait_".repeat(15),
        interaction: "covariate_name_".repeat(5),
        group: "european-female-stratum",
      };
      render(<InteractionExplorer data={longData} />);
      fireEvent.click(screen.getAllByRole("button", { name: "Export" })[0]);
      fireEvent.click(screen.getByRole("menuitem", { name: "Supplied interaction summary · JSON" }));
      await waitFor(() => expect(clicked).toHaveLength(1));
      const filename = clicked[0];
      expect(filename).toMatch(/-interaction-summary\.json$/);
      const stem = filename.slice(0, -"-interaction-summary.json".length);
      expect(stem.length).toBeLessThanOrEqual(120);
      expect(filename.length).toBeLessThanOrEqual(200);
    } finally {
      HTMLAnchorElement.prototype.click = origClick;
      vi.unstubAllGlobals();
    }
  });

  it("provides a focusable relative scroll region, AA selected-row styling, 44px mobile pagination targets, and reduced-motion locate scrolling", () => {
    const scrollIntoView = vi.fn();
    const origScroll = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scrollIntoView;
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("prefers-reduced-motion: reduce"),
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }));
    try {
      render(<InteractionExplorer data={data} />);
      const region = screen.getByRole("region", { name: "Reported interaction variants scroll region" });
      expect(region).toHaveClass("relative", "overflow-x-auto");
      expect(region).toHaveAttribute("tabindex", "0");
      expect(region.className).toContain("focus-visible:outline-[#584199]");

      // Selected row uses the AA-safe pale tint, not #f4f1fb.
      const selectedRow = screen.getByRole("button", { name: "2:200:C:T" }).closest("tr")!;
      expect(selectedRow.className).toContain("bg-[#584199]/[.035]");
      expect(selectedRow.className).not.toContain("#f4f1fb");

      // Mobile pagination buttons keep 44px touch target height and width.
      for (const name of ["Previous page of reported variants", "Next page of reported variants"]) {
        const btn = screen.getByRole("button", { name });
        expect(btn).toHaveClass("min-h-11", "min-w-11");
      }

      // Clicking "Show in table" respects prefers-reduced-motion.
      scrollIntoView.mockClear();
      fireEvent.click(within(inspector()).getByRole("button", { name: /table/i }));
      expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "auto", block: "start" });
    } finally {
      HTMLElement.prototype.scrollIntoView = origScroll;
      vi.unstubAllGlobals();
    }
  });

  it("closes the mobile sheet on Locate in table without yanking focus back to the plot opener, and clears filters hiding the row", () => {
    const scrollIntoView = vi.fn();
    const origScroll = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = scrollIntoView;
    try {
      render(<InteractionExplorer data={data} />);
      // Filter out the currently selected variant (2:200:C:T) from the table first.
      fireEvent.change(screen.getByRole("searchbox", { name: "Find a reported variant, rsID or nearest gene" }), { target: { value: "GENE1" } });
      expect(screen.queryByRole("button", { name: "2:200:C:T" })).not.toBeInTheDocument();

      // Open the mobile sheet from the Manhattan plot via Enter (plot is the opener).
      const chart = screen.getByRole("img", { name: /Interaction Manhattan plot/ });
      chart.focus();
      fireEvent.keyDown(chart, { key: "Enter" });
      expect(inspector()).toHaveAttribute("data-open", "true");
      expect(document.body.style.overflow).toBe("hidden");

      // Trigger Locate in table inside the sheet.
      scrollIntoView.mockClear();
      fireEvent.click(within(inspector()).getByRole("button", { name: /table/i }));

      expect(inspector()).toHaveAttribute("data-open", "false");
      expect(document.body.style.overflow).toBe("");
      expect(document.querySelector("[inert]")).toBeNull();
      // Filter is cleared, the located row button has focus, and focus was NOT yanked back to the plot.
      const locatedButton = screen.getByRole("button", { name: "2:200:C:T" });
      expect(locatedButton).toHaveFocus();
      expect(chart).not.toHaveFocus();
      expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "start" });
    } finally {
      HTMLElement.prototype.scrollIntoView = origScroll;
    }
  });

  it("hydrates InteractionExplorer cleanly with zero mismatches", async () => {
    const html = renderToString(<InteractionExplorer data={data} />);
    const container = document.createElement("div");
    document.body.append(container);
    container.innerHTML = html;
    const recoverable = vi.fn();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    let root!: ReturnType<typeof hydrateRoot>;
    try {
      await act(async () => {
        root = hydrateRoot(container, <InteractionExplorer data={data} />, { onRecoverableError: recoverable });
      });
      expect(consoleError).not.toHaveBeenCalled();
      expect(recoverable).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
      container.remove();
      consoleError.mockRestore();
    }
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});
