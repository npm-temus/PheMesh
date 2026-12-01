import { LABEL, ROWS, TRAIT } from "./fixture.mjs";

// Synthetic transport responses matching FinnGen R13 and FinnGen-MVP-UKBB API contracts.
const json = (body, status = 200) => Response.json(body, { status });

const finngenRows = ROWS.map((row) => ({
  chrom: "1",
  pos: row.pos,
  ref: "A",
  alt: "G",
  rsids: `rs${row.pos}`,
  nearest_genes: "SMOKE1",
  pval: row.pval,
  beta: 0.12,
  sebeta: 0.03,
  af_alt: row.af === null ? "NA" : row.af,
  maf: row.maf,
  most_severe: row.consequence,
  n_case: 500,
  n_control: 500,
}));

export function finngenFixture(url) {
  const path = decodeURIComponent(url.pathname).replace(/\/+$/, "");
  const isMvpUkbb = url.origin === "https://mvp-ukbb.finngen.fi";

  if (path === "/api/phenos") {
    return json([
      {
        phenocode: TRAIT,
        phenostring: LABEL,
        category: "Synthetic traits",
        num_cases: 500,
        num_controls: isMvpUkbb ? 0 : 500,
        num_gw_significant: 1,
        gc_lambda: { "0.5": 1.0, "0.01": 1.02 },
      },
      {
        phenocode: "source-down",
        phenostring: "Synthetic unavailable trait",
        category: "Synthetic traits",
        num_cases: 100,
        num_controls: 900,
        num_gw_significant: 0,
      },
      {
        phenocode: "source-invalid",
        phenostring: "Synthetic malformed trait",
        category: "Synthetic traits",
        num_cases: 100,
        num_controls: 900,
        num_gw_significant: 0,
      },
    ]);
  }

  if (path === `/api/manhattan/pheno/${TRAIT}`) {
    return json({
      unbinned_variants: finngenRows.map((row) => ({
        ...row,
        peak: row.pos === 400,
      })),
      variant_bins: [
        {
          chrom: "1",
          pos: 1000,
          neglog10_pvals: [1, 2],
          neglog10_pval_extents: [[1, 3]],
        },
      ],
    });
  }
  if (path === "/api/manhattan/pheno/source-down") {
    return json({ error: "fixture outage" }, 503);
  }
  if (path === "/api/manhattan/pheno/source-invalid") {
    return json({
      unbinned_variants: [{ chrom: "1", pos: 1, ref: "A", alt: "G", pval: -1 }],
      variant_bins: [],
    });
  }
  if (path.startsWith("/api/manhattan/pheno/")) {
    return json({}, 404);
  }

  if (path === `/api/qq/pheno/${TRAIT}`) {
    return json({ overall: { count: ROWS.length, gc_lambda: { "0.5": 1 } } });
  }
  if (path === "/api/qq/pheno/source-down" || path === "/api/qq/pheno/source-invalid") {
    return json({ error: "synthetic QQ outage" }, 503);
  }
  if (path.startsWith("/api/qq/pheno/")) {
    return json({}, 404);
  }

  if (path === "/api/variant/1-400-A-G") {
    return json({
      variant: {
        chr: "1",
        pos: 400,
        ref: "A",
        alt: "G",
        annotation: {
          rsids: "rs400",
          annot: {
            most_severe: "stop_gained",
            gene_most_severe: "SMOKE1",
            AF: "0.8",
          },
        },
      },
      results: [
        {
          ...(isMvpUkbb ? { "#pheno": TRAIT } : { phenocode: TRAIT }),
          phenostring: LABEL,
          category: "Synthetic traits",
          pval: 1e-10,
          beta: 0.12,
          sebeta: 0.03,
          af_alt: "0.8",
          maf: 0.15,
          most_severe: "stop_gained",
          n_case: 500,
          n_control: 500,
          n_sample: isMvpUkbb ? "NA" : 1000,
        },
      ],
    });
  }
  if (path.startsWith("/api/variant/")) {
    return json({ variant: {}, results: [] });
  }

  if (path === `/api/region/${TRAIT}/lz-results`) {
    const filter = url.searchParams.get("filter") ?? "";
    const match =
      /analysis in 3 and chromosome in '([^']+)' and position ge (\d+) and position le (\d+)/.exec(
        filter,
      );
    if (!match) {
      throw new Error(`Unexpected FinnGen smoke regional filter: ${filter}`);
    }
    const rows = finngenRows.filter(
      (row) => row.chrom === match[1] && row.pos >= Number(match[2]) && row.pos <= Number(match[3]),
    );
    const data = {
      chr: rows.map((row) => row.chrom),
      position: rows.map((row) => row.pos),
      ref: rows.map((row) => row.ref),
      alt: rows.map((row) => row.alt),
      rsid: rows.map((row) => row.rsids),
      pvalue: rows.map((row) => row.pval),
      beta: rows.map((row) => row.beta),
      sebeta: rows.map((row) => row.sebeta),
      AF: rows.map((row) => (row.af_alt === "NA" ? "NA" : String(row.af_alt))),
      maf: rows.map((row) => row.maf),
      nearest_genes: rows.map((row) => row.nearest_genes),
      most_severe: rows.map((row) => row.most_severe),
    };
    return json({ data, lastpage: null });
  }

  if (path === "/api/gene_phenos/SMOKE1") {
    return json({
      region: { chrom: "1", start: 49, end: 800 },
      phenotypes: [
        {
          assoc: {
            phenocode: TRAIT,
            phenostring: LABEL,
            category: "Synthetic traits",
            chrom: "1",
            pos: 400,
            ref: "A",
            alt: "G",
            rsids: "rs400",
            nearest_genes: "SMOKE1",
            pval: 1e-10,
            beta: 0.12,
            sebeta: 0.03,
            af_alt: 0.8,
            maf: 0.15,
            most_severe: "stop_gained",
            n_case: 500,
            n_control: 500,
          },
        },
      ],
    });
  }
  if (path.startsWith("/api/gene_phenos/")) {
    return json({}, 404);
  }

  if (path === "/api/autocomplete") {
    return json([{ display: "SMOKE1", gene: "SMOKE1" }]);
  }

  throw new Error(`Unexpected FinnGen smoke endpoint: ${url.href}`);
}
