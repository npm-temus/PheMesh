import { PUBLIC_PHENOTYPE, ROWS, TRAIT } from "./fixture.mjs";

// Synthetic transport responses with PheWeb 2's actual response structures
// (CLSA with `combined` sex + interactions; UKB Imaging with `both` sex and no interactions).
const CLSA_GROUPS = ["all.combined", "european.female"];
const IMAGING_GROUPS = ["EAS.both", "EUR.both", "all.male", "AFR.both", "CSA.both", "all.both", "all.female"];
const groupObject = (code) => {
  const [ancestry, sex] = code.split(".");
  return { ancestry, sex };
};
const definition = (code) => ({ ...PUBLIC_PHENOTYPE, stratification: groupObject(code), interaction: null });
const associations = ROWS.map((row) => ({
  chrom: "1", ref: "A", alt: "G", rsids: `rs${row.pos}`, nearest_genes: "SMOKE1",
  ...row, beta: 0.12, sebeta: 0.03, n_samples: 1000, test: "ADD",
}));
const json = (body, status = 200) => Response.json(body, { status });

export function pheweb2Fixture(url) {
  const isImaging = url.origin === "https://imaging-pheweb.cerc-genomic-medicine.ca";
  const groups = isImaging ? IMAGING_GROUPS : CLSA_GROUPS;
  const path = decodeURIComponent(url.pathname);
  if (path === "/api/v1/variant/stratification_list") return json(groups);
  if (path === "/api/v1/phenotypes/") return json(groups.map(definition));
  if (path === "/api/v1/phenotypes/tophits") return json(groups.map((code) => ({ ...definition(code), test: "ADD" })));
  if (!isImaging && (path === "/api/v1/phenotypes/interaction_list" || path === `/api/v1/phenotypes/${TRAIT}/interaction_list`)) {
    return json([{ ...definition("all.combined"), interaction: "sex" }]);
  }
  if (!isImaging && path === `/api/v1/phenotypes/${TRAIT}/.interaction-sex.all.combined/manhattan`) {
    return json({ unbinned_variants: associations.map((row) => ({ ...row, test: "ADD-INT_SNPxsex", beta: -1.5, sebeta: 0.25, n_samples: 977 })),
      variant_bins: [{ chrom: "1", pos: 1500000, qvals: [3], qval_extents: [[0.1, 2.5]] }] });
  }
  if (path === "/api/v1/autocomplete/") return json({ suggestions: [{ gene: "SMOKE1", chrom: "1", start: 300, stop: 500, feature: "gene" }] });
  if (path === "/api/v1/gene/SMOKE1") return json({ gene: "SMOKE1", data: groups.map((code) => ({
    ...definition(code), phenocode: `${TRAIT}.${code}`, test: "ADD", beta: 0.12, sebeta: 0.03,
  })) });
  const plot = new RegExp(`^/api/v1/phenotypes/${TRAIT}/\\.([^/]+)/(manhattan|qq)$`).exec(path);
  if (plot && groups.includes(plot[1])) {
    return json(plot[2] === "qq"
      ? { overall: { count: ROWS.length, gc_lambda: { "0.5": 1 } } }
      : { unbinned_variants: associations.map((row) => ({ ...row, peak: row.pos === 400 })), variant_bins: [] });
  }
  const variant = /^\/api\/v1\/variant\/1-400-A-G\/([^/]+)$/.exec(path);
  if (variant && groups.includes(variant[1])) return json({ ...associations[3], phenos: [{ ...definition(variant[1]), ...associations[3] }] });
  const region = new RegExp(`^/api/v1/phenotypes/${TRAIT}/\\.([^/]+)/region/(1):(\\d+)-(\\d+)$`).exec(path);
  if (region && groups.includes(region[1])) {
    const rows = associations.filter((row) => row.pos >= Number(region[3]) && row.pos <= Number(region[4]));
    const fields = ["chr", "position", "ref", "alt", "rsid", "pvalue", "beta", "sebeta", "af", "maf", "consequence", "test", "n_samples"];
    const columns = Object.fromEntries(fields.map((field) => [field, rows.map((row) => ({ ...row, chr: row.chrom, position: row.pos, rsid: row.rsids, pvalue: row.pval })[field])]));
    return json({ data: { ...columns, max_log10p: 10 }, lastpage: null });
  }
  throw new Error(`Unexpected PheWeb 2 smoke endpoint: ${url.href}`);
}
