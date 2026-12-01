import axe from "axe-core";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DatasetProvider } from "@/components/DatasetProvider";
import { LOCAL_DATASET, getDataset } from "@/lib/datasets";

const navigation = vi.hoisted(() => ({
  pathname: "/",
  params: {} as Record<string, string | string[]>,
}));

vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  usePathname: () => navigation.pathname,
  useParams: () => navigation.params,
}));

import RootNotFound, { metadata as rootNotFoundMetadata } from "./not-found";
import RootError from "./error";
import GlobalError from "./global-error";
import SiteError from "./(site)/error";
import SiteNotFound from "./(site)/not-found";
import LocalGeneLoading from "./(site)/(local)/gene/[name]/loading";
import LocalGeneNotFound from "./(site)/(local)/gene/[name]/not-found";
import PublicGeneLoading from "./(site)/datasets/[dataset]/gene/[name]/loading";
import PublicGeneNotFound from "./(site)/datasets/[dataset]/gene/[name]/not-found";
import LocalRegionNotFound from "./(site)/(local)/region/[trait]/[region]/not-found";
import PublicRegionNotFound from "./(site)/datasets/[dataset]/region/[trait]/[region]/not-found";
import LocalCompareLoading from "./(site)/(local)/compare/[trait]/loading";
import LocalCompareRegionLoading from "./(site)/(local)/compare/[trait]/[region]/loading";
import PublicCompareLoading from "./(site)/datasets/[dataset]/compare/[trait]/loading";
import PublicCompareRegionLoading from "./(site)/datasets/[dataset]/compare/[trait]/[region]/loading";
import InteractionsDirectoryLoading from "./(site)/datasets/[dataset]/interactions/loading";
import InteractionDetailLoading from "./(site)/datasets/[dataset]/interactions/[trait]/loading";

vi.setConfig({ testTimeout: 20_000 });

async function expectNoAxeViolations(container: HTMLElement) {
  const results = await axe.run(container, {
    rules: {
      // jsdom does not compute visual colour contrast; contrast tokens are verified separately.
      "color-contrast": { enabled: false },
      region: { enabled: false },
    },
  });
  expect(results.violations).toEqual([]);
}

beforeEach(() => {
  navigation.pathname = "/";
  navigation.params = {};
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("root Next.js 16 error and not-found boundaries", () => {
  it("renders root not-found without DatasetProvider, with 44px links to / and /search and zero axe violations", async () => {
    expect(rootNotFoundMetadata).toMatchObject({ title: "Page not found · PheMesh" });
    const { container } = render(<RootNotFound />);
    expect(screen.getByRole("main")).toBeInTheDocument();
    expect(screen.getByRole("heading", { level: 1, name: "Page not found" })).toBeInTheDocument();
    const home = screen.getByRole("link", { name: "Home" });
    const search = screen.getByRole("link", { name: "Search all datasets" });
    expect(home).toHaveAttribute("href", "/");
    expect(search).toHaveAttribute("href", "/search");
    expect(home).toHaveClass("min-h-11");
    expect(search).toHaveClass("min-h-11");
    await expectNoAxeViolations(container);
  });

  it("narrows unknown errors, logs via useEffect, and calls retry() in root error.tsx", async () => {
    const user = userEvent.setup();
    const retry = vi.fn();
    const err = Object.assign(new Error("Boom from server"), { digest: "abc123" });
    const { container, rerender } = render(<RootError error={err} retry={retry} />);

    expect(console.error).toHaveBeenCalledWith(err);
    expect(screen.getByText("Boom from server")).toBeInTheDocument();
    expect(screen.getByText("Reference: abc123")).toBeInTheDocument();
    const button = screen.getByRole("button", { name: "Try again" });
    expect(button).toHaveClass("min-h-11");
    const homeLink = screen.getByRole("link", { name: "Back to home" });
    expect(homeLink).toHaveClass("min-h-11");
    expect(homeLink.tagName).toBe("A");
    expect(homeLink).toHaveAttribute("href", "/");
    await user.click(button);
    expect(retry).toHaveBeenCalledOnce();
    await expectNoAxeViolations(container);

    rerender(<RootError error="non-error throw" retry={retry} />);
    expect(console.error).toHaveBeenCalledWith("non-error throw");
    expect(screen.getByText("An unexpected error occurred while loading this page.")).toBeInTheDocument();
    expect(screen.queryByText(/Reference:/)).not.toBeInTheDocument();
  });

  it("renders a full light-theme HTML document with <title> in global-error.tsx and narrows unknown errors", () => {
    const err = Object.assign(new Error("Root layout failed"), { digest: "global-9" });
    const html = renderToStaticMarkup(<GlobalError error={err} retry={() => {}} />);
    expect(html).toContain('<html lang="en">');
    expect(html).toContain("<title>Something went wrong · PheMesh</title>");
    expect(html).toContain("background-color:#fafbff");
    expect(html).toContain("Root layout failed");
    expect(html).toContain("Reference: global-9");
    expect(html).toContain('<a href="/"');

    const nonErrorHtml = renderToStaticMarkup(<GlobalError error={{ weird: true }} retry={() => {}} />);
    expect(nonErrorHtml).toContain("An unexpected error occurred while loading this page.");
    expect(nonErrorHtml).not.toContain("Reference:");
  });
});

describe("(site) error and not-found boundaries", () => {
  it("narrows unknown errors, logs via useEffect, uses AA contrast tokens, and calls retry() in (site)/error.tsx", async () => {
    const user = userEvent.setup();
    const retry = vi.fn();
    navigation.pathname = "/datasets/ukb-saige/phenotypes";
    const err = Object.assign(new Error("Upstream failed"), { digest: "site-42" });

    const { container, rerender } = render(
      <DatasetProvider localDataset={LOCAL_DATASET}>
        <SiteError error={err} retry={retry} />
      </DatasetProvider>,
    );

    expect(console.error).toHaveBeenCalledWith(err);
    expect(screen.getByText("Error")).toHaveClass("text-sig");
    expect(screen.getByText("Reference: site-42")).toHaveClass("text-muted-foreground");
    const homeLink = screen.getByRole("link", { name: "Back to home" });
    expect(homeLink.tagName).toBe("A");
    expect(homeLink).toHaveAttribute("href", "/datasets/ukb-saige");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledOnce();
    await expectNoAxeViolations(container);

    rerender(
      <DatasetProvider localDataset={LOCAL_DATASET}>
        <SiteError error={42} retry={retry} />
      </DatasetProvider>,
    );
    expect(screen.getByText("An unexpected error occurred while loading this page.")).toBeInTheDocument();

    navigation.pathname = "/";
    rerender(
      <DatasetProvider localDataset={LOCAL_DATASET} localAvailable>
        <SiteError error={err} retry={retry} />
      </DatasetProvider>,
    );
    expect(screen.getByRole("link", { name: "Back to home" })).toHaveAttribute("href", "/");

    navigation.pathname = "/phenotypes";
    rerender(
      <DatasetProvider localDataset={LOCAL_DATASET} localAvailable>
        <SiteError error={err} retry={retry} />
      </DatasetProvider>,
    );
    expect(screen.getByRole("link", { name: "Back to home" })).toHaveAttribute("href", "/local");

    rerender(
      <DatasetProvider localDataset={LOCAL_DATASET} localAvailable={false}>
        <SiteError error={err} retry={retry} />
      </DatasetProvider>,
    );
    expect(screen.getByRole("link", { name: "Back to home" })).toHaveAttribute("href", "/");
  });

  it("uses route-general copy, AA contrast, and 44px touch targets in (site)/not-found.tsx", async () => {
    const { container } = render(
      <DatasetProvider localDataset={LOCAL_DATASET}>
        <SiteNotFound />
      </DatasetProvider>,
    );
    expect(screen.getByText("404")).toHaveClass("text-muted-foreground");
    expect(screen.getByText(/We couldn.t find that page or record/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Home" })).toHaveClass("min-h-11");
    expect(screen.getByRole("link", { name: "Browse phenotypes" })).toHaveClass("min-h-11");
    await expectNoAxeViolations(container);
  });
});

describe("gene and region not-found boundaries", () => {
  it.each([
    ["local", "/", LocalGeneNotFound, LOCAL_DATASET.name, "/phenotypes"],
    ["public", "/datasets/ukb-saige/gene/MISSING", PublicGeneNotFound, getDataset("ukb-saige")!.name, "/datasets/ukb-saige/phenotypes"],
  ])("renders %s gene not-found with decoded gene symbol and dataset-scoped links", async (_label, pathname, Component, datasetName, phenotypesHref) => {
    navigation.pathname = pathname;
    navigation.params = { name: "HLA-DRB1%20test" };
    const { container } = render(
      <DatasetProvider localDataset={LOCAL_DATASET}>
        <Component />
      </DatasetProvider>,
    );
    expect(screen.getByRole("heading", { level: 1, name: "Gene not found" })).toBeInTheDocument();
    expect(screen.getByText("HLA-DRB1 test").tagName).toBe("CODE");
    expect(screen.getByText(new RegExp(datasetName))).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Browse phenotypes" })).toHaveAttribute("href", phenotypesHref);
    await expectNoAxeViolations(container);
  });

  it.each([
    ["local", "/region/bmi/16%3A1-100", LocalRegionNotFound, LOCAL_DATASET.name, "/pheno/bmi", "/phenotypes"],
    ["public", "/datasets/ukb-saige/region/250.2/16%3A1-100", PublicRegionNotFound, getDataset("ukb-saige")!.name, "/datasets/ukb-saige/pheno/250.2", "/datasets/ukb-saige/phenotypes"],
  ])("renders %s region not-found with dataset-aware links and region copy", async (_label, pathname, Component, datasetName, phenoHref, phenotypesHref) => {
    navigation.pathname = pathname;
    navigation.params = { trait: pathname.includes("250.2") ? "250.2" : "bmi", region: "16%3A1-100" };
    const { container } = render(
      <DatasetProvider localDataset={LOCAL_DATASET}>
        <Component />
      </DatasetProvider>,
    );
    expect(screen.getByRole("heading", { level: 1, name: "Region not found" })).toBeInTheDocument();
    expect(screen.getByText("16:1-100").tagName).toBe("CODE");
    expect(screen.getByText(new RegExp(datasetName))).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Manhattan plot" })).toHaveAttribute("href", phenoHref);
    expect(screen.getByRole("link", { name: "Browse phenotypes" })).toHaveAttribute("href", phenotypesHref);
    await expectNoAxeViolations(container);
  });

  it("omits the Manhattan link on region not-found when the trait segment is unsafe", () => {
    navigation.pathname = "/region/..%2Fbad/16:1-100";
    navigation.params = { trait: "..%2Fbad", region: "16:1-100" };
    render(
      <DatasetProvider localDataset={LOCAL_DATASET}>
        <LocalRegionNotFound />
      </DatasetProvider>,
    );
    expect(screen.queryByRole("link", { name: "Manhattan plot" })).not.toBeInTheDocument();
  });
});

describe("route loading skeletons", () => {
  it.each([
    ["local gene", LocalGeneLoading],
    ["public gene", PublicGeneLoading],
    ["local compare", LocalCompareLoading],
    ["local regional compare", LocalCompareRegionLoading],
    ["public compare", PublicCompareLoading],
    ["public regional compare", PublicCompareRegionLoading],
    ["interactions directory", InteractionsDirectoryLoading],
    ["interaction detail", InteractionDetailLoading],
  ])("%s loading.tsx announces status politely, stays decorative, and passes axe", async (_label, Component) => {
    const { container } = render(<Component />);
    const statuses = container.querySelectorAll("[role='status'][aria-live='polite']");
    expect(statuses).toHaveLength(1);
    expect(container.querySelector("h1, h2, h3, nav, a, button, [tabindex]")).not.toBeInTheDocument();
    for (const el of container.getElementsByClassName("animate-pulse")) {
      expect(el).toHaveClass("motion-reduce:animate-none");
    }
    await expectNoAxeViolations(container);
  });
});
