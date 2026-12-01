import { cleanup, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CapabilityResult, SearchParamRecord } from "@/features/visualizations-next/contracts";
import type { FilteredWorkspaceData } from "@/features/visualizations-next/phenotype/filtered/contracts";
import { SAMPLE_LOOKUP, SECOND_RELEASE_LOOKUP } from "@/lib/ancestry-fixtures";

/* The page is an async server component: every data module it reads is replaced
   by a seam, so what is under test is the page's own decisions (what it asks the
   loaders for, what it does when they throw, what it tells the explorer). */
const mocks = vi.hoisted(() => ({
  getTraitSeries: vi.fn(),
  getReleaseId: vi.fn(),
  loadTraitLoci: vi.fn(),
  relatedLinks: vi.fn(),
  loadFilteredManhattanWorkspace: vi.fn(),
  refresh: vi.fn(),
  /** Which release's strata the page is served: set per test, the sample's by default. */
  ancestries: { current: null as unknown as import("@/lib/ancestry").AncestryLookup },
}));

vi.mock("@/lib/pheweb/queries", async () => {
  return { getTraitSeries: mocks.getTraitSeries, getReleaseId: mocks.getReleaseId, getAncestries: () => mocks.ancestries.current };
});
vi.mock("@/lib/pheweb/provenance", async (original) => ({
  ...await original<typeof import("@/lib/pheweb/provenance")>(),
  getDatasetProvenance: () => ({ datasetId: "local", releaseId: "rel-test", releaseKind: "live_fingerprint" }),
}));
vi.mock("@/features/phenotype-page/server", () => ({
  LOCI_CAP: 200,
  loadTraitLoci: mocks.loadTraitLoci,
  relatedLinks: mocks.relatedLinks,
}));
vi.mock("@/features/visualizations-next/phenotype/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/visualizations-next/phenotype/server")>()),
  loadFilteredManhattanWorkspace: mocks.loadFilteredManhattanWorkspace,
}));
// `notFound` stays real: its digest is what Next turns into the not-found UI.
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ refresh: mocks.refresh }),
}));
// The client explorer is out of scope here; it reports what the page handed it.
vi.mock("@/features/phenotype-page/phenotype-explorer", () => ({
  PhenotypeExplorer: (props: { trait: string; ancestry: string; initialFocus: string | null; releaseId: string; candidateProvenance?: { snapshotId: string } }) => (
    <div
      data-testid="explorer"
      data-trait={props.trait}
      data-ancestry={props.ancestry}
      data-focus={props.initialFocus ?? ""}
      data-release={props.releaseId}
      data-candidate-snapshot={props.candidateProvenance?.snapshotId}
    />
  ),
}));

import TraitPage, { generateMetadata } from "./page";
import { APP_TITLE, type Ancestry } from "@/lib/constants";
import type { PhewebSeries } from "@/lib/pheweb/catalog";

function series(ancestry: Ancestry, hasAssociation = true, traitLabel = "Body Mass Index"): PhewebSeries {
  return {
    phenocode: `B_${ancestry}`,
    trait: "fan31_bmi",
    ancestry,
    traitLabel,
    category: "Anthropometry",
    numPeaks: hasAssociation ? 2 : 0,
    secondaryNumPeaks: hasAssociation ? 3 : 0,
    gcLambdaAtHundredth: null,
    lambdaGC: 1,
    numVariantsTested: 1_000_000,
    best: hasAssociation
      ? { variantId: "16:53767042:T:C", chrom: "16", pos: 53767042, ref: "T", alt: "C", rsids: [], nearestGenes: ["FTO"], pval: 1e-12 }
      : null,
    bestEffect: null,
  };
}

const WORKSPACE: CapabilityResult<FilteredWorkspaceData> = { status: "unavailable", code: "series_missing", metadata: null };
const ALL_STRATA = [series("all-mega"), series("bangladesh"), series("pakistan")];

async function renderPage(trait = "fan31_bmi", searchParams: SearchParamRecord = {}) {
  return render(await TraitPage({ params: Promise.resolve({ trait }), searchParams: Promise.resolve(searchParams) }));
}

const explorer = () => screen.getByTestId("explorer");
const NOT_FOUND = { digest: "NEXT_HTTP_ERROR_FALLBACK;404" };

beforeEach(() => {
  mocks.ancestries.current = SAMPLE_LOOKUP;
  mocks.getTraitSeries.mockReset().mockReturnValue(ALL_STRATA);
  mocks.getReleaseId.mockReset().mockReturnValue("rel-test");
  mocks.loadTraitLoci.mockReset().mockReturnValue({ loci: [], leadFor: () => null });
  mocks.relatedLinks.mockReset().mockReturnValue([]);
  mocks.loadFilteredManhattanWorkspace.mockReset().mockResolvedValue(WORKSPACE);
  mocks.refresh.mockReset();
});

describe("TraitPage: the loaded page", () => {
  it("shows the phenotype and hands the explorer the stratum, the release and the loaders' results", async () => {
    await renderPage();
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Body Mass Index");
    expect(explorer()).toHaveAttribute("data-trait", "fan31_bmi");
    expect(explorer()).toHaveAttribute("data-ancestry", "all-mega");
    expect(explorer()).toHaveAttribute("data-release", "rel-test");
    expect(explorer().getAttribute("data-candidate-snapshot")).toMatch(/^snapshot-v1-[a-f0-9]{64}$/);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(mocks.loadTraitLoci).toHaveBeenCalledExactlyOnceWith("fan31_bmi", "all-mega");
    expect(mocks.relatedLinks).toHaveBeenCalledExactlyOnceWith("fan31_bmi", "all-mega");
  });

  it("decodes the percent-encoded route param before looking anything up", async () => {
    mocks.getTraitSeries.mockReturnValue(ALL_STRATA.map((row) => ({ ...row, trait: "Type 2 diabetes" })));
    await renderPage("Type%202%20diabetes");
    expect(mocks.getTraitSeries).toHaveBeenCalledWith("Type 2 diabetes");
    expect(explorer()).toHaveAttribute("data-trait", "Type 2 diabetes");
  });

  it("still offers the candidate-loci shortcut, since the table it points at is there", async () => {
    const { container } = await renderPage();
    expect(container.querySelector('a[href="#candidate-loci"]')).toBeInTheDocument();
  });
});

describe("TraitPage: ?focus=", () => {
  it("hands the explorer the CANONICAL id for an alias, so a real candidate locus is not 'not a candidate locus'", async () => {
    await renderPage("fan31_bmi", { focus: "chr15-48134287-A-G" });
    expect(explorer()).toHaveAttribute("data-focus", "15:48134287:A:G");
    expect(mocks.loadFilteredManhattanWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({ trait: "fan31_bmi", ancestry: "all-mega", focus: "15:48134287:A:G" }),
    );
  });

  it("leaves a canonical id, an unparsable one and an absent one as they are", async () => {
    await renderPage("fan31_bmi", { focus: "15:48134287:A:G" });
    expect(explorer()).toHaveAttribute("data-focus", "15:48134287:A:G");
    cleanup();

    await renderPage("fan31_bmi", { focus: "not-a-variant" });
    expect(explorer()).toHaveAttribute("data-focus", "not-a-variant");
    cleanup();

    await renderPage("fan31_bmi", {});
    expect(explorer()).toHaveAttribute("data-focus", "");
    expect(mocks.loadFilteredManhattanWorkspace).toHaveBeenLastCalledWith(expect.objectContaining({ focus: null }));
  });
});

describe("TraitPage: when the data layer fails", () => {
  const COPY = "Association data is temporarily unavailable. Please retry.";

  function expectUnavailable() {
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(COPY);
    expect(alert).toHaveTextContent("association_data_unavailable");
    expect(screen.getByRole("button", { name: "Retry" })).toBeInTheDocument();
    // The phenotype is still named (its label is in memory), and nothing of the loaded page is shown.
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Body Mass Index");
    expect(screen.queryByTestId("explorer")).not.toBeInTheDocument();
    expect(document.querySelector('a[href="#candidate-loci"]')).not.toBeInTheDocument();
  }

  it("renders the route-level 'temporarily unavailable' card when the loci cannot be read", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.loadTraitLoci.mockImplementation(() => {
      throw new Error("top hits unreadable");
    });
    await renderPage();
    expectUnavailable();
    expect(log).toHaveBeenCalledWith("[page-data:phenotype]", expect.objectContaining({ message: "top hits unreadable" }));
  });

  it("renders it too when the plot's source throws something the loader does not classify", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.loadFilteredManhattanWorkspace.mockRejectedValue(new Error("scan failed"));
    await renderPage();
    expectUnavailable();
    expect(log).toHaveBeenCalledWith("[page-data:phenotype]", expect.objectContaining({ message: "scan failed" }));
  });

  it("renders it when the release id cannot be read either: everything that reads the release is inside the boundary", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.getReleaseId.mockImplementation(() => {
      throw new Error("catalog gone");
    });
    await renderPage();
    expectUnavailable();
  });

  it("keeps the requested stratum's label in the hero, not another's", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.getTraitSeries.mockReturnValue([series("all-mega", true, "BMI (all)"), series("pakistan", true, "BMI (Pakistan)")]);
    mocks.loadTraitLoci.mockImplementation(() => {
      throw new Error("boom");
    });
    await renderPage("fan31_bmi", { ancestry: "pakistan" });
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("BMI (Pakistan)");
  });

  it("keeps its own state for a release that cannot be read at all", async () => {
    mocks.getTraitSeries.mockImplementation(() => {
      throw Object.assign(new Error("PheWeb data is not readable"), { code: "NO_VALID_RELEASE" });
    });
    const { container } = await renderPage();
    expect(container.querySelector('[data-capability-code="no_valid_release"]')).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
    expect(mocks.loadTraitLoci).not.toHaveBeenCalled();
  });

  it("lets any other failure to read the catalog through, to the error boundary", async () => {
    mocks.getTraitSeries.mockImplementation(() => {
      throw new TypeError("a bug, not an outage");
    });
    await expect(renderPage()).rejects.toThrow("a bug, not an outage");
  });
});

describe("TraitPage: a stratum that cannot be shown", () => {
  it("shows the requested stratum, with no notice, when it has an association", async () => {
    await renderPage("fan31_bmi", { ancestry: "pakistan" });
    expect(explorer()).toHaveAttribute("data-ancestry", "pakistan");
    expect(screen.queryByText(/Showing .* instead/)).not.toBeInTheDocument();
  });

  it("says so when the stratum was never analysed, and shows the first one that was", async () => {
    await renderPage("fan31_bmi", { ancestry: "srilanka" });
    expect(explorer()).toHaveAttribute("data-ancestry", "all-mega");
    expect(screen.getByText("No Sri Lanka result exists for this phenotype in this release. Showing All-mega instead.")).toBeInTheDocument();
  });

  it("says so, differently, when it was analysed but returned no association, and does not land on it", async () => {
    mocks.getTraitSeries.mockReturnValue([series("all-mega"), series("bangladesh", false), series("pakistan")]);
    await renderPage("fan31_bmi", { ancestry: "bangladesh" });
    expect(explorer()).toHaveAttribute("data-ancestry", "all-mega");
    expect(
      screen.getByText("Bangladesh was analyzed for this phenotype but returned no association. Showing All-mega instead."),
    ).toBeInTheDocument();
  });

  it("opens on the first stratum that has an association when none was asked for", async () => {
    mocks.getTraitSeries.mockReturnValue([series("all-mega", false), series("bangladesh")]);
    await renderPage();
    expect(explorer()).toHaveAttribute("data-ancestry", "bangladesh");
    expect(screen.queryByText(/Showing .* instead/)).not.toBeInTheDocument();
  });

  it("ignores a ?ancestry= that names no stratum, as it does an absent one", async () => {
    await renderPage("fan31_bmi", { ancestry: "chinese" });
    expect(explorer()).toHaveAttribute("data-ancestry", "all-mega");
    expect(screen.queryByText(/Showing .* instead/)).not.toBeInTheDocument();
  });

  describe("on a release with other strata", () => {
    const CMIT = [series("chinese"), series("malay", true, "BMI (Malay)"), series("trans")];

    beforeEach(() => {
      mocks.ancestries.current = SECOND_RELEASE_LOOKUP;
      mocks.getTraitSeries.mockReturnValue(CMIT);
    });

    it("honours a stratum that release has and the sample does not", async () => {
      await renderPage("fan31_bmi", { ancestry: "malay" });
      expect(explorer()).toHaveAttribute("data-ancestry", "malay");
      expect(mocks.loadTraitLoci).toHaveBeenCalledExactlyOnceWith("fan31_bmi", "malay");
      expect(screen.queryByText(/Showing .* instead/)).not.toBeInTheDocument();
    });

    it("ignores one that only the sample has, as it would any name that is no stratum", async () => {
      await renderPage("fan31_bmi", { ancestry: "bangladesh" });
      expect(explorer()).toHaveAttribute("data-ancestry", "chinese");
      expect(screen.queryByText(/Showing .* instead/)).not.toBeInTheDocument();
    });

    it("opens on that release's first stratum, in its order, and names the tiles by its labels", async () => {
      await renderPage();
      expect(explorer()).toHaveAttribute("data-ancestry", "chinese");
      expect(screen.getByRole("navigation", { name: "Ancestry" })).toHaveTextContent(/Chinese.*Malay.*Indian.*Trans-ethnic/);
      expect(screen.queryByText(/Bangladesh|Pakistan|Sri Lanka|All-mega/)).not.toBeInTheDocument();
    });

    it("says in that release's words that a stratum it has was never run for this phenotype", async () => {
      await renderPage("fan31_bmi", { ancestry: "indian" });
      expect(screen.getByRole("status")).toHaveTextContent("No Indian result exists for this phenotype in this release. Showing Chinese instead.");
    });
  });
});

describe("TraitPage: unknown trait", () => {
  it("throws the framework's not-found, and reads no data, for a trait with no series", async () => {
    mocks.getTraitSeries.mockReturnValue([]);
    await expect(renderPage("not_a_trait")).rejects.toMatchObject(NOT_FOUND);
    expect(mocks.loadTraitLoci).not.toHaveBeenCalled();
    expect(mocks.loadFilteredManhattanWorkspace).not.toHaveBeenCalled();
  });

  it("is a not-found, never the 'temporarily unavailable' card: the boundary must not swallow it", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.getTraitSeries.mockReturnValue([]);
    await expect(renderPage("not_a_trait")).rejects.toMatchObject(NOT_FOUND);
    expect(log).not.toHaveBeenCalled();
  });
});

describe("generateMetadata", () => {
  const meta = (trait: string) => generateMetadata({ params: Promise.resolve({ trait }) });

  it("titles the tab with the phenotype's label, in the 'Page · Site' form", async () => {
    await expect(meta("fan31_bmi")).resolves.toMatchObject({
      title: `Body Mass Index · ${APP_TITLE}`,
      openGraph: { title: `Body Mass Index · ${APP_TITLE}`, siteName: APP_TITLE, type: "website" },
      twitter: { card: "summary", title: `Body Mass Index · ${APP_TITLE}` },
    });
    expect(mocks.getTraitSeries).toHaveBeenCalledWith("fan31_bmi");
  });

  it("looks the trait up decoded", async () => {
    await meta("Type 2 diabetes");
    expect(mocks.getTraitSeries).toHaveBeenCalledWith("Type 2 diabetes");
  });

  it("falls back to the site title for a trait the release does not have", async () => {
    mocks.getTraitSeries.mockReturnValue([]);
    await expect(meta("not_a_trait")).resolves.toMatchObject({
      title: APP_TITLE,
      openGraph: { title: APP_TITLE, siteName: APP_TITLE, type: "website" },
      twitter: { card: "summary", title: APP_TITLE },
    });
  });

  it("falls back to the site title when no release can be read; the page itself says why", async () => {
    mocks.getTraitSeries.mockImplementation(() => {
      throw Object.assign(new Error("PheWeb data is not readable"), { code: "NO_VALID_RELEASE" });
    });
    await expect(meta("fan31_bmi")).resolves.toMatchObject({
      title: APP_TITLE,
      openGraph: { title: APP_TITLE, siteName: APP_TITLE, type: "website" },
      twitter: { card: "summary", title: APP_TITLE },
    });
  });

  it("does not swallow any other failure", async () => {
    mocks.getTraitSeries.mockImplementation(() => {
      throw new TypeError("a bug, not an outage");
    });
    await expect(meta("fan31_bmi")).rejects.toThrow("a bug, not an outage");
  });
});
