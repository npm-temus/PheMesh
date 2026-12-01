import { Writable } from "node:stream";
import { isValidElement, Suspense, type AnchorHTMLAttributes, type ReactNode } from "react";
import { renderToPipeableStream, renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const source = vi.hoisted(() => ({ publicSearch: vi.fn(), publicVariant: vi.fn(), publicStrata: vi.fn() }));
vi.mock("@/lib/pheweb/public-source", async (original) => ({
  ...await original<typeof import("../src/lib/pheweb/public-source")>(),
  publicSearch: source.publicSearch,
  publicVariant: source.publicVariant,
  publicStrata: source.publicStrata,
}));
const local = vi.hoisted(() => ({
  searchAutocomplete: vi.fn(),
  variantPhewas: vi.fn(),
  hasLocalRelease: vi.fn(() => true),
}));
vi.mock("@/lib/pheweb/autocomplete", () => ({ searchAutocomplete: local.searchAutocomplete }));
vi.mock("@/lib/pheweb/tabix", () => ({ variantPhewas: local.variantPhewas }));
vi.mock("@/lib/pheweb/paths", async (original) => ({
  ...await original<typeof import("../src/lib/pheweb/paths")>(),
  hasLocalRelease: local.hasLocalRelease,
}));
vi.mock("@/lib/pheweb/local-dataset", async () => {
  const { LOCAL_DATASET } = await import("../src/lib/datasets");
  return { getLocalDataset: () => ({ ...LOCAL_DATASET, participants: "12,345" }) };
});
// Outside the App Router these have no router to talk to; what they render is all this reads.
vi.mock("next/link", () => ({
  default: (props: AnchorHTMLAttributes<HTMLAnchorElement> & { prefetch?: boolean }) => {
    const anchor = { ...props };
    delete anchor.prefetch;
    return <a {...anchor} />;
  },
}));
// The shared search box is a client component that needs the router; its own tests cover it.
vi.mock("../src/features/global-search/search-box", () => ({
  GlobalSearchBox: ({ initialQuery, initialError }: { initialQuery: string; initialError?: string | null }) => (
    <>
      <input type="search" defaultValue={initialQuery} />
      {initialError ? <p role="alert">{initialError}</p> : null}
    </>
  ),
}));

import GlobalSearchRoute from "../src/app/(site)/search/page";
import {
  holdingsLine,
  renderGlobalSearchPage,
  ResultBody,
  retrievedLabel,
  startSearches,
} from "../src/features/global-search/page";
import { isNumericFigure, orderDatasets, sourceFacts, sourceLabel, toDirectoryItems } from "../src/features/global-search/format";
import { searchQuery } from "../src/features/global-search/query";
import { DISPLAY_DEADLINE_MS, searchDataset } from "../src/features/global-search/server";
import { DATASETS, LOCAL_DATASET, getDataset } from "../src/lib/datasets";
import { NoValidReleaseError } from "../src/lib/pheweb/paths";
import { recordSourceReceipt } from "../src/lib/pheweb/provenance";
import { PublicSourceError } from "../src/lib/pheweb/public-http";
import { InvalidPublicData } from "../src/lib/pheweb/public-model";

const hrc = getDataset("ukb-saige")!;
const clsa = getDataset("clsa")!;
const publicDatasets = DATASETS.filter((dataset) => dataset.source === "public");

/** The whole page, every boundary settled, as the HTML a browser ends up with. */
async function pageHtml(query: string | undefined): Promise<string> {
  const tree = await renderGlobalSearchPage({ query });
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    const sink = new Writable({
      write(chunk, _encoding, done) {
        chunks.push(Buffer.from(chunk));
        done();
      },
      final(done) {
        resolve(Buffer.concat(chunks).toString("utf8"));
        done();
      },
    });
    // Large enough that no boundary is moved out of its row: each answer is read where it renders.
    const { pipe } = renderToPipeableStream(tree, { progressiveChunkSize: 1e9, onAllReady: () => pipe(sink), onError: reject });
  });
}

/** What a reader sees: the markup and React's text separators removed. */
const textOf = (html: string) => html.replace(/<[^>]+>/g, "");

/** One dataset's row of the page, by the anchor the summary jumps to. */
function rowOf(html: string, id: string): string {
  const start = html.indexOf(`id="dataset-${id}"`);
  expect(start).toBeGreaterThan(-1);
  const end = html.indexOf('id="dataset-', start + 1);
  return html.slice(start, end === -1 ? undefined : end);
}

/** Dataset IDs in the exact order their rows appear in the rendered HTML. */
function rowOrderOf(html: string): string[] {
  return [...html.matchAll(/<tr id="dataset-([^"]+)"/g)].map((match) => match[1]);
}

beforeEach(() => {
  source.publicSearch.mockReset().mockResolvedValue([]);
  source.publicVariant.mockReset().mockRejectedValue(new PublicSourceError("not_found", "absent"));
  source.publicStrata.mockReset().mockResolvedValue([
    { id: "all-combined", label: "All ancestries · All sexes", color: "#584199", pooled: false, sourceCode: "all.combined" },
  ]);
  local.searchAutocomplete.mockReset().mockReturnValue([]);
  local.variantPhewas.mockReset().mockResolvedValue(null);
  local.hasLocalRelease.mockReset().mockReturnValue(true);
});
afterEach(() => {
  vi.useRealTimers();
});

describe("searchQuery", () => {
  it("trims, and names why a text cannot be searched", () => {
    expect(searchQuery("  TCF7L2 ")).toEqual({ text: "TCF7L2" });
    expect(searchQuery(undefined)).toEqual({ problem: "empty" });
    expect(searchQuery("   ")).toEqual({ problem: "empty" });
    expect(searchQuery("a")).toEqual({ problem: "short" });
    expect(searchQuery("a".repeat(128))).toEqual({ text: "a".repeat(128) });
    expect(searchQuery("a".repeat(129))).toEqual({ problem: "long" });
  });
});

describe("searchDataset", () => {
  it("keeps a public source's rows and the dataset-scoped destinations it built", async () => {
    source.publicSearch.mockResolvedValue([
      { type: "gene", value: "TCF7L2", label: "TCF7L2", href: "/datasets/ukb-saige/gene/TCF7L2" },
      { type: "trait", value: "250.2", label: "Type 2 diabetes (250.2)", href: "/datasets/ukb-saige/pheno/250.2" },
    ]);
    expect(await searchDataset(hrc, "tcf")).toEqual({
      status: "ready",
      retrievedAt: null,
      rows: [
        { kind: "gene", label: "TCF7L2", detail: null, href: "/datasets/ukb-saige/gene/TCF7L2" },
        { kind: "trait", label: "Type 2 diabetes (250.2)", detail: null, href: "/datasets/ukb-saige/pheno/250.2" },
      ],
    });
    expect(source.publicSearch).toHaveBeenCalledExactlyOnceWith(hrc, "tcf");
    expect(local.searchAutocomplete).not.toHaveBeenCalled();
  });

  it("reports when the source was actually asked, which a cached answer keeps", async () => {
    source.publicSearch.mockImplementation(async () => {
      recordSourceReceipt({ sourceId: "a", contentDigest: "1", retrievedAt: "2026-11-11T06:10:00.000Z", identityKind: "content" });
      recordSourceReceipt({ sourceId: "b", contentDigest: "2", retrievedAt: "2026-11-11T06:02:00.000Z", identityKind: "content" });
      return [];
    });
    expect(await searchDataset(hrc, "tnf")).toEqual({ status: "ready", rows: [], retrievedAt: "2026-11-11T06:02:00.000Z" });
    // One dataset's receipts are its own: nothing leaks into the next search.
    source.publicSearch.mockResolvedValue([]);
    expect(await searchDataset(clsa, "tnf")).toMatchObject({ retrievedAt: null });
  });

  it("keeps only the rsID that was asked for when the source completes it into others", async () => {
    const row = (rsid: string, id: string) => ({ type: "variant" as const, value: id, label: `${rsid} (${id})`, href: `/datasets/ukb-saige/variant/${encodeURIComponent(id)}` });
    source.publicSearch.mockResolvedValue([row("rs7903146", "10:114758349-C-T"), row("rs79031462", "8:121162349-T-G"), row("rs79031465", "15:87338559-T-C")]);
    expect((await searchDataset(hrc, "RS7903146") as { rows: { label: string }[] }).rows.map((found) => found.label)).toEqual(["rs7903146 (10:114758349-C-T)"]);
    // Absent, its neighbours are what there is to show.
    expect((await searchDataset(hrc, "rs790314") as { rows: unknown[] }).rows).toHaveLength(3);
    local.searchAutocomplete.mockReturnValue([
      { kind: "variant", value: "11:5226943:C:T", label: "rs33950507", extra: "11:5226943:C:T" },
      { kind: "variant", value: "1:5:A:G", label: "rs339505071", extra: "1:5:A:G" },
    ]);
    expect((await searchDataset(LOCAL_DATASET, "rs33950507") as { rows: { label: string }[] }).rows.map((found) => found.label)).toEqual(["rs33950507"]);
  });

  it("asks each public dataset whether it holds a typed variant, on that dataset's own identifiers", async () => {
    source.publicVariant.mockResolvedValue({
      identity: { rsids: "rs7903146,rs1" },
      rows: [{ pval: 1e-9 }, { pval: 0 }, { pval: null }],
    });
    expect(await searchDataset(hrc, "chr10-114758349-c-t")).toEqual({
      status: "ready",
      retrievedAt: null,
      rows: [{ kind: "variant", label: "10:114758349:C:T", detail: "rs7903146, rs1 · 2 association results", href: "/datasets/ukb-saige/variant/10%3A114758349%3AC%3AT" }],
    });
    expect(source.publicVariant).toHaveBeenCalledExactlyOnceWith(hrc, "10-114758349-C-T");
    expect(source.publicSearch).not.toHaveBeenCalled();
    source.publicVariant.mockRejectedValueOnce(new PublicSourceError("not_found", "absent"));
    expect(await searchDataset(clsa, "10:114758349:C:T")).toEqual({ status: "ready", rows: [], retrievedAt: null });
    source.publicVariant.mockRejectedValueOnce(new PublicSourceError("unavailable", "offline"));
    expect(await searchDataset(clsa, "10:114758349:C:T")).toEqual({ status: "unavailable" });
  });

  it("queries all PheWeb 2 strata in parallel for typed-variant lookups and aggregates hits cleanly", async () => {
    source.publicStrata.mockResolvedValueOnce([
      { id: "all-combined", label: "All ancestries · All sexes", color: "#584199", pooled: false, sourceCode: "all.combined" },
      { id: "european-female", label: "European ancestry · Female", color: "#123456", pooled: false, sourceCode: "european.female" },
      { id: "european-male", label: "European ancestry · Male", color: "#654321", pooled: false, sourceCode: "european.male" },
    ]);
    source.publicVariant
      .mockRejectedValueOnce(new PublicSourceError("not_found", "absent in combined"))
      .mockResolvedValueOnce({ identity: { rsids: "rs7903146" }, rows: [{ pval: 1e-8 }, { pval: null }] })
      .mockResolvedValueOnce({ identity: { rsids: "rs7903146,rs2" }, rows: [{ pval: 2e-5 }, { pval: 3e-4 }] });

    expect(await searchDataset(clsa, "10:114758349:C:T")).toEqual({
      status: "ready",
      retrievedAt: null,
      rows: [{
        kind: "variant",
        label: "10:114758349:C:T",
        detail: "rs7903146, rs2 · 3 association results",
        href: "/datasets/clsa/variant/10%3A114758349%3AC%3AT",
      }],
    });
    expect(source.publicVariant.mock.calls).toEqual([
      [clsa, "10-114758349-C-T", "all.combined"],
      [clsa, "10-114758349-C-T", "european.female"],
      [clsa, "10-114758349-C-T", "european.male"],
    ]);
  });

  it("returns no_data immediately for local datasets whose genome build is not GRCh38", async () => {
    const unconfirmed = { ...LOCAL_DATASET, genomeBuild: null };
    const grch37 = { ...LOCAL_DATASET, genomeBuild: "GRCh37" as const };
    expect(await searchDataset(unconfirmed, "11-5226943-C-T")).toEqual({ status: "no_data" });
    expect(await searchDataset(unconfirmed, "HBB")).toEqual({ status: "no_data" });
    expect(await searchDataset(grch37, "HBB")).toEqual({ status: "no_data" });
    expect(local.variantPhewas).not.toHaveBeenCalled();
    expect(local.searchAutocomplete).not.toHaveBeenCalled();
  });

  it("looks a typed variant up in the local release with one seek", async () => {
    local.variantPhewas.mockResolvedValueOnce({ rsids: [], cells: [{}] });
    expect(await searchDataset(LOCAL_DATASET, "11-5226943-C-T")).toEqual({
      status: "ready",
      retrievedAt: null,
      rows: [{ kind: "variant", label: "11:5226943:C:T", detail: "1 association result", href: "/variant/11%3A5226943%3AC%3AT" }],
    });
    expect(local.variantPhewas).toHaveBeenCalledExactlyOnceWith({ chrom: "11", pos: 5226943, ref: "C", alt: "T" });
    expect(await searchDataset(LOCAL_DATASET, "11-5226943-C-T")).toEqual({ status: "ready", rows: [], retrievedAt: null });
    expect(local.searchAutocomplete).not.toHaveBeenCalled();
  });

  it("looks canonical empty-allele indels up in the local release and returns empty rows when absent", async () => {
    local.searchAutocomplete.mockReturnValue([{ kind: "variant", value: "1:999999999:C:", label: "1:999999999:C:", extra: null }]);
    expect(await searchDataset(LOCAL_DATASET, "1:999999999:C:")).toEqual({ status: "ready", rows: [], retrievedAt: null });
    expect(local.variantPhewas).toHaveBeenCalledExactlyOnceWith({ chrom: "1", pos: 999999999, ref: "C", alt: "" });
    expect(local.searchAutocomplete).not.toHaveBeenCalled();

    local.variantPhewas.mockResolvedValueOnce({ rsids: [], cells: [{}, {}] });
    expect(await searchDataset(LOCAL_DATASET, "1:999999999::AT")).toEqual({
      status: "ready",
      retrievedAt: null,
      rows: [{ kind: "variant", label: "1:999999999::AT", detail: "2 association results", href: "/variant/1%3A999999999%3A%3AAT" }],
    });
    expect(local.variantPhewas).toHaveBeenLastCalledWith({ chrom: "1", pos: 999999999, ref: "", alt: "AT" });
    expect(local.searchAutocomplete).not.toHaveBeenCalled();
  });

  it("turns each source failure into that dataset's own state", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    source.publicSearch.mockRejectedValueOnce(new PublicSourceError("unavailable", "offline"));
    expect(await searchDataset(hrc, "TNF")).toEqual({ status: "unavailable" });
    source.publicSearch.mockRejectedValueOnce(new PublicSourceError("not_found", "none"));
    expect(await searchDataset(hrc, "TNF")).toEqual({ status: "ready", rows: [], retrievedAt: null });
    source.publicSearch.mockRejectedValueOnce(new InvalidPublicData());
    expect(await searchDataset(clsa, "TNF")).toEqual({ status: "invalid" });
    source.publicSearch.mockRejectedValueOnce(new TypeError("unexpected"));
    expect(await searchDataset(clsa, "TNF")).toEqual({ status: "unavailable" });
  });

  it("gives the local dataset's rows their own destinations and drops one it cannot trust", async () => {
    local.searchAutocomplete.mockReturnValue([
      { kind: "trait", value: "fan31_bmi", label: "BMI", extra: "Anthropometry" },
      { kind: "gene", value: "HBB", label: "HBB", extra: "chr11" },
      { kind: "variant", value: "11:5226943:C:T", label: "rs33950507", extra: "11:5226943:C:T" },
      { kind: "domain", value: "Anthropometry", label: "Anthropometry", extra: "9 phenotypes", href: "/phenotypes?cat=Anthropometry" },
      { kind: "locus", value: "x", label: "elsewhere", extra: null, href: "//evil.example/region" },
      { kind: "locus", value: "x2", label: "backslash", extra: null, href: "/\\evil.example/region" },
      { kind: "locus", value: "x3", label: "dotdot", extra: null, href: "/.//evil.example/region" },
      { kind: "locus", value: "x4", label: "root", extra: null, href: "/" },
      { kind: "locus", value: "y", label: "no destination", extra: null },
    ]);
    expect(await searchDataset(LOCAL_DATASET, "bmi")).toEqual({
      status: "ready",
      retrievedAt: null,
      rows: [
        { kind: "trait", label: "BMI", detail: "Anthropometry", href: "/pheno/fan31_bmi" },
        { kind: "gene", label: "HBB", detail: "chr11", href: "/gene/HBB" },
        { kind: "variant", label: "rs33950507", detail: "11:5226943:C:T", href: "/variant/11%3A5226943%3AC%3AT" },
        { kind: "domain", label: "Anthropometry", detail: "9 phenotypes", href: "/phenotypes?cat=Anthropometry" },
      ],
    });
    expect(local.searchAutocomplete).toHaveBeenCalledExactlyOnceWith("bmi", 25, undefined, "GRCh38");
    expect(source.publicSearch).not.toHaveBeenCalled();
  });

  it("reports an unmounted local release as no data, and any other local fault as unavailable", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    local.searchAutocomplete.mockImplementationOnce(() => { throw new NoValidReleaseError("nothing mounted"); });
    expect(await searchDataset(LOCAL_DATASET, "bmi")).toEqual({ status: "no_data" });
    local.searchAutocomplete.mockImplementationOnce(() => { throw new Error("disk"); });
    expect(await searchDataset(LOCAL_DATASET, "bmi")).toEqual({ status: "unavailable" });
  });

  it("stops waiting at the display deadline without failing when the source answers later", async () => {
    vi.useFakeTimers();
    let fail!: (error: Error) => void;
    source.publicSearch.mockReturnValue(new Promise((_resolve, reject) => { fail = reject; }));
    const answer = searchDataset(hrc, "TNF");
    await vi.advanceTimersByTimeAsync(DISPLAY_DEADLINE_MS - 1);
    let settled = false;
    void answer.then(() => { settled = true; });
    await Promise.resolve();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await answer).toEqual({ status: "slow" });
    // The abandoned request settling afterwards is handled, not an unhandled rejection.
    fail(new PublicSourceError("unavailable", "late"));
    await vi.advanceTimersByTimeAsync(0);
  });
});

describe("starting the searches", () => {
  it("asks every dataset before any has answered and yields before local sync reads", async () => {
    const order: string[] = [];
    source.publicSearch.mockImplementation(async (dataset: { id: string }) => {
      order.push(`public:${dataset.id}`);
      return [];
    });
    local.searchAutocomplete.mockImplementation(() => {
      order.push("local");
      return [];
    });

    const answers = startSearches(DATASETS, "HBB");
    expect([...answers.keys()]).toEqual(DATASETS.map((dataset) => dataset.id));
    expect(answers.get("local")).toBeInstanceOf(Promise);
    // Public fetches launch synchronously before local sync reads run on the next microtask.
    expect(local.searchAutocomplete).not.toHaveBeenCalled();
    expect(source.publicSearch).toHaveBeenCalledTimes(publicDatasets.length);

    await answers.get("local");
    expect(local.searchAutocomplete).toHaveBeenCalledTimes(1);
    expect(order.slice(0, publicDatasets.length)).toEqual(publicDatasets.map((dataset) => `public:${dataset.id}`));
    expect(order[order.length - 1]).toBe("local");
  });
});

describe("where a dataset's data comes from", () => {
  it("names the source and provenance facts without repetition", () => {
    const finngen = getDataset("finngen-r13")!;
    expect(sourceLabel(hrc)).toBe("pheweb.org/UKB-SAIGE");
    expect(sourceLabel(getDataset("bbj")!)).toBe("pheweb.jp");
    expect(sourceLabel(clsa)).toBe("clsa-pheweb.cerc-genomic-medicine.ca");
    expect(sourceLabel(finngen)).toBe("r13.finngen.fi");
    expect(sourceLabel(LOCAL_DATASET)).toBe("Mounted on this server");
    expect(sourceFacts(hrc)).toBe("Live · PheWeb 1 · Public");
    expect(sourceFacts(clsa)).toBe("Live · PheWeb 2 · Public");
    expect(sourceFacts(finngen)).toBe("Live · FinnGen · Public");
    expect(sourceFacts(LOCAL_DATASET)).toBe("Local release");
  });

  it("orders public datasets first without mutating DATASETS", () => {
    expect(DATASETS[0]).toBe(LOCAL_DATASET);
    const ordered = orderDatasets(DATASETS);
    expect(ordered.map((dataset) => dataset.id)).toEqual([...publicDatasets.map((dataset) => dataset.id), "local"]);
    expect(DATASETS[0]).toBe(LOCAL_DATASET);
  });

  it("projects directory items with coverage, ancestry, and modality", () => {
    const datasets = DATASETS.map((entry) => (entry.source === "local" ? { ...entry, participants: "12,345" } : entry));
    const items = toDirectoryItems(orderDatasets(datasets));
    expect(items.find((item) => item.id === "local")!.coverage.participants).toBe("12,345");
    expect(items.find((item) => item.id === "ukb-saige")!.coverage).toEqual({
      phenotypes: "~1,400",
      variants: "20 million",
      participants: "~400,000",
    });
    expect(items.find((item) => item.id === "finngen-r13")).toMatchObject({
      ancestryGroup: "European",
      modality: "EHR & Disease",
      apiLabel: "FinnGen",
    });
    expect(isNumericFigure("~1,400")).toBe(true);
    expect(isNumericFigure("12,345")).toBe(true);
    expect(isNumericFigure("Live catalog")).toBe(false);
    expect(isNumericFigure("Varies by phenotype")).toBe(false);
  });

  it("summarises what a dataset holds from its figures only", () => {
    expect(holdingsLine(hrc)).toBe("~1,400 phenotypes · 20 million variants · ~400,000 participants");
    expect(holdingsLine(getDataset("mgi-biovu")!)).toBe("~70 phenotypes · 800,000 variants");
    expect(holdingsLine(clsa)).toBe("26,622 participants");
    // "Live catalog" and "Varies by phenotype" are not figures.
    expect(holdingsLine(getDataset("bbj")!)).toBeNull();
  });

  it("dates an answer from when the source was asked", () => {
    const now = Date.parse("2026-11-11T06:30:00.000Z");
    expect(retrievedLabel("2026-11-11T06:29:30.000Z", now)).toBe("Asked just now");
    expect(retrievedLabel("2026-11-11T06:18:10.000Z", now)).toBe("Asked 11 min ago, kept for up to an hour");
    // A clock that disagrees must not produce a negative age.
    expect(retrievedLabel("2026-11-11T06:31:00.000Z", now)).toBe("Asked just now");
  });
});

describe("all-datasets search page", () => {
  it("asks every dataset including local, places public rows first, and links every match", async () => {
    source.publicSearch.mockImplementation(async (dataset: { id: string; shortName: string }) => [
      { type: "gene", value: "TCF7L2", label: `TCF7L2 in ${dataset.shortName}`, href: `/datasets/${dataset.id}/gene/TCF7L2` },
    ]);
    local.searchAutocomplete.mockReturnValue([{ kind: "gene", value: "TCF7L2", label: "TCF7L2", extra: "chr10" }]);
    const html = await pageHtml("TCF7L2");
    expect(source.publicSearch.mock.calls.map(([dataset]) => dataset.id)).toEqual(publicDatasets.map((dataset) => dataset.id));
    expect(rowOrderOf(html)).toEqual([...publicDatasets.map((dataset) => dataset.id), "local"]);
    expect(html).not.toContain('aria-label="Breadcrumb"');
    for (const dataset of publicDatasets) {
      const row = rowOf(html, dataset.id);
      expect(row).toContain(`href="/datasets/${dataset.id}/gene/TCF7L2"`);
      expect(textOf(row)).toContain("Found");
    }
    expect(local.searchAutocomplete).toHaveBeenCalledExactlyOnceWith("TCF7L2", 25, undefined, "GRCh38");
    const localRow = rowOf(html, "local");
    expect(localRow).toContain('href="/gene/TCF7L2"');
    expect(localRow).toContain("Mounted on this server");
    expect(localRow).toContain("Local release");
    expect(localRow).toContain("Read for this request");
    expect(localRow).toContain("12,345 participants");
    expect(textOf(html)).toContain(`Found in ${DATASETS.length} of ${DATASETS.length} datasets`);
    // A name is the same on every build, so the coordinate warning has no place here.
    expect(html).not.toContain("names a different site");
  });

  it("shows where each dataset's data comes from, its build and what it holds beside its matches", async () => {
    source.publicSearch.mockImplementation(async (dataset: { id: string }) => {
      if (dataset.id === "bbj") recordSourceReceipt({ sourceId: "bbj", contentDigest: "1", retrievedAt: new Date(Date.now() - 12 * 60_000).toISOString(), identityKind: "content" });
      return [];
    });
    const html = await pageHtml("diabetes");
    const bbj = rowOf(html, "bbj");
    expect(bbj).toContain('href="https://pheweb.jp"');
    expect(bbj).toContain("Live · PheWeb 1 · Public");
    expect(bbj).toContain("Asked 12 min ago, kept for up to an hour");
    expect(textOf(bbj)).toContain("GRCh37");
    expect(rowOf(html, "clsa")).toContain("Live · PheWeb 2 · Public");
    expect(rowOf(html, "finngen-r13")).toContain("Live · FinnGen · Public");
    expect(html).toContain('role="group" aria-label="Filter search results"');
    expect(html).toContain('data-ancestry="East Asian"');
    expect(html).toContain('data-build="GRCh38"');
    expect(html).toContain('data-result-status="none"');
    const hrcRow = rowOf(html, "ukb-saige");
    expect(hrcRow).toContain('href="https://pheweb.org/UKB-SAIGE"');
    expect(hrcRow).toContain("pheweb.org/UKB-SAIGE");
    expect(hrcRow).toContain("~1,400 phenotypes · 20 million variants · ~400,000 participants");
    expect(rowOf(html, "local")).toContain("Local release");
  });

  it("warns that a typed position is build-specific", async () => {
    const html = await pageHtml("10:112998590");
    expect(textOf(html)).toContain("A position names a different site on GRCh37 and on GRCh38. Each dataset looked up 10:112998590 on its own build");
  });

  it.each([
    [undefined, null],
    ["a", "Type at least 2 characters."],
    ["a".repeat(129), "A search can be at most 128 characters."],
  ])("searches nothing for the query %j, and lists the datasets instead", async (query, message) => {
    const html = await pageHtml(query);
    if (message) expect(html).toContain(message);
    expect(source.publicSearch).not.toHaveBeenCalled();
    expect(source.publicVariant).not.toHaveBeenCalled();
    expect(local.searchAutocomplete).not.toHaveBeenCalled();
    expect(html).not.toContain('aria-label="Breadcrumb"');
    expect(html).toContain(`href="/search?q=rs7903146"`);
    expect(rowOrderOf(html)).toEqual([...publicDatasets.map((dataset) => dataset.id), "local"]);
    expect(html.match(/role="status"/g)).toHaveLength(1);
    // The directory: every dataset with its source, build, holdings and accessible action column, and no search columns.
    for (const heading of ["Dataset", "Source", "Build", "Phenotypes", "Variants", "Participants"]) expect(html).toContain(`>${heading}</th>`);
    expect(html).toContain(">Action</span></th>");
    expect(html).not.toContain(">Status</th>");
    const hrcRow = textOf(rowOf(html, "ukb-saige"));
    for (const held of ["pheweb.org/UKB-SAIGE", "GRCh37", "~1,400", "20 million", "~400,000"]) expect(hrcRow).toContain(held);
    expect(textOf(rowOf(html, "clsa"))).toContain("Live catalog");
    expect(textOf(rowOf(html, "local"))).toContain("12,345");
    expect(textOf(html)).toContain(`${DATASETS.length} datasets`);
  });

  it("shows one dataset's outage beside the others' results, and counts both", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    source.publicSearch.mockImplementation(async (dataset: { id: string }) => {
      if (dataset.id === "mgi-biovu") throw new PublicSourceError("unavailable", "offline");
      return dataset.id === "bbj" ? [{ type: "trait", value: "T2D", label: "Type 2 diabetes (T2D)", href: "/datasets/bbj/pheno/T2D" }] : [];
    });
    const html = await pageHtml("diabetes");
    const mgi = textOf(rowOf(html, "mgi-biovu"));
    expect(mgi).toContain("Unavailable");
    expect(mgi).toContain("did not answer.");
    const bbj = rowOf(html, "bbj");
    expect(textOf(bbj)).toContain("Found");
    expect(bbj).toContain('href="/datasets/bbj/pheno/T2D"');
    expect(bbj).toContain('href="/datasets/bbj/phenotypes?q=diabetes"');
    expect(textOf(rowOf(html, "ckb"))).toContain("No match");
    expect(textOf(rowOf(html, "local"))).toContain("No match");
    expect(html.match(/No matches\./g)).toHaveLength(DATASETS.length - 2);
    expect(textOf(html)).toContain(`Found in 1 of ${DATASETS.length} datasets · 1 did not answer`);
  });

  it("keys retrieved Suspense boundaries by dataset and query, omits tabIndex on non-scrollable tableFrame, groups examples, and avoids duplicate row status live regions", async () => {
    const html = await pageHtml("TCF7L2");
    expect(html).toContain('role="group" aria-label="Example searches"');
    expect(html).not.toMatch(/role="region"[^>]*tabindex="0"/i);

    // Confirm only ONE error message is rendered for an invalid URL query (inside GlobalSearchBox).
    const invalidHtml = await pageHtml("a");
    expect(invalidHtml.match(/Type at least 2 characters\./g)).toHaveLength(1);

    // Inspect pending shell HTML: summary has role="status", individual row skeletons do not.
    source.publicSearch.mockReturnValue(new Promise(() => {}));
    const pendingTree = await renderGlobalSearchPage({ query: "TCF7L2" });
    const shellHtml = await new Promise<string>((resolve, reject) => {
      const chunks: Buffer[] = [];
      const sink = new Writable({
        write(chunk, _encoding, done) { chunks.push(Buffer.from(chunk)); done(); },
        final(done) { resolve(Buffer.concat(chunks).toString("utf8")); done(); },
      });
      const { pipe, abort } = renderToPipeableStream(pendingTree, {
        onShellReady: () => { pipe(sink); abort(); },
        onError: () => {},
        onShellError: reject,
      });
    });
    expect(shellHtml.match(/role="status"/g)).toHaveLength(1);
    expect(shellHtml).toContain("Searching UKB HRC…");

    // Walk rendered server component tree to confirm <Suspense key="retrieved:<id>:<text>"> exists.
    const suspenseKeys: string[] = [];
    const expandable = new Set(["ResultRowFor", "DatasetCell", "SourceDetails"]);
    const walk = (node: ReactNode): void => {
      if (Array.isArray(node)) { node.forEach(walk); return; }
      if (!isValidElement(node)) return;
      if (node.type === Suspense && typeof node.key === "string") suspenseKeys.push(node.key);
      if (typeof node.type === "function" && expandable.has(node.type.name)) {
        walk((node.type as (props: unknown) => ReactNode)(node.props));
        return;
      }
      const props = node.props as { children?: ReactNode };
      if (props.children !== undefined) walk(props.children);
    };
    walk(pendingTree);
    for (const dataset of publicDatasets) {
      expect(suspenseKeys).toContain(`retrieved:${dataset.id}:TCF7L2`);
    }
  });

  it("accepts repeated ?q= arrays on the /search route by taking the first value", async () => {
    const tree = await GlobalSearchRoute({ searchParams: Promise.resolve({ q: ["TCF7L2", "second"] }) });
    const html = await new Promise<string>((resolve, reject) => {
      const chunks: Buffer[] = [];
      const sink = new Writable({
        write(chunk, _encoding, done) { chunks.push(Buffer.from(chunk)); done(); },
        final(done) { resolve(Buffer.concat(chunks).toString("utf8")); done(); },
      });
      const { pipe } = renderToPipeableStream(tree, { progressiveChunkSize: 1e9, onAllReady: () => pipe(sink), onError: reject });
    });
    expect(source.publicSearch).toHaveBeenCalledWith(hrc, "TCF7L2");
    expect(html).toContain(">TCF7L2</span>");
  });

  it("omits the local dataset from directory, scope summary, and search fan-out when no local release is mounted", async () => {
    local.hasLocalRelease.mockReturnValue(false);

    const directoryHtml = await pageHtml(undefined);
    expect(rowOrderOf(directoryHtml)).toEqual(publicDatasets.map((dataset) => dataset.id));
    expect(directoryHtml).not.toContain('id="dataset-local"');
    expect(directoryHtml).not.toContain("mounted release");
    expect(textOf(directoryHtml)).toContain(`all ${publicDatasets.length} datasets`);

    const searchHtml = await pageHtml("TCF7L2");
    expect(rowOrderOf(searchHtml)).toEqual(publicDatasets.map((dataset) => dataset.id));
    expect(searchHtml).not.toContain('id="dataset-local"');
    expect(local.searchAutocomplete).not.toHaveBeenCalled();
    expect(textOf(searchHtml)).toContain(`Found in 0 of ${publicDatasets.length} datasets`);
  });
});

describe("one dataset's answer", () => {
  const body = (result: Parameters<typeof ResultBody>[0]["result"]) =>
    renderToStaticMarkup(<ResultBody dataset={hrc} text="TNF alpha" result={result} />);

  it("shows five rows of a kind and says how many it left out", () => {
    const genes = Array.from({ length: 7 }, (_, index) => ({ kind: "gene" as const, label: `GENE${index}`, detail: null, href: `/datasets/ukb-saige/gene/GENE${index}` }));
    const html = body({ status: "ready", retrievedAt: null, rows: [...genes, { kind: "variant", label: "rs1", detail: "1:100:A:G", href: "/datasets/ukb-saige/variant/1" }] });
    expect(html.match(/\/gene\/GENE/g)).toHaveLength(5);
    expect(html).toContain("and 2 more");
    expect(html).toContain("1:100:A:G");
    // Genes come before variants whatever order the source returned them in.
    expect(html.indexOf("Genes")).toBeLessThan(html.indexOf("Variants"));
    expect(html).not.toContain("All matching phenotypes");
  });

  it("renders duplicate-href rows without triggering React duplicate-key errors", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const html = body({
        status: "ready",
        retrievedAt: null,
        rows: [
          { kind: "gene", label: "HLA-DOA", detail: null, href: "/datasets/ukb-saige/gene/HLA-DOA" },
          { kind: "gene", label: "HLA-DOA (alias)", detail: null, href: "/datasets/ukb-saige/gene/HLA-DOA" },
        ],
      });
      expect(html).toContain("HLA-DOA");
      expect(html).toContain("HLA-DOA (alias)");
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it.each([
    ["slow", "Still waiting for this study’s server.", true],
    ["unavailable", "This study’s server did not answer.", true],
    ["invalid", "answered in a format this browser does not read.", false],
    ["no_data", "No data is available for this dataset.", false],
  ] as const)("explains the %s state, offering another try only when one can help", (status, message, retry) => {
    const html = body({ status });
    expect(html).toContain(message);
    expect(html.includes('href="/search?q=TNF+alpha"')).toBe(retry);
  });
});
