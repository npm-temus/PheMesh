import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { heroIdentity } from "@/features/variant-page/hero-identity";
import { VariantHero } from "@/features/variant-page/variant-hero";
import { VariantLookupLinks } from "@/features/variant-page/variant-lookup-links";
import { variantLinksUrl } from "@/features/variant-page/use-variant-links";

const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" }, ...init });

const FOUND = { clinvar: { count: 15 }, pubmed: [{ rsid: "rs334", count: 22 }], openTargets: { id: "11_5227002_T_A" } };

const fetching = (answer: () => Response | Promise<Response>) => vi.fn(async () => answer()) as unknown as typeof fetch & ReturnType<typeof vi.fn>;

const links = (fetchImpl: typeof fetch, over: Partial<Parameters<typeof VariantLookupLinks>[0]> = {}) =>
  render(<VariantLookupLinks genomeBuild="GRCh38" variantId="11:5227002:T:A" chrom="11" pos={5227002} rsids={["rs334"]} fetchImpl={fetchImpl} {...over} />);

describe("variantLinksUrl", () => {
  it("names the variant and each rsID, encoded", () => {
    expect(variantLinksUrl("11:5227002:T:A", ["rs334", "rs1"])).toBe("/api/variant/links?variant=11%3A5227002%3AT%3AA&rsid=rs334&rsid=rs1");
    expect(variantLinksUrl("11:5227002:T:A", [])).toBe("/api/variant/links?variant=11%3A5227002%3AT%3AA");
  });
});

describe("VariantLookupLinks", () => {
  it("shows nothing until the answer comes, and no link for a service that has nothing", async () => {
    const fetchImpl = fetching(() => json({ clinvar: null, pubmed: [], openTargets: null }));
    const { container } = links(fetchImpl);
    expect(container).toBeEmptyDOMElement();
    await waitFor(() => expect(fetchImpl).toHaveBeenCalledOnce());
    expect(container).toBeEmptyDOMElement();
  });

  it("adds Open Targets, PubMed and ClinVar in the old page's order, each in a new tab", async () => {
    links(fetching(() => json(FOUND)));
    const anchors = await screen.findAllByRole("link");
    expect(anchors.map((anchor) => anchor.textContent)).toEqual([
      "Open Targets (opens in a new tab)",
      "PubMed (22 results) (opens in a new tab)",
      "ClinVar (opens in a new tab)",
    ]);
    expect(anchors.map((anchor) => anchor.getAttribute("href"))).toEqual([
      "https://platform.opentargets.org/variant/11_5227002_T_A",
      "https://pubmed.ncbi.nlm.nih.gov/?term=rs334",
      `https://www.ncbi.nlm.nih.gov/clinvar?term=${encodeURIComponent("11[Chromosome] AND 5227002[Base Position for Assembly GRCh38]")}`,
    ]);
    for (const anchor of anchors) {
      expect(anchor).toHaveAttribute("target", "_blank");
      expect(anchor.getAttribute("rel")).toContain("noopener");
    }
  });

  it("says 1 result, not 1 results, and groups the thousands", async () => {
    links(fetching(() => json({ clinvar: null, pubmed: [{ rsid: "rs334", count: 1 }], openTargets: null })));
    expect(await screen.findByRole("link", { name: /^PubMed \(1 result\)/ })).toBeInTheDocument();
  });

  it("names the rsID on each PubMed link when the variant has several, and says nothing of one with no articles", async () => {
    links(fetching(() => json({ clinvar: null, pubmed: [{ rsid: "rs2", count: 1234 }], openTargets: null })), { rsids: ["rs1", "rs2"] });
    expect(await screen.findByRole("link", { name: /^PubMed for rs2 \(1,234 results\)/ })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /rs1/ })).toBeNull();
  });

  it("asks for at most the three rsIDs the page names", async () => {
    const fetchImpl = fetching(() => json(FOUND));
    links(fetchImpl, { rsids: ["rs1", "rs2", "rs3", "rs4", "rs5"] });
    await waitFor(() => expect(fetchImpl).toHaveBeenCalledOnce());
    const url = new URL(String(fetchImpl.mock.calls[0][0]), "http://localhost");
    expect(url.searchParams.getAll("rsid")).toEqual(["rs1", "rs2", "rs3"]);
    expect(url.searchParams.get("variant")).toBe("11:5227002:T:A");
  });

  it("filters invalid ids and deduplicates rsIDs before querying, and disambiguates PubMed only when multiple valid rsIDs remain", async () => {
    const fetchImpl = fetching(() => json({ clinvar: null, pubmed: [{ rsid: "rs334", count: 5 }], openTargets: null }));
    links(fetchImpl, { rsids: ["not-an-rsid", "rs334", "rs334", "bad id"] });
    const link = await screen.findByRole("link", { name: /^PubMed \(5 results\)/ });
    expect(link).toBeInTheDocument();
    const url = new URL(String(fetchImpl.mock.calls[0][0]), "http://localhost");
    expect(url.searchParams.getAll("rsid")).toEqual(["rs334"]);
  });

  it.each([
    ["a server error", () => new Response("down", { status: 502 })],
    ["a body that is not the answer", () => json({ clinvar: "lots", pubmed: "many", openTargets: 7 })],
    ["a body that is not JSON", () => new Response("<html>", { status: 200 })],
  ])("adds nothing, and does not break the page, for %s", async (_label, answer) => {
    const fetchImpl = fetching(answer);
    const { container } = links(fetchImpl);
    await waitFor(() => expect(fetchImpl).toHaveBeenCalledOnce());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(container).toBeEmptyDOMElement();
  });

  it("adds nothing when the request itself fails", async () => {
    const fetchImpl = fetching(() => Promise.reject(new TypeError("fetch failed")));
    const { container } = links(fetchImpl);
    await waitFor(() => expect(fetchImpl).toHaveBeenCalledOnce());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(container).toBeEmptyDOMElement();
  });

  it("does not show one variant's links while the next variant's are on their way", async () => {
    let release!: (response: Response) => void;
    const answers = [json(FOUND), new Promise<Response>((resolve) => (release = resolve))];
    const fetchImpl = vi.fn(async () => answers.shift()!) as unknown as typeof fetch;
    const { rerender } = links(fetchImpl);
    expect(await screen.findAllByRole("link")).toHaveLength(3);
    rerender(<VariantLookupLinks genomeBuild="GRCh38" variantId="11:5227100:G:C" chrom="11" pos={5227100} rsids={[]} fetchImpl={fetchImpl} />);
    await waitFor(() => expect(screen.queryAllByRole("link")).toHaveLength(0));
    release(json({ clinvar: { count: 2 }, pubmed: [], openTargets: null }));
    expect(await screen.findByRole("link", { name: /^ClinVar/ })).toHaveAttribute("href", expect.stringContaining("5227100"));
  });
});

describe("the identity band's slot for them", () => {
  const identity = heroIdentity({ chrom: "11", pos: 5227002, ref: "T", alt: "A" }, "GRCh38");
  const hero = (lookups?: React.ReactNode) =>
    render(<VariantHero variant={{ ...identity, rsids: ["rs334"], geneName: "HBB" }} lookups={lookups} />);

  it("puts them after the links that need no request (gnomAD, UCSC, and GWAS Catalog and dbSNP for the rsID), in the old page's order", async () => {
    hero(<VariantLookupLinks genomeBuild="GRCh38" variantId="11:5227002:T:A" chrom="11" pos={5227002} rsids={["rs334"]} fetchImpl={fetching(() => json(FOUND))} />);
    await screen.findByRole("link", { name: /ClinVar/ });
    const names = screen.getAllByRole("link").map((link) => link.textContent?.replace(" (opens in a new tab)", ""));
    expect(names).toEqual(["HBB", "gnomAD", "UCSC", "GWAS Catalog", "dbSNP", "Open Targets", "PubMed (22 results)", "ClinVar"]);
  });

  it("asks nothing when no slot is passed, as in the skeleton and the failure states", () => {
    hero();
    expect(screen.getAllByRole("link").map((link) => link.textContent?.replace(" (opens in a new tab)", ""))).toEqual(["HBB", "gnomAD", "UCSC", "GWAS Catalog", "dbSNP"]);
  });
});
