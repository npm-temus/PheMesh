import { describe, expect, it, vi } from "vitest";
import { LOCAL_DATASET, getDataset } from "@/lib/datasets";

describe("Phase 3C route parity and server hardening contracts", () => {
  it("declares permanent redirects for both local and public dataset legacy ancestry routes in next.config.ts", async () => {
    const { default: loadConfig } = await import("../next.config");
    const config = loadConfig("phase-production-build");
    const redirects = await config.redirects?.();
    expect(redirects).toEqual(
      expect.arrayContaining([
        {
          source: "/pheno/:trait/:ancestry",
          destination: "/pheno/:trait?ancestry=:ancestry",
          permanent: true,
        },
        {
          source: "/datasets/:dataset/pheno/:trait/:ancestry",
          destination: "/datasets/:dataset/pheno/:trait?ancestry=:ancestry",
          permanent: true,
        },
      ]),
    );
  });

  it("declares standard security headers in next.config.ts", async () => {
    const { default: loadConfig } = await import("../next.config");
    const prodConfig = loadConfig("phase-production-build");
    expect(prodConfig.poweredByHeader).toBe(false);
    expect(prodConfig.outputFileTracingExcludes?.["/*"]).toContain("./content/**/*");

    const prodHeaders = await prodConfig.headers?.();
    const globalRule = prodHeaders?.find((rule) => rule.source === "/:path*");
    expect(globalRule).toBeDefined();
    const byKey = new Map(globalRule!.headers.map((header) => [header.key, header.value]));
    expect(byKey.get("X-Content-Type-Options")).toBe("nosniff");
    expect(byKey.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
    expect(byKey.get("X-Frame-Options")).toBe("DENY");
    expect(byKey.get("Permissions-Policy")).toBe("camera=(), microphone=(), geolocation=()");
    expect(byKey.get("Strict-Transport-Security")).toBe("max-age=63072000; includeSubDomains");
    expect(byKey.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
    expect(byKey.get("Content-Security-Policy")).not.toContain("'unsafe-eval'");

    const devConfig = loadConfig("phase-development-server");
    expect(devConfig.compress).toBeUndefined();
    const devHeaders = await devConfig.headers?.();
    const devByKey = new Map(
      devHeaders?.find((rule) => rule.source === "/:path*")?.headers.map((header) => [header.key, header.value]),
    );
    expect(devByKey.get("Content-Security-Policy")).toContain("'unsafe-eval'");
    expect(devByKey.has("Strict-Transport-Security")).toBe(false);
  });

  it("does not export redundant force-dynamic on /api/health", async () => {
    const healthModule = await import("../src/app/api/health/route");
    expect("dynamic" in healthModule).toBe(false);
    expect(typeof healthModule.GET).toBe("function");
  });

  it("passes metadataOnly: true on local /about and genomic: true on public dataset /gene/[name]", async () => {
    vi.resetModules();
    const renderPageRoute = vi.fn(async () => null);
    const publicGeneDataset = getDataset("ukb-saige")!;
    vi.doMock("@/server/page-routes", async (original) => ({
      ...(await original<typeof import("@/server/page-routes")>()),
      renderPageRoute,
      publicRouteDataset: () => publicGeneDataset,
    }));
    vi.doMock("@/lib/pheweb/local-dataset", () => ({ getLocalDataset: () => LOCAL_DATASET }));

    const { default: LocalAboutRoute } = await import("../src/app/(site)/(local)/about/page");
    await LocalAboutRoute({});
    expect(renderPageRoute).toHaveBeenCalledWith(
      expect.objectContaining({ dataset: LOCAL_DATASET, pathname: "/about", metadataOnly: true }),
    );

    renderPageRoute.mockClear();
    const { default: PublicGeneRoute } = await import("../src/app/(site)/datasets/[dataset]/gene/[name]/page");
    await PublicGeneRoute({ params: Promise.resolve({ dataset: "ukb-saige", name: "HBB" }) });
    expect(renderPageRoute).toHaveBeenCalledWith(
      expect.objectContaining({
        dataset: publicGeneDataset,
        pathname: "/datasets/ukb-saige/gene/HBB",
        genomic: true,
      }),
    );

    vi.doUnmock("@/server/page-routes");
    vi.doUnmock("@/lib/pheweb/local-dataset");
  });
});
