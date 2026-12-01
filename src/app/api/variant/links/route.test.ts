import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/variant/links/route";

const lookups = vi.hoisted(() => ({ loadVariantLinks: vi.fn() }));
vi.mock("@/features/variant-page/lookups", () => lookups);

const call = (query: string) => GET(new NextRequest(`http://localhost/api/variant/links${query}`));
const OK = "?variant=11:5227002:T:A&rsid=rs334";

beforeEach(() => {
  vi.clearAllMocks();
  lookups.loadVariantLinks.mockResolvedValue({ clinvar: { count: 15 }, pubmed: [{ rsid: "rs334", count: 22 }], openTargets: null });
});

describe("/api/variant/links", () => {

  it("is private and no-store: it varies with the session and may not be stored in caches", async () => {
    const response = await call(OK);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.get("Vary")).toBe("Cookie");
  });

  it("returns what the lookups found, for the variant and rsIDs it was given", async () => {
    const body = await (await call(OK)).json();
    expect(body).toEqual({ clinvar: { count: 15 }, pubmed: [{ rsid: "rs334", count: 22 }], openTargets: null });
    expect(lookups.loadVariantLinks).toHaveBeenCalledWith(
      { variant: { chrom: "11", pos: 5227002, ref: "T", alt: "A" }, rsids: ["rs334"] },
      { signal: expect.any(AbortSignal) },
    );
  });

  it("takes a variant with no rsID, and the spellings of a variant id the pages accept", async () => {
    expect((await call("?variant=11:5227002:T:A")).status).toBe(200);
    expect(lookups.loadVariantLinks).toHaveBeenLastCalledWith(
      { variant: { chrom: "11", pos: 5227002, ref: "T", alt: "A" }, rsids: [] },
      { signal: expect.any(AbortSignal) },
    );
    expect((await call("?variant=chr11-5227002-T-A")).status).toBe(200);
  });

  it.each(["", "?variant=", "?variant=nonsense", "?variant=11:0:T:A", "?variant=11:5227002::"])("refuses a bad variant %j", async (query) => {
    expect((await call(query)).status).toBe(400);
    expect(lookups.loadVariantLinks).not.toHaveBeenCalled();
  });

  it.each([
    ["not an rsID", "&rsid=334"],
    ["an injection", "&rsid=rs1%20OR%202"],
    ["too many", "&rsid=rs1&rsid=rs2&rsid=rs3&rsid=rs4"],
    ["an empty one", "&rsid="],
  ])("refuses %s", async (_label, suffix) => {
    expect((await call(`?variant=11:5227002:T:A${suffix}`)).status).toBe(400);
    expect(lookups.loadVariantLinks).not.toHaveBeenCalled();
  });
});
