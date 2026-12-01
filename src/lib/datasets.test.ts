import { describe, expect, it } from "vitest";
import {
  DATASETS,
  DATASET_ANCESTRY_GROUPS,
  LOCAL_DATASET,
  LOCAL_DATASET_HOME_PATH,
  datasetApiLabel,
  datasetHref,
  datasetSwitchHref,
  getDataset,
  isAllDatasetsChromePath,
  scopeDatasetHref,
  type DatasetModality,
} from "./datasets";
import { datasetCapabilities } from "./dataset-capabilities";

const VALID_MODALITIES: readonly DatasetModality[] = [
  "EHR & Disease",
  "Biomarkers & Labs",
  "Metabolomics",
  "Imaging",
  "Multi-domain",
];

describe("dataset registry metadata", () => {
  it("registers all 20 datasets (1 local + 19 public) with valid ancestry, modality, and HTTPS attribution", () => {
    expect(DATASETS).toHaveLength(20);
    const publicDatasets = DATASETS.filter((dataset) => dataset.source === "public");
    expect(publicDatasets).toHaveLength(19);

    const expectedIds = [
      "local",
      "ukb-topmed",
      "ukb-saige",
      "finngen-r13",
      "estbb",
      "cartagene",
      "estbb-ukb-nmr",
      "mgi-biovu",
      "clsa",
      "ukb-imaging",
      "finngen-mvp-ukbb",
      "tpmi",
      "bbj",
      "ckb",
      "koges",
      "qgp",
      "pan-ukbb-afr",
      "pan-ukbb-csa",
      "pan-ukbb-amr",
      "helios-sg",
    ];
    expect(DATASETS.map((dataset) => dataset.id)).toEqual(expectedIds);

    for (const dataset of publicDatasets) {
      expect(DATASET_ANCESTRY_GROUPS).toContain(dataset.ancestryGroup);
      expect(VALID_MODALITIES).toContain(dataset.modality);
      expect(() => new URL(dataset.url)).not.toThrow();
      expect(new URL(dataset.url).protocol).toBe("https:");
      expect(dataset.dataUsage).toBeDefined();
      expect(dataset.dataUsage!.text.trim().length).toBeGreaterThan(20);
      expect(() => new URL(dataset.dataUsage!.url)).not.toThrow();
      expect(new URL(dataset.dataUsage!.url).protocol).toBe("https:");
      if (dataset.dataUsage!.license) {
        expect(new URL(dataset.dataUsage!.license.url).protocol).toBe("https:");
      }
      if (dataset.methodsSummary !== undefined) {
        expect(dataset.methodsSummary.trim().length).toBeGreaterThan(20);
      }
    }
  });

  it("keeps verified upstream policy, API contract, ancestry, modality, and LD population distinctions accurate", () => {
    expect(getDataset("ukb-topmed")?.dataUsage?.url).toBe("https://pheweb.org/UKB-TOPMed/about");
    expect(getDataset("ukb-saige")?.dataUsage?.url).toBe("https://pheweb.org/UKB-SAIGE/about");
    expect(getDataset("ukb-neale")).toBeUndefined();
    expect(getDataset("mgi-biovu")?.dataUsage?.url).toBe("https://pheweb.org/MGI-BioVU/about");
    expect(getDataset("mgi-biovu")?.methodsSummary).toBeUndefined();
    expect(getDataset("clsa")?.dataUsage?.url).toBe("https://clsa-pheweb.cerc-genomic-medicine.ca/about");
    expect(getDataset("ukb-imaging")?.dataUsage?.url).toBe("https://imaging-pheweb.cerc-genomic-medicine.ca/about");
    expect(getDataset("finngen-r13")?.dataUsage?.url).toBe("https://www.finngen.fi/en/access_results");
    expect(getDataset("finngen-mvp-ukbb")?.dataUsage?.url).toBe("https://www.finngen.fi/en/access_results");
    expect(getDataset("estbb")?.dataUsage?.url).toBe("https://pheweb.gi.ut.ee/about");
    expect(getDataset("cartagene")?.dataUsage?.url).toBe("https://cartagene-pheweb.cerc-genomic-medicine.ca/about");
    expect(getDataset("estbb-ukb-nmr")?.dataUsage?.url).toBe("https://nmrmeta.gi.ut.ee/about");
    expect(getDataset("tpmi")?.dataUsage?.url).toBe("https://pheweb.ibms.sinica.edu.tw/about");
    expect(getDataset("koges")?.dataUsage?.url).toBe("https://koges.leelabsg.org/about");
    expect(getDataset("qgp")?.dataUsage?.url).toBe("https://pheweb-qgptraits.qcri.org/about");

    expect(getDataset("bbj")?.dataUsage?.url).toBe("https://pheweb.jp/about");
    expect(getDataset("bbj")?.dataUsage?.license).toBeUndefined();

    expect(getDataset("ckb")?.dataUsage?.url).toBe("https://pheweb.ckbiobank.org/about");
    expect(getDataset("ckb")?.dataUsage?.license).toEqual({
      name: "CC BY 4.0",
      url: "https://creativecommons.org/licenses/by/4.0/",
    });

    // Verified defaultLdPopulation assignments (only when single-superpopulation EUR/EAS).
    for (const id of ["ukb-topmed", "ukb-saige", "finngen-r13", "estbb", "cartagene", "estbb-ukb-nmr"]) {
      expect(getDataset(id)?.defaultLdPopulation).toBe("EUR");
    }
    for (const id of ["tpmi", "bbj", "ckb", "koges"]) {
      expect(getDataset(id)?.defaultLdPopulation).toBe("EAS");
    }
    for (const id of ["mgi-biovu", "clsa", "ukb-imaging", "finngen-mvp-ukbb", "qgp", "helios-sg"]) {
      expect(getDataset(id)?.defaultLdPopulation).toBeUndefined();
    }

    // Verified Singapore HELIOS (SG10K) metabolomics GWAS-SSF Cloud Tabix registration.
    expect(getDataset("helios-sg")).toMatchObject({
      name: "HELIOS Singapore Metabolomics (SG10K)",
      source: "public",
      publicApi: "remote_tabix",
      remoteTabixFormat: "gwas_ssf",
      gwasCatalogPubmedId: "41469377",
      gwasCatalogAccessionRange: ["GCST90557814", "GCST90557966"],
      genomeBuild: "GRCh38",
      ancestryGroup: "Multi-ancestry",
      modality: "Metabolomics",
      url: "https://ftp.ebi.ac.uk",
    });
    expect(getDataset("helios-sg")?.dataUsage?.license).toEqual({
      name: "CC0 1.0",
      url: "https://creativecommons.org/publicdomain/zero/1.0/",
    });

    expect(getDataset("tpmi")?.binaryEffectScale).toBe("log_odds");
    expect(getDataset("estbb")?.binaryEffectScale).toBe("log_odds");
    for (const id of ["bbj", "ckb", "koges"]) {
      expect(getDataset(id)?.binaryEffectScale).toBeUndefined();
      expect(getDataset(id)?.traitScalePolicy).toBe("mixed_per_trait");
    }

    // Verified modality and API contract labels.
    expect(getDataset("estbb-ukb-nmr")?.modality).toBe("Metabolomics");
    expect(getDataset("ukb-imaging")?.modality).toBe("Imaging");
    expect(getDataset("qgp")?.ancestryGroup).toBe("Middle Eastern");
    expect(datasetApiLabel(LOCAL_DATASET)).toBe("Local release");
    expect(datasetApiLabel(getDataset("tpmi")!)).toBe("PheWeb 1");
    expect(datasetApiLabel(getDataset("clsa")!)).toBe("PheWeb 2");
    expect(datasetApiLabel(getDataset("ukb-imaging")!)).toBe("PheWeb 2");
    expect(datasetApiLabel(getDataset("finngen-r13")!)).toBe("FinnGen");
    expect(datasetApiLabel(getDataset("finngen-mvp-ukbb")!)).toBe("FinnGen");
  });

  it("declares accurate capabilities for CLSA, UKB Imaging, FinnGen, and Tier 1 PheWeb 1 biobanks", () => {
    expect(datasetCapabilities(getDataset("clsa")!)).toMatchObject({
      interactions: { phenotypeSummary: true },
      topHits: true,
      stratifiedGroups: true,
    });
    expect(datasetCapabilities(getDataset("ukb-imaging")!)).toMatchObject({
      interactions: { phenotypeSummary: false },
      topHits: true,
      stratifiedGroups: true,
    });
    for (const id of ["finngen-r13", "finngen-mvp-ukbb"]) {
      expect(datasetCapabilities(getDataset(id)!)).toMatchObject({
        interactions: { phenotypeSummary: false },
        topHits: false,
        stratifiedGroups: false,
      });
    }
    for (const id of ["tpmi", "estbb", "koges", "estbb-ukb-nmr", "cartagene", "qgp"]) {
      expect(datasetCapabilities(getDataset(id)!)).toMatchObject({
        interactions: { phenotypeSummary: false },
        topHits: true,
        stratifiedGroups: false,
      });
    }
  });

  it("keeps the default local dataset unverified and without public attribution claims", () => {
    expect(LOCAL_DATASET).toBe(DATASETS[0]);
    expect(LOCAL_DATASET.source).toBe("local");
    expect(LOCAL_DATASET.ancestryGroup).toBe("Unverified");
    expect(LOCAL_DATASET.modality).toBe("Multi-domain");
    expect(LOCAL_DATASET.identityStatus).toBe("unverified");
    expect(LOCAL_DATASET.dataUsage).toBeUndefined();
    expect(LOCAL_DATASET.methodsSummary).toBeUndefined();
  });

  it("always treats / as an all-datasets chrome path and routes the local study home to /local", () => {
    expect(LOCAL_DATASET_HOME_PATH).toBe("/local");
    expect(isAllDatasetsChromePath("/")).toBe(true);
    expect(isAllDatasetsChromePath("/search")).toBe(true);
    expect(isAllDatasetsChromePath("/variants/compare")).toBe(true);
    expect(isAllDatasetsChromePath("/about/all")).toBe(true);
    expect(isAllDatasetsChromePath("/local")).toBe(false);
    expect(isAllDatasetsChromePath("/about")).toBe(false);
    expect(isAllDatasetsChromePath("/phenotypes")).toBe(false);
    expect(isAllDatasetsChromePath("/datasets/ukb-topmed")).toBe(false);

    expect(datasetHref(LOCAL_DATASET)).toBe("/local");
    expect(datasetSwitchHref(LOCAL_DATASET)).toBe("/local");
    expect(datasetHref(LOCAL_DATASET, "phenotypes")).toBe("/phenotypes");
    expect(datasetHref(LOCAL_DATASET, "about")).toBe("/about");
    expect(scopeDatasetHref(LOCAL_DATASET, "/")).toBe("/local");
    expect(scopeDatasetHref(LOCAL_DATASET, "/?tab=summary")).toBe("/local?tab=summary");
    expect(scopeDatasetHref(LOCAL_DATASET, "/#notes")).toBe("/local#notes");
    expect(scopeDatasetHref(LOCAL_DATASET, "/local")).toBe("/local");
    expect(scopeDatasetHref(LOCAL_DATASET, "/phenotypes")).toBe("/phenotypes");
    expect(scopeDatasetHref(getDataset("ukb-topmed")!, "/local")).toBe("/local");
    expect(scopeDatasetHref(getDataset("ukb-topmed")!, "/about/all")).toBe("/about/all");
  });
});
