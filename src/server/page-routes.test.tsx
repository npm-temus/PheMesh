import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LOCAL_DATASET, getDataset } from "@/lib/datasets";
import { PublicSourceError } from "@/lib/pheweb/public-http";
import { decodeRouteSegment, datasetPageMetadata, renderPageRoute } from "./page-routes";
import { association, InvalidPublicData, type PublicAssociation } from "@/lib/pheweb/public-model";
import PublicDatasetLayout, { generateMetadata as publicParentMetadata } from "@/app/(site)/datasets/[dataset]/layout";
import AboutRoute from "@/app/(site)/datasets/[dataset]/about/page";
import LocalAboutRoute from "@/app/(site)/(local)/about/page";
import { generateMetadata as publicTraitMetadata } from "@/app/(site)/datasets/[dataset]/pheno/[trait]/page";
import { generateMetadata as localGeneMetadata } from "@/app/(site)/(local)/gene/[name]/page";
import LocalTraitRoute from "@/app/(site)/(local)/pheno/[trait]/page";
import { generateMetadata as localCompareMetadata } from "@/app/(site)/(local)/compare/[trait]/page";
import { generateMetadata as localCompareRegionMetadata } from "@/app/(site)/(local)/compare/[trait]/[region]/page";
import { generateMetadata as publicCompareMetadata } from "@/app/(site)/datasets/[dataset]/compare/[trait]/page";
import { generateMetadata as publicCompareRegionMetadata } from "@/app/(site)/datasets/[dataset]/compare/[trait]/[region]/page";
import { generateMetadata as interactionsDirectoryMetadata } from "@/app/(site)/datasets/[dataset]/interactions/page";
import { generateMetadata as interactionTraitMetadata } from "@/app/(site)/datasets/[dataset]/interactions/[trait]/page";
import PublicLegacyGeneRegionPage from "@/app/(site)/datasets/[dataset]/region/[trait]/gene/[name]/page";
import { renderInteractionDirectory, renderInteractionPage } from "@/features/interaction-page/page";
import type { InteractionDefinition } from "@/lib/pheweb/pheweb2-source";

const mocks = vi.hoisted(() => ({
  trait: vi.fn(async () => <div>Loaded trait</div>),
  definitions: vi.fn(async (): Promise<PublicAssociation[]> => []),
  interactions: vi.fn(async (): Promise<InteractionDefinition[]> => []),
  strata: vi.fn(async () => [{ id: "study-cohort", label: "Study cohort", color: "#584199", pooled: false }]),
}));
vi.mock("next/navigation", async (original) => ({
  ...await original<typeof import("next/navigation")>(),
  usePathname: () => "/datasets/ukb-saige",
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/features/phenotype-page/page", () => ({ renderTraitPage: mocks.trait }));
vi.mock("@/lib/pheweb/local-dataset", () => ({ getLocalDataset: () => LOCAL_DATASET }));
vi.mock("@/lib/pheweb/public-source", async (original) => ({
  ...await original<typeof import("@/lib/pheweb/public-source")>(), publicPhenotypes: mocks.definitions, publicStrata: mocks.strata,
}));
vi.mock("@/lib/pheweb/pheweb2-source", async (original) => ({
  ...await original<typeof import("@/lib/pheweb/pheweb2-source")>(), interactionAnalyses: mocks.interactions,
}));

beforeEach(() => {
  mocks.definitions.mockResolvedValue([]);
  mocks.interactions.mockReset().mockResolvedValue([]);
  mocks.strata.mockReset().mockResolvedValue([{ id: "study-cohort", label: "Study cohort", color: "#584199", pooled: false }]);
});

describe("route adapters keep URL encoding separate from data identity", () => {
  it("decodes a trait once while preserving repeated search values", async () => {
    const identity = "ratio%2F/literal%?# name";
    const raw = encodeURIComponent(identity);
    const searchParams = { ancestry: "study-cohort", focus: ["a%2Fb", "second"] };
    await LocalTraitRoute({ params: Promise.resolve({ trait: raw }), searchParams: Promise.resolve(searchParams) });
    expect(mocks.trait).toHaveBeenCalledWith({ dataset: LOCAL_DATASET, trait: identity, searchParams });
    expect(decodeRouteSegment(encodeURIComponent("%2F"))).toBe("%2F");
  });

  it.each(["literal%trait", "literal%2Fname", "literal/?# name"])("treats metadata params as decoded identities for %s", async (name) => {
    const searchParams = { focus: "literal%2F/ ?#", tag: ["a", "b"] };
    expect(await localGeneMetadata({ params: Promise.resolve({ name }), searchParams: Promise.resolve(searchParams) }))
      .toMatchObject({ title: `${name} · PheMesh` });
  });

  it("preserves a literal percent sequence in public phenotype metadata", async () => {
    const dataset = getDataset("ukb-saige")!;
    const trait = "literal%2F/ ?#";
    mocks.definitions.mockResolvedValueOnce([association({ phenocode: trait, phenostring: "Literal source label %2F" }, true)]);
    expect(await publicTraitMetadata({ params: Promise.resolve({ dataset: dataset.id, trait }), searchParams: Promise.resolve({}) }))
      .toMatchObject({ title: `Literal source label %2F · ${dataset.name} · PheMesh` });
  });

  it("does not swallow Next not-found control flow", async () => {
    await expect(renderPageRoute({ dataset: LOCAL_DATASET, pathname: "/gene/missing", searchParams: {}, render: async () => decodeRouteSegment("%") }))
      .rejects.toMatchObject({ digest: expect.stringContaining("404") });
  });

  it("blocks genomic routes cleanly when a public dataset has an unconfirmed genome build", async () => {
    const unconfirmedPublic = { ...getDataset("ukb-saige")!, genomeBuild: null };
    const renderFn = vi.fn(async () => <div>Should not render</div>);
    render(await renderPageRoute({ dataset: unconfirmedPublic, pathname: "/datasets/ukb-saige/region/bmi/1:1-1000", searchParams: {}, genomic: true, render: renderFn }));
    expect(renderFn).not.toHaveBeenCalled();
    expect(screen.getByText(/genome build has not been confirmed/i)).toBeInTheDocument();
  });

  it("handles local genomic routes with unconfirmed genomeBuild safely without leaking requireGenomeBuild TypeErrors", async () => {
    const unconfirmedLocal = { ...LOCAL_DATASET, genomeBuild: null };
    const customFallback = render(await renderPageRoute({
      dataset: unconfirmedLocal,
      pathname: "/region/bmi/1:1-1000",
      searchParams: {},
      genomic: true,
      render: async () => <div>Route-specific build notice</div>,
    }));
    expect(screen.getByText("Route-specific build notice")).toBeInTheDocument();
    customFallback.unmount();

    render(await renderPageRoute({
      dataset: unconfirmedLocal,
      pathname: "/pheno/bmi",
      searchParams: {},
      genomic: true,
      render: async () => {
        throw new TypeError("genomeBuild.value is invalid; it must be one of: GRCh37, GRCh38");
      },
    }));
    expect(screen.getByText(/genome build has not been confirmed/i)).toBeInTheDocument();

    await expect(renderPageRoute({
      dataset: unconfirmedLocal,
      pathname: "/pheno/bmi",
      searchParams: {},
      genomic: true,
      render: async () => {
        throw new TypeError("unrelated bug");
      },
    })).rejects.toThrow("unrelated bug");
  });
});

describe("public source failures at native page boundaries", () => {
  it("keeps metadata available when the phenotype definition source is unavailable", async () => {
    const dataset = getDataset("ukb-saige")!;
    mocks.definitions.mockRejectedValueOnce(new PublicSourceError("unavailable", "Fixture source down"));
    await expect(datasetPageMetadata({ dataset, kind: "pheno", identity: "250.2", pathname: "/datasets/ukb-saige/pheno/250.2", searchParams: {} }))
      .resolves.toMatchObject({ title: `${dataset.name} · PheMesh` });
  });

  it("renders a source-specific unavailable state without substituting local results", async () => {
    const dataset = getDataset("ukb-saige")!;
    render(await renderPageRoute({ dataset, pathname: "/datasets/ukb-saige/pheno/250.2", searchParams: {}, render: async () => { throw new PublicSourceError("unavailable", "Fixture source down"); } }));
    expect(screen.getByRole("heading", { name: dataset.name })).toBeInTheDocument();
    expect(screen.getByText("Fixture source down")).toBeInTheDocument();
    expect(screen.getByText("Source unavailable")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "View study details" })).toHaveAttribute("href", "/datasets/ukb-saige/about");
    expect(screen.queryByText("association_data_unavailable")).not.toBeInTheDocument();
  });

  it("distinguishes unreadable source data from an unreachable source", async () => {
    const dataset = getDataset("ukb-saige")!;
    render(await renderPageRoute({ dataset, pathname: "/datasets/ukb-saige", searchParams: {}, render: async () => { throw new InvalidPublicData(); } }));
    expect(screen.getByText("Source data issue")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "We couldn’t read this study’s results" })).toBeInTheDocument();
    expect(screen.queryByText("Source unavailable")).not.toBeInTheDocument();
  });

  it("keeps study details independent of all remote source requests", async () => {
    mocks.strata.mockRejectedValueOnce(new Error("source offline"));
    render(await AboutRoute({ params: Promise.resolve({ dataset: "clsa" }) }));
    expect(screen.getByRole("heading", { name: "About PheMesh" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Canadian Longitudinal Study on Aging" })).toBeInTheDocument();
    expect(mocks.strata).not.toHaveBeenCalled();
  });

  it("preserves genuine missing-result responses and unexpected exceptions", async () => {
    const dataset = getDataset("ukb-saige")!;
    await expect(renderPageRoute({ dataset, pathname: "/datasets/ukb-saige/pheno/missing", searchParams: {}, render: async () => { throw new PublicSourceError("not_found", "missing"); } }))
      .rejects.toMatchObject({ digest: expect.stringContaining("404") });
    const fault = new Error("unexpected bug");
    await expect(renderPageRoute({ dataset, pathname: "/datasets/ukb-saige", searchParams: {}, render: async () => { throw fault; } })).rejects.toBe(fault);
  });
});


describe("native public dataset parent metadata", () => {
  it("does not let an offline analysis-group source block the shared layout", async () => {
    mocks.strata.mockRejectedValueOnce(new Error("source offline"));
    render(await PublicDatasetLayout({ params: Promise.resolve({ dataset: "clsa" }), children: <p>Page content</p> }));
    expect(screen.getByText("Page content")).toBeInTheDocument();
    expect(screen.getByText("Analysis groups by ancestry and sex. Groups overlap; they are not independent replications.")).toBeInTheDocument();
    expect(screen.queryByText(/Canadian Longitudinal Study on Aging/)).not.toBeInTheDocument();
    expect(mocks.strata).not.toHaveBeenCalled();
  });

  it("omits the redundant summary banner for standard pheweb1 and finngen public datasets while keeping it for ukb-imaging pheweb2", async () => {
    const { container, unmount } = render(
      await PublicDatasetLayout({ params: Promise.resolve({ dataset: "ukb-topmed" }), children: <p>Phenotype table</p> }),
    );
    expect(screen.getByText("Phenotype table")).toBeInTheDocument();
    expect(screen.queryByText(/Public source summary/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/UK Biobank TOPMed-imputed/i)).not.toBeInTheDocument();
    expect(container.textContent).toBe("Phenotype table");
    unmount();

    const finngen = render(
      await PublicDatasetLayout({ params: Promise.resolve({ dataset: "finngen-r13" }), children: <p>FinnGen table</p> }),
    );
    expect(finngen.container.textContent).toBe("FinnGen table");
    finngen.unmount();

    render(
      await PublicDatasetLayout({ params: Promise.resolve({ dataset: "ukb-imaging" }), children: <p>Imaging content</p> }),
    );
    expect(screen.getByText("Imaging content")).toBeInTheDocument();
    expect(screen.getByText("Analysis groups by ancestry and sex. Groups overlap; they are not independent replications.")).toBeInTheDocument();
  });

  it("gates interaction routes cleanly for ukb-imaging without querying upstream interaction endpoints", async () => {
    const dataset = getDataset("ukb-imaging")!;
    const directory = render(await renderInteractionDirectory(dataset, {}));
    expect(mocks.interactions).not.toHaveBeenCalled();
    expect(
      screen.getByRole("heading", { level: 2, name: `Interaction analyses are not published by ${dataset.name}` }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Browse all phenotypes" })).toHaveAttribute(
      "href",
      "/datasets/ukb-imaging/phenotypes",
    );
    expect(screen.getByRole("link", { name: "Study About page" })).toHaveAttribute(
      "href",
      "/datasets/ukb-imaging/about",
    );
    directory.unmount();

    render(await renderInteractionPage(dataset, "vat_volume", {}));
    expect(mocks.interactions).not.toHaveBeenCalled();
    expect(
      screen.getByRole("heading", { level: 2, name: `Interaction analyses are not published by ${dataset.name}` }),
    ).toBeInTheDocument();
  });

  it("gives unmatched child routes the selected study title without requesting result sources", async () => {
    const dataset = getDataset("ukb-topmed")!;
    const metadata = await publicParentMetadata({ params: Promise.resolve({ dataset: dataset.id }) });
    expect(metadata).toEqual({ title: `${dataset.name} · PheMesh`, description: dataset.description });
    expect(metadata.title).not.toContain(LOCAL_DATASET.name);
    expect(mocks.definitions).not.toHaveBeenCalled();
  });
});

describe("route parity and dynamic metadata for compare, interactions, about, and legacy gene-region", () => {
  it("renders local About without remote source calls", async () => {
    render(await LocalAboutRoute({}));
    expect(screen.getByRole("heading", { name: "About PheMesh" })).toBeInTheDocument();
    expect(mocks.strata).not.toHaveBeenCalled();
  });

  it("redirects public legacy gene-region URLs to the scoped gene page with single-encoded trait query", async () => {
    await expect(
      PublicLegacyGeneRegionPage({
        params: Promise.resolve({
          dataset: "ukb-saige",
          trait: encodeURIComponent("ratio/A B"),
          name: encodeURIComponent("HLA-DRB1"),
        }),
      }),
    ).rejects.toMatchObject({
      digest: expect.stringContaining("/datasets/ukb-saige/gene/HLA-DRB1?trait=ratio%2FA+B"),
    });
  });

  it.each([
    { dataset: "unknown-study", trait: "bmi", name: "HBB" },
    { dataset: "ukb-saige", trait: ".", name: "HBB" },
    { dataset: "ukb-saige", trait: "bmi", name: ".." },
    { dataset: "ukb-saige", trait: "bmi", name: "%E0%A4%A" },
    { dataset: "ukb-saige", trait: "bmi", name: "HBB%00" },
  ])("returns 404 on invalid public legacy gene-region params %j", async (params) => {
    await expect(
      PublicLegacyGeneRegionPage({ params: Promise.resolve(params) }),
    ).rejects.toMatchObject({ digest: expect.stringContaining("404") });
  });

  it("generates dynamic metadata with trait label, dataset name, and description on public compare routes", async () => {
    const dataset = getDataset("ukb-saige")!;
    mocks.definitions.mockResolvedValue([
      association({ phenocode: "250.2", phenostring: "Type 2 diabetes" }, true),
    ]);

    const miami = await publicCompareMetadata({
      params: Promise.resolve({ dataset: dataset.id, trait: "250.2" }),
      searchParams: Promise.resolve({}),
    });
    expect(miami).toEqual({
      title: `Type 2 diabetes · Group comparison · ${dataset.name} · PheMesh`,
      description: dataset.description,
    });

    const regional = await publicCompareRegionMetadata({
      params: Promise.resolve({ dataset: dataset.id, trait: "250.2", region: "16:53700000-53900000" }),
      searchParams: Promise.resolve({}),
    });
    expect(regional).toEqual({
      title: `Type 2 diabetes (16:53700000-53900000) · Regional group comparison · ${dataset.name} · PheMesh`,
      description: dataset.description,
    });
  });

  it("falls back cleanly on local compare metadata when no local release is mounted", async () => {
    const miami = await localCompareMetadata({
      params: Promise.resolve({ trait: "bmi/ratio" }),
      searchParams: Promise.resolve({}),
    });
    expect(miami).toEqual({
      title: `bmi/ratio · Group comparison · ${LOCAL_DATASET.name} · PheMesh`,
      description: LOCAL_DATASET.description,
    });

    const regional = await localCompareRegionMetadata({
      params: Promise.resolve({ trait: "bmi", region: "11:5200000-5300000" }),
      searchParams: Promise.resolve({}),
    });
    expect(regional).toEqual({
      title: `bmi (11:5200000-5300000) · Regional group comparison · ${LOCAL_DATASET.name} · PheMesh`,
      description: LOCAL_DATASET.description,
    });
  });

  it("falls back cleanly on public compare metadata when the upstream source is unavailable", async () => {
    const dataset = getDataset("ukb-saige")!;
    mocks.definitions.mockRejectedValueOnce(new PublicSourceError("unavailable", "Source offline"));
    const meta = await publicCompareMetadata({
      params: Promise.resolve({ dataset: dataset.id, trait: "250.2" }),
      searchParams: Promise.resolve({}),
    });
    expect(meta).toEqual({
      title: `250.2 · Group comparison · ${dataset.name} · PheMesh`,
      description: dataset.description,
    });
  });

  it("generates dynamic metadata with trait label and dataset description on interaction routes", async () => {
    const dataset = getDataset("clsa")!;
    const directory = await interactionsDirectoryMetadata({
      params: Promise.resolve({ dataset: dataset.id }),
      searchParams: Promise.resolve({}),
    });
    expect(directory).toEqual({
      title: `Interaction phenotypes · ${dataset.name} · PheMesh`,
      description: dataset.description,
    });

    mocks.interactions.mockResolvedValueOnce([
      {
        ...association({ phenocode: "bmi", phenostring: "Body Mass Index" }, true),
        phenocode: "bmi",
        effectKind: "interaction",
        interaction: "sex",
        stratification: "all.combined",
        stratum: "all-combined",
        groupLabel: "All ancestries · All sexes",
      },
    ]);
    const detail = await interactionTraitMetadata({
      params: Promise.resolve({ dataset: dataset.id, trait: "bmi" }),
      searchParams: Promise.resolve({}),
    });
    expect(detail).toEqual({
      title: `Body Mass Index · Interaction results · ${dataset.name} · PheMesh`,
      description: dataset.description,
    });

    mocks.interactions.mockRejectedValueOnce(new PublicSourceError("unavailable", "Source offline"));
    const fallback = await interactionTraitMetadata({
      params: Promise.resolve({ dataset: dataset.id, trait: "bmi" }),
      searchParams: Promise.resolve({}),
    });
    expect(fallback).toEqual({
      title: `bmi · Interaction results · ${dataset.name} · PheMesh`,
      description: dataset.description,
    });
  });
});
