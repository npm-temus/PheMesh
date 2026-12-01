// Loaded only by the smoke runner's child process, before Next installs fetch.
// This is a transport fixture for external biobank origins.
import fs from "node:fs";
import zlib from "node:zlib";
import { PUBLIC_PHENOTYPE, ROWS, TRAIT } from "./fixture.mjs";
import { finngenFixture } from "./finngen-fixture.mjs";
import { pheweb2Fixture } from "./pheweb2-fixture.mjs";

const PAN_UKBB_ORIGIN = "https://pan-ukb-us-east-1.s3.amazonaws.com";
const EBI_API_ORIGIN = "https://www.ebi.ac.uk";
const EBI_FTP_ORIGIN = "https://ftp.ebi.ac.uk";
const PAN_UKBB_MANIFEST_GZ = zlib.gzipSync(
  Buffer.from(
    [
      "trait_type\tphenocode\tpheno_sex\tdescription\tcategory\tpops\tn_cases_AFR\tn_controls_AFR\tn_cases_CSA\tn_controls_CSA\tn_cases_AMR\tn_controls_AMR\tfilename",
      "phecode\t250.2\tboth_sexes\tType 2 diabetes\tEndocrine\tAFR,CSA\t910\t5400\t1600\t7100\t\t\tphecode-250.2-both_sexes.tsv.bgz",
      "biomarkers\t30780\tboth_sexes\tLDL direct\tBiomarkers\tAFR,CSA,AMR\t6200\t\t8400\t\t920\t\tbiomarkers-30780-both_sexes-irnt.tsv.bgz",
    ].join("\n"),
    "utf8",
  ),
);
const EBI_HELIOS_STUDIES_PAGE = {
  page: { totalPages: 1 },
  _embedded: {
    studies: [
      {
        accession_id: "GCST90557882",
        full_summary_stats_available: true,
        disease_trait: "Myristoyl dihydrosphingomyelin (d18:0/14:0) levels",
        initial_sample_size: "8,234 Singaporean individuals",
        efo_traits: [{ efo_trait: "sphingomyelin measurement" }],
      },
      {
        accession_id: "GCST90557916",
        full_summary_stats_available: true,
        disease_trait: "Phosphatidylcholine levels",
        initial_sample_size: "8,234 Singaporean individuals",
        efo_traits: [{ efo_trait: "phosphatidylcholine measurement" }],
      },
    ],
  },
};

const config = JSON.parse(fs.readFileSync(process.env.PHEWEB_SMOKE_CONFIG, "utf8"));
const originalFetch = globalThis.fetch;
const pools = new Set(["UKB-TOPMed", "UKB-SAIGE", "MGI-BioVU"]);
const rootSources = new Set([
  "https://pheweb.jp",
  "https://pheweb.ckbiobank.org",
  "https://pheweb.gi.ut.ee",
  "https://cartagene-pheweb.cerc-genomic-medicine.ca",
  "https://nmrmeta.gi.ut.ee",
  "https://pheweb.ibms.sinica.edu.tw",
  "https://koges.leelabsg.org",
  "https://pheweb-qgptraits.qcri.org",
]);
const pheweb2Sources = new Set([
  "https://clsa-pheweb.cerc-genomic-medicine.ca",
  "https://imaging-pheweb.cerc-genomic-medicine.ca",
]);
const finngenSources = new Set([
  "https://r13.finngen.fi",
  "https://mvp-ukbb.finngen.fi",
]);
const json = (body, status = 200) => Response.json(body, { status });
const sourceRows = ROWS.map((row) => ({
  chrom: "1", pos: row.pos, ref: "A", alt: "G", rsids: `rs${row.pos}`,
  nearest_genes: "SMOKE1", ...row, beta: 0.12, sebeta: 0.03,
}));
const ckbPhenotype = { ...PUBLIC_PHENOTYPE };
delete ckbPhenotype.phenostring;
delete ckbPhenotype.category;

function unexpected(message) {
  // Record before throwing: source adapters deliberately wrap transport errors.
  const boundedMessage = message.slice(0, 1000);
  fs.appendFileSync(config.auditFile, `${boundedMessage}\n`);
  throw new Error(boundedMessage);
}

globalThis.fetch = async function smokeFetch(input, init) {
  const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
  // The BGZF library initializes its bundled decoder with an inline WASM URL.
  if (url.href.startsWith("data:application/wasm;base64,")) return originalFetch(input, init);
  if (["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) return originalFetch(input, init);
  if (pheweb2Sources.has(url.origin)) {
    try { return pheweb2Fixture(url); } catch (error) { unexpected(error.message); }
  }
  if (finngenSources.has(url.origin)) {
    try { return finngenFixture(url); } catch (error) { unexpected(error.message); }
  }
  if (url.origin === PAN_UKBB_ORIGIN) {
    if (url.pathname === "/sumstats_release/phenotype_manifest.tsv.bgz") {
      return new Response(PAN_UKBB_MANIFEST_GZ, {
        status: 200,
        headers: { "content-type": "application/gzip", etag: '"smoke-pan-ukbb-manifest"' },
      });
    }
    return new Response("not found", { status: 404 });
  }
  if (url.origin === EBI_API_ORIGIN) {
    if (url.pathname === "/gwas/rest/api/v2/studies" && url.searchParams.get("pubmed_id") === "41469377") {
      return json(EBI_HELIOS_STUDIES_PAGE);
    }
    return new Response("not found", { status: 404 });
  }
  if (url.origin === EBI_FTP_ORIGIN) {
    return new Response("not found", { status: 404 });
  }
  const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  const rootSource = rootSources.has(url.origin);
  if (!rootSource && (url.origin !== "https://pheweb.org" || !pools.has(parts[0]))) unexpected(`Unexpected smoke network request: ${url.href}`);
  const resource = rootSource ? parts : parts.slice(1);
  const phenotype = url.origin === "https://pheweb.ckbiobank.org" ? ckbPhenotype : PUBLIC_PHENOTYPE;
  const key = resource.join("/");
  const id = resource.at(-1)?.replace(/\.json$/, "");
  if (key === "api/phenotypes.json" && parts[0] === "MGI-BioVU") {
    return config.mgiBiovuFailure === "unavailable"
      ? json({ error: "synthetic catalog outage" }, 503)
      : json([{ ...PUBLIC_PHENOTYPE, af: 1.5 }]);
  }
  if (key === "api/phenotypes.json") return json([
    phenotype,
    { ...PUBLIC_PHENOTYPE, phenocode: "source-down", phenostring: "Synthetic unavailable trait" },
    { ...PUBLIC_PHENOTYPE, phenocode: "source-invalid", phenostring: "Synthetic malformed trait" },
  ]);
  if (key === "api/top_hits.json") return json([phenotype]);
  if (key === `api/manhattan/pheno/${TRAIT}.json`) return json({
    unbinned_variants: sourceRows.map((row) => ({ ...row, peak: row.pos === 400 })),
    variant_bins: [{ chrom: "1", pos: 1000, qvals: [1, 2], qval_extents: [[1, 3]] }],
  });
  if (key === `api/qq/pheno/${TRAIT}.json`) return json({ overall: { count: ROWS.length, gc_lambda: { "0.5": 1 } } });
  if (["api/qq/pheno/source-down.json", "api/qq/pheno/source-invalid.json"].includes(key)) return json({ error: "synthetic QQ outage" }, 503);
  if (key.startsWith("api/qq/pheno/")) return json({}, 404);
  if (key === `api/manhattan/pheno/source-down.json`) return json({ error: "fixture outage" }, 503);
  if (key === `api/manhattan/pheno/source-invalid.json`) return json({ unbinned_variants: [{ chrom: "1", pos: 1, ref: "A", alt: "G", pval: -1 }], variant_bins: [] });
  if (key.startsWith("api/manhattan/pheno/")) return json({}, 404);
  if (key === "api/variant/1-400-A-G") return json({ ...sourceRows[3], phenos: [phenotype] });
  if (key.startsWith("api/variant/")) return json(null);
  if (key === `api/region/${TRAIT}/lz-results`) {
    const filter = url.searchParams.get("filter") ?? "";
    const match = /chromosome in '([^']+)' and position ge (\d+) and position le (\d+)/.exec(filter);
    if (!match) unexpected(`Unexpected smoke regional filter: ${filter}`);
    const rows = sourceRows.filter((row) => row.chrom === match[1] && row.pos >= Number(match[2]) && row.pos <= Number(match[3]));
    const columns = Object.fromEntries(["chr", "position", "ref", "alt", "rsid", "pvalue", "beta", "sebeta", "af", "maf", "consequence"].map((field) => [field, rows.map((row) => ({ ...row, chr: row.chrom, position: row.pos, rsid: row.rsids, pvalue: row.pval })[field])]));
    return json({ data: columns, lastpage: null });
  }
  if (key === "gene/SMOKE1") return new Response(`window.significant_phenos = ${JSON.stringify([{ pheno: phenotype, assoc: phenotype }])};\n`);
  if (resource[0] === "gene") return new Response("not found", { status: 404 });
  if (key === "api/autocomplete") return json([{ display: "SMOKE1", url: `${rootSource ? "" : `/${parts[0]}`}/gene/SMOKE1` }]);
  unexpected(`Unexpected smoke source endpoint: ${url.href} (${id})`);
};
