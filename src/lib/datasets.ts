import type { GenomeBuild } from "./genomics/genome-build";
/** 1000 Genomes LD super-populations supported by regional LD lookups. */
export type DatasetLdPopulation = "ALL" | "AFR" | "AMR" | "EAS" | "EUR" | "SAS";
/** Public API contracts supported by server-side dataset adapters. */
export type DatasetPublicApi = "pheweb1" | "pheweb2" | "finngen" | "remote_tabix";
/** Broad ancestry / geographic cohort grouping for directory navigation and filtering. */
export type DatasetAncestryGroup =
  | "East Asian"
  | "European"
  | "African"
  | "South Asian"
  | "Admixed American"
  | "Multi-ancestry"
  | "Middle Eastern"
  | "Unverified";
/** Primary trait modality of a biobank or consortium study. */
export type DatasetModality =
  | "EHR & Disease"
  | "Biomarkers & Labs"
  | "Metabolomics"
  | "Imaging"
  | "Multi-domain";
/** Display order for ancestry filter pills and grouped selectors. "Unverified" (the local study) is never one. */
export const DATASET_ANCESTRY_GROUPS: readonly Exclude<DatasetAncestryGroup, "Unverified">[] = [
  "East Asian",
  "European",
  "African",
  "South Asian",
  "Admixed American",
  "Multi-ancestry",
  "Middle Eastern",
];
/**
 * What a dataset directory's filter pills count: datasets per genome build, and per ancestry group in display
 * order, leaving out groups with none.
 */
export function datasetFilterCounts(datasets: readonly Pick<Dataset, "ancestryGroup" | "genomeBuild">[]): {
  grch38Count: number;
  grch37Count: number;
  ancestryCounts: { ancestry: Exclude<DatasetAncestryGroup, "Unverified">; count: number }[];
} {
  return {
    grch38Count: datasets.filter((dataset) => dataset.genomeBuild === "GRCh38").length,
    grch37Count: datasets.filter((dataset) => dataset.genomeBuild === "GRCh37").length,
    ancestryCounts: DATASET_ANCESTRY_GROUPS
      .map((ancestry) => ({ ancestry, count: datasets.filter((dataset) => dataset.ancestryGroup === ancestry).length }))
      .filter((entry) => entry.count > 0),
  };
}
/** Public source URLs are an allowlist, never taken from a request parameter. */
export type Dataset = DatasetDetails & (
  | { source: "local"; publicApi?: undefined }
  /** Public installations use distinct API contracts; each declares its own. */
  | { source: "public"; publicApi: DatasetPublicApi }
);

interface DatasetDetails {
  id: string;
  name: string;
  shortName: string;
  url: string;
  genomeBuild: GenomeBuild | null;
  /** Broad ancestry or geographic grouping for directory filtering and selector optgroups. */
  ancestryGroup: DatasetAncestryGroup;
  /** Primary trait modality represented in the catalog. */
  modality: DatasetModality;
  /** Default 1000 Genomes LD super-population for regional plots when the URL names none. */
  defaultLdPopulation?: DatasetLdPopulation;
  /** Documented single-cohort ancestry label for unstratified single-series studies (defaults to "Study cohort"). */
  cohortLabel?: string;
  /** Whether a PheWeb 2 source supplies an interaction-analysis endpoint (defaults to true for PheWeb 2). */
  supportsInteractions?: boolean;
  /** Whether the source supplies a dedicated top-hits endpoint (defaults to false for FinnGen and remote_tabix, true otherwise). */
  supportsTopHits?: boolean;
  /** Population code extracted from a Pan-UKBB style multi-ancestry Cloud Tabix file (`AFR`, `AMR`, `CSA`, `EAS`, `EUR`, `MID`). */
  remoteTabixPop?: "AFR" | "AMR" | "CSA" | "EAS" | "EUR" | "MID";
  /** Wire schema for `remote_tabix` sources (`pan_ukbb` AWS S3 multi-pop flat files or `gwas_ssf` EBI GWAS Catalog harmonised GWAS-SSF v1.0). */
  remoteTabixFormat?: "pan_ukbb" | "gwas_ssf";
  /** PubMed ID used by `gwas_ssf` Cloud Tabix sources to dynamically discover study accessions from the live EBI GWAS Catalog v2 API. */
  gwasCatalogPubmedId?: string;
  /** Inclusive `[minGcst, maxGcst]` accession bounds for fast direct regional seeks without blocking on REST catalog pagination. */
  gwasCatalogAccessionRange?: readonly [string, string];
  /**
   * Confirmed effect scale for binary (case-control) traits in this study.
   * Set to `"log_odds"` only when upstream methods confirm logistic/log-odds β
   * (e.g. SAIGE, Regenie logistic, FinnGen); omitted when unknown, mixed, or
   * potentially on a linear-probability/survival scale so OR = exp(β) is never
   * derived from non-logistic betas.
   */
  binaryEffectScale?: "log_odds";
  /**
   * Per-trait scale resolution policy for mixed cohorts whose catalogs combine
   * confirmed SAIGE logistic endpoints with quantitative, GxE, multi-trait, or
   * survival/family-history models (`koges`, `bbj`, `ckb`).
   */
  traitScalePolicy?: "mixed_per_trait";
  description: string;
  /** Concise single-sentence cohort summary for the landing hero. */
  heroSummary?: string;
  phenotypes: string;
  variants: string;
  participants: string;
  /** Concise verified cohort and analysis summary from upstream documentation. */
  methodsSummary?: string;
  /** Source attribution and access policies for public browsing results. */
  dataUsage?: {
    text: string;
    url: string;
    license?: { name: string; url: string };
  };
  /** Local study claims must be supplied with the configured dataset. */
  identityStatus?: "confirmed" | "unverified";
  provenance?: string;
  methods?: readonly { title: string; text: string }[];
  releaseNotesFile?: string;
}

/** Counts describe the published catalog; live catalog sizes can differ. */
export const DATASETS: readonly Dataset[] = [
  {
    id: "local",
    name: "Local dataset",
    shortName: "Local",
    source: "local",
    url: "/",
    genomeBuild: "GRCh38",
    ancestryGroup: "Unverified",
    modality: "Multi-domain",
    description:
      "Genome-wide association results from the configured local PheWeb release. Cohort identity has not been confirmed.",
    phenotypes: "Live release",
    variants: "Live release",
    participants: "Not supplied",
    identityStatus: "unverified",
    provenance: "The supplied files do not establish the cohort identity or analysis methods. Ancestry labels alone do not identify a study.",
  },
  {
    id: "ukb-topmed",
    name: "UK Biobank TOPMed-imputed",
    shortName: "UKB TOPMed",
    source: "public",
    publicApi: "pheweb1",
    url: "https://pheweb.org/UKB-TOPMed",
    genomeBuild: "GRCh38",
    ancestryGroup: "European",
    modality: "EHR & Disease",
    defaultLdPopulation: "EUR",
    cohortLabel: "White British (EUR)",
    binaryEffectScale: "log_odds",
    description:
      "EHR-derived broad PheWAS codes in White British UKB individuals; TOPMed imputation.",
    heroSummary:
      "EHR-derived PheWAS in White British participants, analyzed with SAIGE.",
    phenotypes: "~1,400",
    variants: "57 million",
    participants: "~400,000",
    methodsSummary:
      "1,419 EHR-derived PheWAS codes in White British UK Biobank participants (51-78,000 cases; 167,000-407,000 controls), imputed with TOPMed (MAF ≥ 0.005%) and analyzed with SAIGE adjusting for genetic relatedness, sex, birth year, and the first 4 principal components.",
    dataUsage: {
      text: "Results are supplied by PheWeb (pheweb.org/UKB-TOPMed). Refer to the source About page for UK Biobank cohort notes, TOPMed imputation documentation, allele-orientation conventions, and maintainer contacts before citing or redistributing results.",
      url: "https://pheweb.org/UKB-TOPMed/about",
    },
  },
  {
    id: "ukb-saige",
    name: "UK Biobank HRC-imputed",
    shortName: "UKB HRC",
    source: "public",
    publicApi: "pheweb1",
    url: "https://pheweb.org/UKB-SAIGE",
    genomeBuild: "GRCh37",
    ancestryGroup: "European",
    modality: "EHR & Disease",
    defaultLdPopulation: "EUR",
    cohortLabel: "White British (EUR)",
    binaryEffectScale: "log_odds",
    description:
      "EHR-derived broad PheWAS codes in White British UKB individuals; HRC imputation and SAIGE analysis.",
    heroSummary:
      "EHR-derived PheWAS in White British participants, analyzed with SAIGE.",
    phenotypes: "~1,400",
    variants: "20 million",
    participants: "~400,000",
    methodsSummary:
      "1,403 EHR-derived PheWAS codes in White British UK Biobank participants (51-77,977 cases; 330,366-408,908 controls), imputed with the Haplotype Reference Consortium panel (>20 million variants) and analyzed with SAIGE adjusting for genetic relatedness, sex, birth year, and the first 4 principal components.",
    dataUsage: {
      text: "Results are supplied by PheWeb (pheweb.org/UKB-SAIGE). Refer to the source About page for UK Biobank cohort notes, Haplotype Reference Consortium imputation details, and SAIGE analysis documentation before citing results.",
      url: "https://pheweb.org/UKB-SAIGE/about",
    },
  },
  {
    id: "finngen-r13",
    name: "FinnGen R13",
    shortName: "FinnGen R13",
    source: "public",
    publicApi: "finngen",
    supportsTopHits: false,
    url: "https://r13.finngen.fi",
    genomeBuild: "GRCh38",
    ancestryGroup: "European",
    modality: "EHR & Disease",
    defaultLdPopulation: "EUR",
    cohortLabel: "Finnish (FIN)",
    binaryEffectScale: "log_odds",
    description:
      "Nationwide Finnish biobank and health-registry GWAS across 2,754 clinical disease endpoints (Data Freeze 13).",
    heroSummary:
      "Finnish population-isolate GWAS across 2,754 health-registry disease endpoints on GRCh38.",
    phenotypes: "2,754",
    variants: "~21 million",
    participants: "500,186",
    methodsSummary:
      "FinnGen Data Freeze 13 covers 500,186 Finnish biobank participants linked with nationwide health registers across 2,754 clinical endpoints on GRCh38, leveraging Finnish population-isolate enrichment for rare and low-frequency variants.",
    dataUsage: {
      text: "Results are supplied by FinnGen Release 13 (r13.finngen.fi). When using FinnGen results, cite Kurki et al., Nature 613, 508-518 (2023) and include the acknowledgement: \"We want to acknowledge the participants and investigators of the FinnGen study.\"",
      url: "https://www.finngen.fi/en/access_results",
    },
  },
  {
    id: "estbb",
    name: "Estonian Biobank",
    shortName: "Estonian Biobank",
    source: "public",
    publicApi: "pheweb1",
    url: "https://pheweb.gi.ut.ee",
    genomeBuild: "GRCh38",
    ancestryGroup: "European",
    modality: "EHR & Disease",
    defaultLdPopulation: "EUR",
    cohortLabel: "Estonian (EUR)",
    binaryEffectScale: "log_odds",
    description:
      "Longitudinal EHR-linked GWAS across 5,491 ICD-10 disease endpoints in 206,159 Estonian Biobank participants.",
    heroSummary:
      "Nationwide longitudinal ICD-10 disease GWAS in 206,159 Estonian Biobank participants.",
    phenotypes: "5,491",
    variants: "~18.8 million",
    participants: "206,159",
    methodsSummary:
      "Hosted by the University of Tartu; covers 206,159 Estonian Biobank participants linked to nationwide longitudinal health records across 5,491 ICD-10-based disease endpoints analyzed with REGENIE logistic models across ~18.8 million genetic variants on GRCh38.",
    dataUsage: {
      text: "Results are supplied by Estonian Biobank PheWeb (pheweb.gi.ut.ee). Consult and cite the Estonian Biobank PheWeb medRxiv preprint (10.1101/2025.03.18.25324091v2) listed on the source About page when referring to findings.",
      url: "https://pheweb.gi.ut.ee/about",
    },
  },
  {
    id: "cartagene",
    name: "CARTaGENE Quebec",
    shortName: "CARTaGENE",
    source: "public",
    publicApi: "pheweb1",
    url: "https://cartagene-pheweb.cerc-genomic-medicine.ca",
    genomeBuild: "GRCh38",
    ancestryGroup: "European",
    modality: "Multi-domain",
    defaultLdPopulation: "EUR",
    cohortLabel: "Quebec European (EUR)",
    description:
      "Quebec regional population cohort PheWAS across 701 health, biomarker, and disease phenotypes on GRCh38.",
    heroSummary:
      "Population-based PheWAS in 29,337 Quebec participants from the CARTaGENE biobank.",
    phenotypes: "701",
    variants: "Varies by phenotype",
    participants: "29,337",
    methodsSummary:
      "Built by CERC Genomic Medicine from 29,337 genotyped CARTaGENE participants across six Quebec regions (regional subset of CanPath), lifted over and imputed on GRCh38 and analyzed across 701 phenotypes in European genetic ancestry participants.",
    dataUsage: {
      text: "Results are supplied by CARTaGENE PheWeb (CERC Genomic Medicine). Review the source About page for genotype array, imputation, association model details, and CARTaGENE citation requirements.",
      url: "https://cartagene-pheweb.cerc-genomic-medicine.ca/about",
    },
  },
  {
    id: "estbb-ukb-nmr",
    name: "EstBB-UKBB NMR Metabolomics",
    shortName: "EstBB-UKBB NMR",
    source: "public",
    publicApi: "pheweb1",
    url: "https://nmrmeta.gi.ut.ee",
    genomeBuild: "GRCh38",
    ancestryGroup: "European",
    modality: "Metabolomics",
    defaultLdPopulation: "EUR",
    cohortLabel: "European meta-analysis (EUR)",
    description:
      "GWAS meta-analysis of 249 circulating Nightingale NMR metabolic biomarkers in 599,249 EstBB and UKB individuals (European meta-analysis subset).",
    heroSummary:
      "Circulating NMR metabolomics GWAS meta-analysis across 599,249 EstBB and UKB participants (European subset).",
    phenotypes: "249",
    variants: "Varies by biomarker",
    participants: "599,249",
    methodsSummary:
      "Meta-analysis of 249 circulating Nightingale Health NMR metabolic biomarkers profiled in the Estonian Biobank and UK Biobank across 599,249 individuals of predominantly European genetic ancestry (meta_EUR) on GRCh38.",
    dataUsage: {
      text: "Results are supplied by EstBB-UKBB NMR meta PheWeb (nmrmeta.gi.ut.ee). Cite Tambets et al., \"Genetic analysis of circulating metabolic traits in 619,372 individuals\", Nature (2026), doi:10.1038/s41586-026-10532-5.",
      url: "https://nmrmeta.gi.ut.ee/about",
    },
  },
  {
    id: "mgi-biovu",
    name: "MGI BioVU Labs Meta",
    shortName: "MGI BioVU",
    source: "public",
    publicApi: "pheweb1",
    url: "https://pheweb.org/MGI-BioVU",
    genomeBuild: "GRCh37",
    ancestryGroup: "Multi-ancestry",
    modality: "Biomarkers & Labs",
    description: "Meta-analyzed laboratory phenotypes from MGI and BioVU.",
    heroSummary: "Meta-analyzed laboratory phenotypes from MGI and BioVU.",
    phenotypes: "~70",
    variants: "800,000",
    participants: "Varies by phenotype",
    dataUsage: {
      text: "Results are supplied by PheWeb (pheweb.org/MGI-BioVU). The upstream About page does not publish a separate license or citation statement; review the source portal and contributing MGI and BioVU documentation before citing.",
      url: "https://pheweb.org/MGI-BioVU/about",
    },
  },
  {
    id: "clsa",
    name: "Canadian Longitudinal Study on Aging",
    shortName: "CLSA · PheWeb 2",
    source: "public",
    publicApi: "pheweb2",
    supportsInteractions: true,
    url: "https://clsa-pheweb.cerc-genomic-medicine.ca",
    genomeBuild: "GRCh38",
    ancestryGroup: "Multi-ancestry",
    modality: "Multi-domain",
    binaryEffectScale: "log_odds",
    description:
      "CLSA genome-wide association results, stratified by ancestry and sex. Analysis groups overlap and do not represent independent replications.",
    heroSummary:
      "Ancestry- and sex-stratified Regenie GWAS with additive and genotype-by-sex interaction models.",
    phenotypes: "Live catalog",
    variants: "Varies by phenotype and analysis group",
    participants: "26,622",
    methodsSummary:
      "CLSA v3 array genotypes (26,622 participants; 24,505 in the European ancestry subset) imputed against TOPMed r3 on GRCh38 (r² > 0.3) and analyzed in Regenie for additive and genotype-by-sex interaction models.",
    dataUsage: {
      text: "Results are supplied by CLSA PheWeb (CLSA Methods Application 23ME002). When using these results, cite Bellavance et al. (2026), Gagliano Taliun et al. (2020), Forgetta et al. (2022), and Raina et al. (2019) as listed on the source portal; use upstream download links for bulk summary statistics.",
      url: "https://clsa-pheweb.cerc-genomic-medicine.ca/about",
    },
  },
  {
    id: "ukb-imaging",
    name: "UKB Imaging Atlas (DXA & Cardiac MRI)",
    shortName: "UKB Imaging · PheWeb 2",
    source: "public",
    publicApi: "pheweb2",
    supportsInteractions: false,
    url: "https://imaging-pheweb.cerc-genomic-medicine.ca",
    genomeBuild: "GRCh38",
    ancestryGroup: "Multi-ancestry",
    modality: "Imaging",
    description:
      "Multi-ancestry and sex-stratified GWAS of DXA adiposity and cardiac MRI imaging phenotypes (EUR, EAS, CSA, AFR, and sex strata).",
    heroSummary:
      "Ancestry- and sex-stratified GWAS of DXA body-composition and cardiac MRI imaging phenotypes.",
    phenotypes: "42 traits (294 series)",
    variants: "Varies by trait and analysis group",
    participants: "~65,500",
    methodsSummary:
      "Hosted by CERC Genomic Medicine using PheWeb 2 on GRCh38; provides ancestry-stratified (EUR, EAS, CSA, AFR) and sex-stratified (female, male, combined) GWAS across DXA-derived adiposity and cardiac MRI phenotypes.",
    dataUsage: {
      text: "Results are supplied by Imaging-PheWeb2 (CERC Genomic Medicine, McGill University). Review the upstream portal and Bellavance et al. (Nature Genetics, 2026) before citing or downloading bulk summary statistics.",
      url: "https://imaging-pheweb.cerc-genomic-medicine.ca/about",
    },
  },
  {
    id: "finngen-mvp-ukbb",
    name: "FinnGen-MVP-UKBB Meta-Analysis",
    shortName: "FinnGen-MVP-UKBB",
    source: "public",
    publicApi: "finngen",
    supportsTopHits: false,
    url: "https://mvp-ukbb.finngen.fi",
    genomeBuild: "GRCh38",
    ancestryGroup: "Multi-ancestry",
    modality: "EHR & Disease",
    cohortLabel: "FinnGen + MVP + UKBB meta-analysis",
    binaryEffectScale: "log_odds",
    description:
      "Multi-biobank inverse-variance weighted meta-analysis across FinnGen, Million Veteran Program (EUR, AFR, AMR), and UK Biobank.",
    heroSummary:
      "Cross-biobank meta-analysis of 450 harmonized traits across >1.5M FinnGen, MVP, and UKB participants.",
    phenotypes: "450",
    variants: "Varies by phenotype",
    participants: "~1.55 million",
    methodsSummary:
      "Inverse-variance weighted meta-analysis combining FinnGen Release 13 (500,186 Finnish participants), Million Veteran Program (449,042 EUR; 121,177 AFR; 59,048 AMR), and UK Biobank European participants (420,531) across 450 harmonized disease and laboratory endpoints on GRCh38.",
    dataUsage: {
      text: "Results are supplied by the FinnGen-MVP-UKBB meta-analysis portal (mvp-ukbb.finngen.fi). Acknowledge the participants and investigators of FinnGen, the VA Million Veteran Program, and UK Biobank, and cite Kurki et al. (Nature, 2023) along with the corresponding MVP and UKB references.",
      url: "https://www.finngen.fi/en/access_results",
    },
  },
  {
    id: "tpmi",
    name: "Taiwan Precision Medicine Initiative",
    shortName: "TPMI Taiwan",
    source: "public",
    publicApi: "pheweb1",
    url: "https://pheweb.ibms.sinica.edu.tw",
    genomeBuild: "GRCh38",
    ancestryGroup: "East Asian",
    modality: "EHR & Disease",
    defaultLdPopulation: "EAS",
    cohortLabel: "Han Chinese (EAS)",
    binaryEffectScale: "log_odds",
    description:
      "Large-scale EHR-linked GWAS across 719 clinical phenotypes from Academia Sinica and 16 Taiwanese medical centers on GRCh38.",
    heroSummary:
      "Large-scale Han Chinese clinical EHR GWAS across 719 traits from 16 medical centers in Taiwan.",
    phenotypes: "719",
    variants: "Varies by phenotype",
    participants: "~324,000",
    methodsSummary:
      "Launched by Academia Sinica with 16 major medical centers across Taiwan; provides Han Chinese GWAS summary statistics across 719 clinical EHR traits (695 SAIGE logistic binary phecodes and 24 quantitative biomarkers) on GRCh38 as reported in Chen et al. (Nature, 2025) and Yang et al. (Nature, 2025).",
    dataUsage: {
      text: "Results are supplied by TPMI PheWeb (Academia Sinica). Acknowledge the Taiwan Precision Medicine Initiative (TPMI) and cite Chen et al. (Nature, 2025, doi:10.1038/s41586-025-09350-y) and Yang et al. (Nature, 2025, doi:10.1038/s41586-025-09680-x).",
      url: "https://pheweb.ibms.sinica.edu.tw/about",
    },
  },
  {
    id: "bbj",
    name: "BioBank Japan PheWeb",
    shortName: "BioBank Japan",
    source: "public",
    publicApi: "pheweb1",
    url: "https://pheweb.jp",
    genomeBuild: "GRCh37",
    ancestryGroup: "East Asian",
    modality: "Multi-domain",
    defaultLdPopulation: "EAS",
    traitScalePolicy: "mixed_per_trait",
    description:
      "Public GWAS results from BioBank Japan PheWeb, including study-specific analyses and multi-ancestry meta-analyses. Sample sizes and populations vary by phenotype.",
    heroSummary:
      "Published single-cohort Japanese GWAS and multi-ancestry meta-analyses.",
    phenotypes: "Live catalog",
    variants: "Varies by phenotype",
    participants: "Varies by phenotype",
    methodsSummary:
      "Managed by the BioBank Japan Project and Osaka University; brings together published single-cohort Japanese GWAS and multi-ancestry meta-analyses on GRCh37.",
    dataUsage: {
      text: "Results are supplied by BioBank Japan PheWeb. When using these results, cite the relevant studies listed on the source phenotype page.",
      url: "https://pheweb.jp/about",
    },
  },
  {
    id: "ckb",
    name: "China Kadoorie Biobank",
    shortName: "CKB",
    source: "public",
    publicApi: "pheweb1",
    url: "https://pheweb.ckbiobank.org",
    genomeBuild: "GRCh38",
    ancestryGroup: "East Asian",
    modality: "Multi-domain",
    defaultLdPopulation: "EAS",
    traitScalePolicy: "mixed_per_trait",
    description:
      "Genome-wide association results from China Kadoorie Biobank, including disease, blood pressure and plasma protein traits. Phenotype codes are shown where the source supplies no descriptive name.",
    heroSummary:
      "Published disease, blood pressure, and plasma proteome GWAS.",
    phenotypes: "Live catalog",
    variants: "Varies by phenotype",
    participants: "Varies by phenotype",
    methodsSummary:
      "Managed by the China Kadoorie Biobank team at the University of Oxford; combines published disease, blood pressure, and plasma proteome GWAS browsed on GRCh38.",
    dataUsage: {
      text: "Data are supplied by China Kadoorie Biobank under CC BY 4.0. Complete summary-statistic files are encrypted, with decryption keys available on application to CKB. Keys may not be shared with third parties, and decrypted files may not be shared outside the immediate research group. Browser results use GRCh38; full downloads retain the build used in the relevant publication.",
      url: "https://pheweb.ckbiobank.org/about",
      license: { name: "CC BY 4.0", url: "https://creativecommons.org/licenses/by/4.0/" },
    },
  },
  {
    id: "koges",
    name: "KoGES (National Biobank of Korea)",
    shortName: "KoGES Korea",
    source: "public",
    publicApi: "pheweb1",
    url: "https://koges.leelabsg.org",
    genomeBuild: "GRCh37",
    ancestryGroup: "East Asian",
    modality: "Multi-domain",
    defaultLdPopulation: "EAS",
    cohortLabel: "Korean (EAS)",
    traitScalePolicy: "mixed_per_trait",
    description:
      "Korean Genome and Epidemiology Study GWAS across 132 analyses, including KoGES-BBJ meta-analyses, survival (SPACox), and family-history (TAPE) analyses.",
    heroSummary:
      "KoreanChip GWAS, KoGES-BBJ meta-analyses, and survival traits in 72,298 Korean participants.",
    phenotypes: "132",
    variants: "~8.1 million",
    participants: "72,298",
    methodsSummary:
      "72,298 Korean participants genotyped on KoreanChip and imputed (~8.06M variants on GRCh37); includes 76 KoGES traits (SAIGE/POLMM), 32 KoGES-BioBank Japan meta-analyses, 14 SPACox survival analyses, and 10 TAPE family-history analyses.",
    dataUsage: {
      text: "Results are supplied by KoGES PheWeb (Seoul National University Lee Lab). Cite Nam et al., \"Genome-wide study on 72,298 individuals in Korean biobank data for 76 traits\", Cell Genomics (2022).",
      url: "https://koges.leelabsg.org/about",
    },
  },
  {
    id: "qgp",
    name: "Qatar Genome Programme (45 Traits)",
    shortName: "Qatar QGP",
    source: "public",
    publicApi: "pheweb1",
    url: "https://pheweb-qgptraits.qcri.org",
    genomeBuild: "GRCh37",
    ancestryGroup: "Middle Eastern",
    modality: "Biomarkers & Labs",
    cohortLabel: "Qatari / Middle Eastern (MID)",
    description:
      "Whole-genome sequencing GWAS across 45 clinically relevant laboratory and anthropometric traits in the Middle Eastern Qatari population.",
    heroSummary:
      "Whole-genome sequencing GWAS of 45 clinical traits in ~6,000 Middle Eastern Qatari participants.",
    phenotypes: "45",
    variants: "Varies by trait",
    participants: "~6,000",
    methodsSummary:
      "Whole-genome sequencing GWAS of 45 clinically relevant quantitative traits in ~6,000 individuals from the Qatar Genome Programme on GRCh37, hosted by the Qatar Computing Research Institute (QCRI).",
    dataUsage: {
      text: "Results are supplied by QCRI GWAS PheWeb (pheweb-qgptraits.qcri.org) from public GWAS Catalog summary statistics. Cite Thareja et al., Nature Communications 12, 1250 (2021), doi:10.1038/s41467-021-21381-3.",
      url: "https://pheweb-qgptraits.qcri.org/about",
    },
  },
  {
    id: "pan-ukbb-afr",
    name: "Pan-UK Biobank African (AFR)",
    shortName: "Pan-UKBB AFR",
    source: "public",
    publicApi: "remote_tabix",
    supportsTopHits: false,
    remoteTabixPop: "AFR",
    url: "https://pan-ukb-us-east-1.s3.amazonaws.com",
    genomeBuild: "GRCh37",
    ancestryGroup: "African",
    modality: "Multi-domain",
    defaultLdPopulation: "AFR",
    cohortLabel: "African (AFR)",
    binaryEffectScale: "log_odds",
    description:
      "Multi-domain SAIGE GWAS in African genetic ancestry UK Biobank participants queried live via zero-mirroring HTTP byte-range Cloud Tabix.",
    heroSummary:
      "African genetic ancestry UK Biobank GWAS across 2,380 clinical and biomarker traits via live Cloud Tabix.",
    phenotypes: "2,380",
    variants: "~28 million",
    participants: "6,636",
    methodsSummary:
      "Pan-UK Biobank African ancestry stratum (6,636 UK Biobank participants; disjoint from White British EUR analyses), analyzed with SAIGE logistic and IRNT linear models on GRCh37 and served live via public AWS S3 HTTP byte-range Tabix seeks.",
    dataUsage: {
      text: "Results are queried live from the public Pan-UK Biobank AWS Open Data bucket (pan.ukbb.broadinstitute.org). Cite Karczewski et al., Nature Genetics 57, 2408-2417 (2025) and acknowledge UK Biobank participants.",
      url: "https://pan.ukbb.broadinstitute.org/docs/terms",
    },
  },
  {
    id: "pan-ukbb-csa",
    name: "Pan-UK Biobank South Asian (CSA)",
    shortName: "Pan-UKBB SAS",
    source: "public",
    publicApi: "remote_tabix",
    supportsTopHits: false,
    remoteTabixPop: "CSA",
    url: "https://pan-ukb-us-east-1.s3.amazonaws.com",
    genomeBuild: "GRCh37",
    ancestryGroup: "South Asian",
    modality: "Multi-domain",
    defaultLdPopulation: "SAS",
    cohortLabel: "Central/South Asian (SAS)",
    binaryEffectScale: "log_odds",
    description:
      "Multi-domain SAIGE GWAS in Central and South Asian genetic ancestry UK Biobank participants queried live via HTTP byte-range Cloud Tabix.",
    heroSummary:
      "South Asian genetic ancestry UK Biobank GWAS across 2,646 clinical and biomarker traits via live Cloud Tabix.",
    phenotypes: "2,646",
    variants: "~28 million",
    participants: "8,876",
    methodsSummary:
      "Pan-UK Biobank Central/South Asian ancestry stratum (8,876 UK Biobank participants; disjoint from White British EUR analyses), analyzed with SAIGE logistic and IRNT linear models on GRCh37 and served live via public AWS S3 HTTP byte-range Tabix seeks.",
    dataUsage: {
      text: "Results are queried live from the public Pan-UK Biobank AWS Open Data bucket (pan.ukbb.broadinstitute.org). Cite Karczewski et al., Nature Genetics 57, 2408-2417 (2025) and acknowledge UK Biobank participants.",
      url: "https://pan.ukbb.broadinstitute.org/docs/terms",
    },
  },
  {
    id: "pan-ukbb-amr",
    name: "Pan-UK Biobank Admixed American (AMR)",
    shortName: "Pan-UKBB AMR",
    source: "public",
    publicApi: "remote_tabix",
    supportsTopHits: false,
    remoteTabixPop: "AMR",
    url: "https://pan-ukb-us-east-1.s3.amazonaws.com",
    genomeBuild: "GRCh37",
    ancestryGroup: "Admixed American",
    modality: "Multi-domain",
    defaultLdPopulation: "AMR",
    cohortLabel: "Admixed American (AMR)",
    binaryEffectScale: "log_odds",
    description:
      "Multi-domain SAIGE GWAS in Admixed American genetic ancestry UK Biobank participants queried live via HTTP byte-range Cloud Tabix.",
    heroSummary:
      "Admixed American UK Biobank GWAS across 966 clinical and biomarker traits via live Cloud Tabix.",
    phenotypes: "966",
    variants: "~28 million",
    participants: "980",
    methodsSummary:
      "Pan-UK Biobank Admixed American ancestry stratum (980 UK Biobank participants; disjoint from White British EUR analyses), analyzed with SAIGE logistic and IRNT linear models on GRCh37 and served live via public AWS S3 HTTP byte-range Tabix seeks.",
    dataUsage: {
      text: "Results are queried live from the public Pan-UK Biobank AWS Open Data bucket (pan.ukbb.broadinstitute.org). Cite Karczewski et al., Nature Genetics 57, 2408-2417 (2025) and acknowledge UK Biobank participants.",
      url: "https://pan.ukbb.broadinstitute.org/docs/terms",
    },
  },
  {
    id: "helios-sg",
    name: "HELIOS Singapore Metabolomics (SG10K)",
    shortName: "HELIOS SG",
    source: "public",
    publicApi: "remote_tabix",
    remoteTabixFormat: "gwas_ssf",
    gwasCatalogPubmedId: "41469377",
    gwasCatalogAccessionRange: ["GCST90557814", "GCST90557966"],
    supportsTopHits: false,
    url: "https://ftp.ebi.ac.uk",
    genomeBuild: "GRCh38",
    ancestryGroup: "Multi-ancestry",
    modality: "Metabolomics",
    cohortLabel: "Singapore Chinese, Malay & Indian (EAS/SEA/SAS)",
    description:
      "Multi-ethnic Singapore whole-genome sequencing metabolomics GWAS across 153 circulating Metabolon metabolites in 8,234 Chinese, Malay, and Indian HELIOS (SG10K) participants, queried live via EBI GWAS-SSF Cloud Tabix.",
    heroSummary:
      "Multi-ethnic Singapore WGS metabolomics GWAS (Chinese, Malay & Indian; N = 8,234) via live EBI Cloud Tabix.",
    phenotypes: "153",
    variants: "~10 million",
    participants: "8,234",
    methodsSummary:
      "Health for Life in Singapore (HELIOS; SG10K programme) whole-genome sequencing GWAS across 153 untargeted Metabolon plasma metabolites in 8,234 Chinese (EAS), Malay (SEA), and Indian (SAS) Singaporean adults, analyzed with REGENIE v3.4 (age, sex, 20 PCs, batch) on GRCh38 and streamed live via EBI GWAS Catalog harmonised GWAS-SSF v1.0 HTTP byte-range Tabix (PMID: 41469377; disjoint from UK Biobank, FinnGen, EstBB, BBJ, and TPMI).",
    dataUsage: {
      text: "Results are queried live from NHGRI-EBI GWAS Catalog harmonised GWAS-SSF v1.0 archives (GCST90557814–GCST90557966; CC0 1.0 Public Domain). Cite Wang, Mina et al., Nature Communications (2025), doi:10.1038/s41467-025-65774-0 (PMID: 41469377).",
      url: "https://www.ebi.ac.uk/gwas/publications/41469377",
      license: { name: "CC0 1.0", url: "https://creativecommons.org/publicdomain/zero/1.0/" },
    },
  },
];

export const LOCAL_DATASET = DATASETS[0];

/** All public biobank datasets (excluding the optional mounted local release). */
export const PUBLIC_DATASETS: readonly Dataset[] = DATASETS.filter(
  (dataset) => dataset.source === "public",
);

/** Human-readable API contract badge for public and local datasets. */
export function datasetApiLabel(dataset: Pick<Dataset, "source" | "publicApi">): string {
  if (dataset.source === "local") return "Local release";
  if (dataset.publicApi === "pheweb2") return "PheWeb 2";
  if (dataset.publicApi === "finngen") return "FinnGen";
  if (dataset.publicApi === "remote_tabix") return "Cloud Tabix";
  return "PheWeb 1";
}

/**
 * The one page that belongs to no single dataset: a query asked of each of them.
 */
export const ALL_DATASETS_PATH = "/search";

/** Home page for the optional mounted local release (`/` always lands on All datasets). */
export const LOCAL_DATASET_HOME_PATH = "/local";

/** Platform overview and attribution page when "All datasets" is selected. */
export const ALL_DATASETS_ABOUT_PATH = "/about/all";

/** Live cross-biobank allele-aligned variant comparison workspace and its API routes. */
export const GLOBAL_VARIANT_COMPARE_PATH = "/variants/compare";
export const GLOBAL_VARIANT_COMPARE_API_PATH = "/api/variants/compare";
export const GLOBAL_VARIANT_COLOC_API_PATH = "/api/variants/coloc";

/** Exact: a path beneath it is an ordinary local path. */
export function isAllDatasetsPath(pathname: string): boolean {
  return pathname === ALL_DATASETS_PATH;
}

/** Exact: matches only the cross-biobank variant comparison page and its data API. */
export function isGlobalVariantComparePath(pathname: string): boolean {
  return pathname === GLOBAL_VARIANT_COMPARE_PATH || pathname === GLOBAL_VARIANT_COMPARE_API_PATH;
}

/** Pages that span all datasets rather than belonging to one selected study. */
export function isAllDatasetsChromePath(pathname: string): boolean {
  return (
    pathname === "/" ||
    isAllDatasetsPath(pathname) ||
    pathname === GLOBAL_VARIANT_COMPARE_PATH ||
    pathname === ALL_DATASETS_ABOUT_PATH
  );
}

export function datasetGroupLabel(dataset: Dataset, plural = false): string {
  return dataset.publicApi === "pheweb2"
    ? (plural ? "Analysis groups" : "Analysis group")
    : (plural ? "Ancestries" : "Ancestry");
}

/** One group, as running text names it. */
export function datasetGroupNoun(dataset: Dataset): string {
  return datasetGroupLabel(dataset).toLowerCase();
}

export function getDataset(id: string): Dataset | undefined {
  return DATASETS.find((dataset) => dataset.id === id);
}

/**
 * Every available dataset, with the registry's local placeholder replaced by
 * `local` when a local release is mounted, or omitted when `includeLocal` is false.
 */
export function datasetsWithLocal(local: Dataset, includeLocal = true): Dataset[] {
  if (!includeLocal) return [...PUBLIC_DATASETS];
  return DATASETS.map((entry) => (entry.source === "local" ? local : entry));
}

export function datasetFromPathname(pathname: string): Dataset {
  return datasetForRequestPath(pathname) ?? LOCAL_DATASET;
}

/** Scoped URLs must resolve explicitly; an unknown source never selects local data. */
export function scopedDataset(encodedId: string): Dataset | undefined {
  try {
    const dataset = getDataset(decodeURIComponent(encodedId));
    return dataset?.source === "public" ? dataset : undefined;
  } catch {
    return undefined;
  }
}

export function datasetForRequestPath(pathname: string): Dataset | undefined {
  const scoped = /^\/(?:api\/)?datasets(?:\/|$)/.test(pathname);
  if (!scoped) return LOCAL_DATASET;
  const match = /^\/(?:api\/)?datasets\/([^/]+)(?:\/|$)/.exec(pathname);
  return match ? scopedDataset(match[1]) : undefined;
}

/** Each segment is a decoded identity, not a path or an upstream URL. */
export function datasetHref(dataset: Pick<Dataset, "source" | "id">, ...segments: string[]): string {
  const base = dataset.source === "local" ? "" : `/datasets/${dataset.id}`;
  const path = `${base}/${segments.map(encodeURIComponent).join("/")}`.replace(/\/+$/, "");
  return path || (dataset.source === "local" ? LOCAL_DATASET_HOME_PATH : "/");
}

/** A coordinate or trait code must never carry over to a different study. */
export function datasetSwitchHref(dataset: Dataset): string {
  return datasetHref(dataset);
}

/** Keep navigation and API requests in the current study; health and the dataset catalog are global. */
export function scopeDatasetHref(dataset: Pick<Dataset, "source" | "id">, href: string): string {
  if (
    !href.startsWith("/") ||
    href.startsWith("//") ||
    /^\/datasets(?:[/?#]|$)/.test(href) ||
    /^\/local(?:[?#]|$)/.test(href) ||
    /^\/search(?:[?#]|$)/.test(href) ||
    /^\/variants\/compare(?:[?#]|$)/.test(href) ||
    /^\/about\/all(?:[?#]|$)/.test(href) ||
    /^\/api\/(?:health|datasets)(?:[/?#]|$)/.test(href) ||
    /^\/api\/variants\/(?:compare|coloc)(?:[?#]|$)/.test(href)
  )
    return href;
  if (dataset.source === "local") {
    if (href === "/") return LOCAL_DATASET_HOME_PATH;
    if (href.startsWith("/?") || href.startsWith("/#")) {
      return `${LOCAL_DATASET_HOME_PATH}${href.slice(1)}`;
    }
    return href;
  }
  if (href.startsWith("/api/"))
    return `/api/datasets/${dataset.id}/${href.slice(5)}`;
  const suffix =
    href === "/"
      ? ""
      : href.startsWith("/?") || href.startsWith("/#")
        ? href.slice(1)
        : href;
  return `${datasetHref(dataset)}${suffix}`;
}
