import { describe, expect, it } from "vitest";

describe("local ingestion, plot-warming, and release verifier CLIs", () => {
  it("parses and plans the unified GWAS-SSF ingest, parallel plot-warming, and verifier CLIs", async () => {
    const { parsePreparePlotsArgs, partitionRoundRobin } = await import(
      "../scripts/prepare-plots.mjs"
    );
    const { parseIngestArgs, buildIngestPlan } = await import(
      "../scripts/ingest-gwas-ssf.mjs"
    );
    const { parseVerifyArgs } = await import(
      "../scripts/verify-local-release.mjs"
    );

    expect(parsePreparePlotsArgs(["--qq", "--concurrency", "8"])).toMatchObject({
      includeQq: true,
      concurrency: 8,
      trait: undefined,
      phenocodes: undefined,
    });
    expect(parsePreparePlotsArgs(["GCST90557882", "--concurrency=4"])).toMatchObject({
      includeQq: false,
      concurrency: 4,
      trait: "GCST90557882",
    });
    expect(() => parsePreparePlotsArgs(["--concurrency", "0"])).toThrow(/between 1 and 16/);
    expect(partitionRoundRobin(["A", "B", "C", "D", "E"], 2)).toEqual([
      ["A", "C", "E"],
      ["B", "D"],
    ]);

    expect(() => parseIngestArgs([])).toThrow(/Supply --profile/);
    expect(() => parseIngestArgs(["--pmid", "abc"])).toThrow(/Invalid --pmid/);
    const opts = parseIngestArgs([
      "--profile",
      "tools/phemesh-ingest/profiles/helios-sg10k.json",
      "--out",
      "./data",
      "--warm-concurrency",
      "6",
      "--http-base",
      "http://127.0.0.1:3000",
    ]);
    const plan = buildIngestPlan(opts, { rootDir: "/repo", binPath: "/repo/bin/phemesh-ingest", binExists: false });
    expect(plan.steps.map((s: { id: string }) => s.id)).toEqual([
      "build-rust",
      "rust-ingest",
      "seal-manifest",
      "warm-plots",
      "verify-release",
    ]);
    expect(plan.steps[1].args).toContain("--clean-work");
    expect(plan.steps[3].args).toContain("--concurrency");
    expect(plan.steps[3].args).toContain("6");
    expect(plan.steps[4].args).toContain("--http-base");

    const skipPlan = buildIngestPlan(
      parseIngestArgs(["--profile", "p.json", "--keep-work", "--skip-warm"]),
      { rootDir: "/repo", binPath: "/repo/bin/phemesh-ingest", binExists: true },
    );
    expect(skipPlan.steps.map((s: { id: string }) => s.id)).toEqual([
      "rust-ingest",
      "seal-manifest",
      "verify-release",
    ]);
    expect(skipPlan.steps[0].args).not.toContain("--clean-work");
    expect(skipPlan.steps[2].args).toContain("--skip-warm-check");

    expect(
      parseVerifyArgs(["--profile", "p.json", "--http-base", "http://127.0.0.1:3000/", "--skip-ebi"]),
    ).toMatchObject({
      profile: "p.json",
      httpBase: "http://127.0.0.1:3000",
      skipEbi: true,
      skipColoc: false,
    });
  });
});
