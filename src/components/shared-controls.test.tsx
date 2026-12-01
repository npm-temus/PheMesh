import axe from "axe-core";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const nav = vi.hoisted(() => ({
  pathname: "/phenotypes",
  search: "",
  push: vi.fn(),
  replace: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useSearchParams: () => new URLSearchParams(nav.search),
  useRouter: () => ({ push: nav.push, replace: nav.replace }),
}));

import Breadcrumb from "./Breadcrumb";
import FilterSidebar, { type Facet } from "./FilterSidebar";
import ListControls from "./ListControls";
import Pagination from "./Pagination";
import PValue from "./PValue";
import { SigChip } from "./Significance";
import { AssociationDataUnavailable } from "./associations/AssociationDataUnavailable";
import { GeneLinks } from "./associations/GeneLinks";
import { onRouterTransitionStart } from "@/instrumentation-client";
import { isNavigationPending, stopNavigationFeedback } from "@/lib/navigation-feedback";

async function axeViolations(container: HTMLElement) {
  const result = await axe.run(container, { rules: { "color-contrast": { enabled: false } } });
  return result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`);
}

beforeEach(() => {
  nav.pathname = "/phenotypes";
  nav.search = "";
  nav.push.mockReset();
  nav.replace.mockReset();
});

describe("FilterSidebar", () => {
  const facets: Facet[] = [
    { kind: "toggle", param: "sig", label: "Significant only" },
    {
      kind: "multi",
      param: "cat",
      title: "Category",
      options: [
        { value: "anthro", label: "Anthropometry", count: 9 },
        { value: "chem", label: "Chemistry", count: 2 },
      ],
    },
  ];

  it("uses router.push, counts only selections that match an option, and exposes accessible landmarks", async () => {
    nav.search = "cat=invalid&cat=anthro";
    const { container } = render(<FilterSidebar facets={facets} />);

    // `cat=invalid` is not an option, so only `anthro` counts as active (1).
    const clearBtn = screen.getByRole("button", { name: "Clear all (1)" });
    expect(clearBtn.className).toContain("text-[#b91c1c]");

    // Mobile toggle links to the filter panel via aria-controls.
    const mobileToggle = screen.getByRole("button", { name: /Filters \(1\)/ });
    const panelId = mobileToggle.getAttribute("aria-controls")!;
    expect(panelId).toBeTruthy();
    expect(document.getElementById(panelId)).toBeInTheDocument();

    // Multi facets use fieldset + legend and AA contrast muted foreground.
    expect(screen.getByRole("group", { name: "Category" })).toBeInTheDocument();
    expect(screen.getByText("9").className).toContain("text-muted-foreground");

    // Clicking a filter pushes history instead of replacing it.
    fireEvent.click(screen.getByLabelText("Chemistry"));
    expect(nav.push).toHaveBeenCalledWith("/phenotypes?cat=anthro&cat=chem", { scroll: false });
    expect(nav.replace).not.toHaveBeenCalled();

    expect(await axeViolations(container)).toEqual([]);
  });

  it("serializes multi-select categories as repeated params so commas in names are preserved while reading legacy comma URLs", () => {
    const commaFacets: Facet[] = [
      {
        kind: "multi",
        param: "cat",
        title: "Category",
        options: [
          { value: "Endocrine, nutritional and metabolic diseases", label: "Endocrine, nutritional and metabolic diseases", count: 4 },
          { value: "Circulatory system", label: "Circulatory system", count: 3 },
          { value: "Anthropometry", label: "Anthropometry", count: 9 },
        ],
      },
    ];

    // Adding a second option emits repeated `cat=` params instead of joining with commas.
    nav.search = "cat=Endocrine%2C+nutritional+and+metabolic+diseases";
    const first = render(<FilterSidebar facets={commaFacets} />);
    fireEvent.click(screen.getByLabelText("Circulatory system"));
    expect(nav.push).toHaveBeenCalledWith(
      "/phenotypes?cat=Endocrine%2C+nutritional+and+metabolic+diseases&cat=Circulatory+system",
      { scroll: false },
    );
    first.unmount();

    // Reading back repeated params keeps the comma-containing category intact and selected.
    nav.search = "cat=Endocrine%2C+nutritional+and+metabolic+diseases&cat=Circulatory+system";
    const second = render(<FilterSidebar facets={commaFacets} />);
    expect(screen.getByLabelText("Endocrine, nutritional and metabolic diseases")).toBeChecked();
    expect(screen.getByLabelText("Circulatory system")).toBeChecked();
    expect(screen.getByLabelText("Anthropometry")).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Clear all (2)" })).toBeInTheDocument();
    second.unmount();

    // Legacy comma-delimited URLs still resolve known options without commas.
    nav.search = "cat=Circulatory+system,Anthropometry";
    render(<FilterSidebar facets={commaFacets} />);
    expect(screen.getByLabelText("Circulatory system")).toBeChecked();
    expect(screen.getByLabelText("Anthropometry")).toBeChecked();
    expect(screen.getByLabelText("Endocrine, nutritional and metabolic diseases")).not.toBeChecked();
    expect(screen.getByRole("button", { name: "Clear all (2)" })).toBeInTheDocument();
  });

  it("supports unchecked-default multi facets with 1-click filtering, Only isolation, Reset, and toggle descriptions", async () => {
    const quietFacets: Facet[] = [
      { kind: "toggle", param: "sig", label: "Genome-wide significant only", description: "p ≤ 5×10⁻⁸" },
      {
        kind: "multi",
        param: "cat",
        title: "Category",
        options: [
          { value: "Endocrine/metabolic", label: "Endocrine/metabolic", count: 165 },
          { value: "Circulatory system", label: "Circulatory system", count: 171 },
          { value: "Neoplasms", label: "Neoplasms", count: 138 },
        ],
      },
    ];

    // Default state: all category checkboxes unchecked, status reads "All", no active filter count.
    const first = render(<FilterSidebar facets={quietFacets} />);
    const toggle = screen.getByRole("checkbox", { name: "Genome-wide significant only" });
    expect(toggle).toHaveAccessibleDescription("p ≤ 5×10⁻⁸");
    expect(screen.getByLabelText("Endocrine/metabolic")).not.toBeChecked();
    expect(screen.getByLabelText("Circulatory system")).not.toBeChecked();
    expect(screen.getByText("All")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Clear all/ })).not.toBeInTheDocument();

    // Clicking one category filters to it in a single click.
    fireEvent.click(screen.getByLabelText("Endocrine/metabolic"));
    expect(nav.push).toHaveBeenCalledWith("/phenotypes?cat=Endocrine%2Fmetabolic", { scroll: false });
    expect(await axeViolations(first.container)).toEqual([]);
    first.unmount();

    // When two categories are selected, shows count + Reset, and "Only" isolates any category in 1 click.
    nav.push.mockReset();
    nav.search = "cat=Endocrine%2Fmetabolic&cat=Circulatory+system";
    const second = render(<FilterSidebar facets={quietFacets} />);
    expect(screen.getByText("2 selected")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Clear all (2)" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Only Neoplasms" }));
    expect(nav.push).toHaveBeenCalledWith("/phenotypes?cat=Neoplasms", { scroll: false });

    nav.push.mockReset();
    fireEvent.click(screen.getByRole("button", { name: "Reset Category" }));
    expect(nav.push).toHaveBeenCalledWith("/phenotypes", { scroll: false });
    expect(await axeViolations(second.container)).toEqual([]);
    second.unmount();

    // When a single category is already isolated, its own "Only" button is hidden while others stay available.
    nav.push.mockReset();
    nav.search = "cat=Neoplasms";
    render(<FilterSidebar facets={quietFacets} />);
    expect(screen.queryByRole("button", { name: "Only Neoplasms" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Only Circulatory system" })).toBeInTheDocument();
  });
});

describe("ListControls", () => {
  it("omits unread sortOrder writes, uses button types, role=status count, and AA contrast", async () => {
    nav.search = "sortOrder=desc";
    const { container } = render(
      <ListControls
        q=""
        sortBy="best_pval"
        page={1}
        total={42}
        limit={25}
        entityNoun="phenotypes"
        searchEntityType="trait"
        sortOptions={[
          { key: "best_pval", label: "Best P-value", defaultOrder: "asc" },
          { key: "num_peaks", label: "Most loci", defaultOrder: "desc" },
        ]}
      />,
    );

    const lociButton = screen.getByRole("button", { name: "Most loci" });
    expect(lociButton).toHaveAttribute("type", "button");
    fireEvent.click(lociButton);
    expect(nav.replace).toHaveBeenCalledWith("/phenotypes?sortBy=num_peaks", { scroll: false });

    const countStatus = screen.getByText(/Showing/).closest('[role="status"]')!;
    expect(countStatus).toBeInTheDocument();
    expect(countStatus.className).toContain("text-muted-foreground");
    expect(await axeViolations(container)).toEqual([]);
  });

  it("pins total formatting to en-US to avoid hydration mismatches across locales", () => {
    const localeSpy = vi.spyOn(Number.prototype, "toLocaleString");
    try {
      render(
        <ListControls
          q=""
          sortBy="best_pval"
          page={1}
          total={1234567}
          limit={25}
          entityNoun="phenotypes"
          searchEntityType="trait"
          sortOptions={[{ key: "best_pval", label: "Best P-value", defaultOrder: "asc" }]}
        />,
      );
      expect(screen.getByText("1,234,567")).toBeInTheDocument();
      expect(localeSpy).toHaveBeenCalledWith("en-US");
    } finally {
      localeSpy.mockRestore();
    }
  });

  it("supports a custom searchPlaceholder and falls back to Search <entityNoun>…", () => {
    const first = render(
      <ListControls
        q=""
        sortBy="best_pval"
        page={1}
        total={10}
        limit={25}
        entityNoun="phenotypes"
        searchEntityType="trait"
        searchPlaceholder="Search phenotypes, codes, or categories…"
        sortOptions={[{ key: "best_pval", label: "Best P-value", defaultOrder: "asc" }]}
      />,
    );
    expect(screen.getByPlaceholderText("Search phenotypes, codes, or categories…")).toBeInTheDocument();
    first.unmount();

    render(
      <ListControls
        q=""
        sortBy="best_pval"
        page={1}
        total={10}
        limit={25}
        entityNoun="phenotypes"
        searchEntityType="trait"
        sortOptions={[{ key: "best_pval", label: "Best P-value", defaultOrder: "asc" }]}
      />,
    );
    expect(screen.getByPlaceholderText("Search phenotypes…")).toBeInTheDocument();
  });
});

describe("onRouterTransitionStart navigation feedback", () => {
  it("treats canonicalized query encodings (%20 vs +) and trailing slashes as the current URL", () => {
    try {
      stopNavigationFeedback();
      window.history.replaceState({}, "", "/phenotypes?q=Body+Weight");

      onRouterTransitionStart("/phenotypes?q=Body%20Weight");
      expect(isNavigationPending()).toBe(false);

      onRouterTransitionStart("/phenotypes/?q=Body%20Weight");
      expect(isNavigationPending()).toBe(false);

      onRouterTransitionStart("/phenotypes?q=BMI");
      expect(isNavigationPending()).toBe(true);
    } finally {
      stopNavigationFeedback();
      window.history.replaceState({}, "", "/");
    }
  });
});

describe("Pagination", () => {
  it("wraps in a Pagination nav, uses router.push, clamps target page, and hides arrows from screen readers", async () => {
    nav.search = "q=bmi&page=3";
    const { container } = render(<Pagination page={3} totalPages={3} />);

    const pagination = screen.getByRole("navigation", { name: "Pagination" });
    expect(pagination).toBeInTheDocument();

    const prev = screen.getByRole("button", { name: "Previous" });
    const next = screen.getByRole("button", { name: "Next" });
    expect(prev).toHaveAttribute("type", "button");
    expect(next).toHaveAttribute("type", "button");
    expect(next).toBeDisabled();

    fireEvent.click(prev);
    expect(nav.push).toHaveBeenCalledWith("/phenotypes?q=bmi&page=2");
    expect(nav.replace).not.toHaveBeenCalled();
    expect(await axeViolations(container)).toEqual([]);
  });

  it("clamps an out-of-range page prop to [1, totalPages]", () => {
    render(<Pagination page={10} totalPages={3} />);
    fireEvent.click(screen.getByRole("button", { name: "Previous" }));
    expect(nav.push).toHaveBeenCalledWith("/phenotypes?page=3");
  });
});

describe("Breadcrumb, PValue, Significance, and AssociationDataUnavailable", () => {
  it("renders accessible Breadcrumb landmarks, current-page marker, and AA contrast", async () => {
    const { container } = render(
      <Breadcrumb items={[{ label: "Home", href: "/" }, { label: "Phenotypes" }]} />,
    );
    const breadcrumb = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(breadcrumb.className).toContain("text-muted-foreground");
    expect(screen.getByText("Phenotypes")).toHaveAttribute("aria-current", "page");
    expect(screen.getByText("/")).toHaveAttribute("aria-hidden", "true");
    expect(await axeViolations(container)).toEqual([]);
  });

  it("uses AA-passing contrast tokens in PValue empty state, SigChip, and AssociationDataUnavailable", async () => {
    const { container } = render(
      <>
        <PValue pval={null} />
        <SigChip count={3} />
        <SigChip count={0} />
        <AssociationDataUnavailable />
      </>,
    );
    expect(container.firstElementChild?.className).toContain("text-muted-foreground");
    const sigChip = screen.getByText("3 sig.");
    expect(sigChip.className).toContain("bg-[#f0fdf4]");
    expect(sigChip.className).toContain("border-[#bbf7d0]");
    expect(sigChip.className).toContain("text-[#166534]");
    expect(sigChip.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByText("none").className).toContain("text-muted-foreground");
    expect(screen.getByText("association_data_unavailable").className).toContain("text-muted-foreground");
    expect(await axeViolations(container)).toEqual([]);
  });
});

describe("GeneLinks", () => {
  it("renders duplicate genes in GeneLinks without React key warnings", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    render(<GeneLinks genes={["HBB", "HBB"]} />);
    expect(screen.getAllByRole("link", { name: "HBB" })).toHaveLength(2);
    expect(errorSpy).not.toHaveBeenCalled();
  });
});
