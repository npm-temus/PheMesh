use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AncestryProfile {
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub pooled: bool,
    pub color: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MethodNote {
    pub title: String,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DatasetProfile {
    pub name: String,
    pub short_name: String,
    pub identity_status: String,
    pub genome_build: String,
    pub ancestry_group: String,
    pub modality: String,
    pub default_ld_population: Option<String>,
    #[serde(default)]
    pub overlap_groups: Option<Vec<String>>,
    pub declared_disjoint_public: Option<bool>,
    pub participants: String,
    pub default_sample_size: Option<u64>,
    pub description: String,
    pub provenance: String,
    #[serde(default)]
    pub methods: Vec<MethodNote>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PrefixCategoryRule {
    pub prefix: String,
    pub category: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KeywordCategoryRule {
    pub category: String,
    pub keywords: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CategoryRules {
    pub default_category: Option<String>,
    #[serde(default)]
    pub prefix_rules: Vec<PrefixCategoryRule>,
    #[serde(default)]
    pub keyword_rules: Vec<KeywordCategoryRule>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IngestProfile {
    pub schema_version: u32,
    pub id: String,
    pub pubmed_id: String,
    pub ancestry: AncestryProfile,
    pub dataset: DatasetProfile,
    #[serde(default)]
    pub category_rules: Option<CategoryRules>,
}

impl IngestProfile {
    pub fn load(path: &Path) -> Result<Self, String> {
        let text = fs::read_to_string(path)
            .map_err(|e| format!("Failed to read profile {}: {e}", path.display()))?;
        let profile: Self = serde_json::from_str(&text)
            .map_err(|e| format!("Invalid profile JSON {}: {e}", path.display()))?;
        profile.validate()?;
        Ok(profile)
    }

    pub fn validate(&self) -> Result<(), String> {
        if self.schema_version != 1 {
            return Err(format!("Unsupported profile schemaVersion: {}", self.schema_version));
        }
        if !self.pubmed_id.chars().all(|c| c.is_ascii_digit()) || self.pubmed_id.len() < 5 {
            return Err(format!("Invalid pubmedId in profile: {}", self.pubmed_id));
        }
        if self.ancestry.id.trim().is_empty() {
            return Err("Profile ancestry.id must be non-empty".to_string());
        }
        if self.dataset.genome_build != "GRCh38" {
            return Err(format!(
                "PheMesh local releases require genomeBuild GRCh38 (got {})",
                self.dataset.genome_build
            ));
        }
        if let Some(ref groups) = self.dataset.overlap_groups {
            if groups.iter().any(|g| g.trim().is_empty()) {
                return Err("Profile dataset.overlapGroups entries must be non-empty".to_string());
            }
            if self.dataset.declared_disjoint_public == Some(true) && !groups.is_empty() {
                return Err(
                    "Profile dataset cannot set declaredDisjointPublic: true alongside non-empty overlapGroups"
                        .to_string(),
                );
            }
        }
        Ok(())
    }

    pub fn fallback_for_pmid(pubmed_id: &str) -> Self {
        Self {
            schema_version: 1,
            id: format!("gwas-catalog-pmid-{pubmed_id}"),
            pubmed_id: pubmed_id.to_string(),
            ancestry: AncestryProfile {
                id: "all".to_string(),
                label: "All participants".to_string(),
                pooled: true,
                color: "#584199".to_string(),
            },
            dataset: DatasetProfile {
                name: format!("EBI GWAS Catalog PMID {pubmed_id}"),
                short_name: format!("PMID {pubmed_id}"),
                identity_status: "unverified".to_string(),
                genome_build: "GRCh38".to_string(),
                ancestry_group: "Multi-ancestry".to_string(),
                modality: "Multi-domain".to_string(),
                default_ld_population: Some("ALL".to_string()),
                overlap_groups: None,
                declared_disjoint_public: None,
                participants: "Not supplied".to_string(),
                default_sample_size: None,
                description: format!(
                    "Local PheMesh release built from NHGRI-EBI GWAS Catalog harmonised GWAS-SSF v1.0 archives for PMID {pubmed_id}."
                ),
                provenance: format!(
                    "Imported from NHGRI-EBI GWAS Catalog harmonised GWAS-SSF v1.0 (PMID {pubmed_id})."
                ),
                methods: Vec::new(),
            },
            category_rules: None,
        }
    }

    /// Classify a trait label using declarative profile rules, falling back to upstream EFO category.
    pub fn classify_category(&self, label: &str, upstream_category: Option<&str>) -> String {
        let Some(ref rules) = self.category_rules else {
            return upstream_category
                .filter(|s| !s.trim().is_empty())
                .unwrap_or("Uncategorized")
                .to_string();
        };
        let trimmed = label.trim();
        let lower = trimmed.to_ascii_lowercase();
        for rule in &rules.prefix_rules {
            if lower.starts_with(&rule.prefix.to_ascii_lowercase()) {
                return rule.category.clone();
            }
        }
        for rule in &rules.keyword_rules {
            if rule
                .keywords
                .iter()
                .any(|kw| lower.contains(&kw.to_ascii_lowercase()))
            {
                return rule.category.clone();
            }
        }
        rules
            .default_category
            .clone()
            .or_else(|| {
                upstream_category
                    .filter(|s| !s.trim().is_empty())
                    .map(str::to_string)
            })
            .unwrap_or_else(|| "Uncategorized".to_string())
    }
}

pub struct CliArgs {
    pub profile: IngestProfile,
    pub out_dir: PathBuf,
    pub work_dir: PathBuf,
    pub download_jobs: usize,
    pub process_jobs: usize,
    pub limit: Option<usize>,
    pub cleanup_raw: bool,
    pub clean_work: bool,
    pub skip_matrix: bool,
    pub dry_run: bool,
}

pub fn parse_cli_args() -> Result<CliArgs, String> {
    let mut profile_path: Option<PathBuf> = None;
    let mut pmid_override: Option<String> = None;
    let mut out_dir = PathBuf::from("./data");
    let mut work_dir: Option<PathBuf> = None;
    let mut download_jobs = 12usize;
    let mut process_jobs = 8usize;
    let mut limit: Option<usize> = None;
    let mut cleanup_raw = true;
    let mut clean_work = false;
    let mut skip_matrix = false;
    let mut dry_run = false;

    let args: Vec<String> = std::env::args().skip(1).collect();
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--profile" => {
                i += 1;
                profile_path = Some(PathBuf::from(args.get(i).ok_or("--profile requires a value")?));
            }
            "--pmid" => {
                i += 1;
                pmid_override = Some(args.get(i).ok_or("--pmid requires a value")?.clone());
            }
            "--out" => {
                i += 1;
                out_dir = PathBuf::from(args.get(i).ok_or("--out requires a value")?);
            }
            "--work" => {
                i += 1;
                work_dir = Some(PathBuf::from(args.get(i).ok_or("--work requires a value")?));
            }
            "--download-jobs" => {
                i += 1;
                download_jobs = args
                    .get(i)
                    .ok_or("--download-jobs requires a value")?
                    .parse()
                    .map_err(|_| "--download-jobs must be a positive integer")?;
            }
            "--process-jobs" => {
                i += 1;
                process_jobs = args
                    .get(i)
                    .ok_or("--process-jobs requires a value")?
                    .parse()
                    .map_err(|_| "--process-jobs must be a positive integer")?;
            }
            "--limit" => {
                i += 1;
                limit = Some(
                    args.get(i)
                        .ok_or("--limit requires a value")?
                        .parse()
                        .map_err(|_| "--limit must be a positive integer")?,
                );
            }
            "--keep-raw" => cleanup_raw = false,
            "--clean-work" => clean_work = true,
            "--skip-matrix" => skip_matrix = true,
            "--dry-run" => dry_run = true,
            "--help" | "-h" => {
                println!(
                    "Usage: phemesh-ingest [--profile <profile.json>] [--pmid <id>] [--out ./data] [--work <dir>] [--download-jobs 12] [--process-jobs 8] [--limit N] [--keep-raw] [--clean-work] [--skip-matrix] [--dry-run]"
                );
                std::process::exit(0);
            }
            other => return Err(format!("Unknown argument: {other}")),
        }
        i += 1;
    }

    let mut profile = match profile_path {
        Some(path) => IngestProfile::load(&path)?,
        None => {
            let pmid = pmid_override
                .as_deref()
                .ok_or("Supply either --profile <profile.json> or --pmid <pubmed_id>")?;
            IngestProfile::fallback_for_pmid(pmid)
        }
    };
    if let Some(pmid) = pmid_override {
        profile.pubmed_id = pmid;
        profile.validate()?;
    }

    let work_dir = work_dir.unwrap_or_else(|| out_dir.join(".ingest-work"));
    let max_cpus = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(8);

    Ok(CliArgs {
        profile,
        out_dir,
        work_dir,
        download_jobs: download_jobs.clamp(1, 24),
        process_jobs: process_jobs.clamp(1, max_cpus),
        limit,
        cleanup_raw,
        clean_work,
        skip_matrix,
        dry_run,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loads_helios_profile_and_classifies_categories() {
        let profile_path = Path::new(env!("CARGO_MANIFEST_DIR")).join("profiles/helios-sg10k.json");
        let profile = IngestProfile::load(&profile_path).expect("valid helios profile");
        assert_eq!(profile.pubmed_id, "41469377");
        assert_eq!(profile.ancestry.id, "sg-all");
        assert_eq!(profile.dataset.declared_disjoint_public, None);
        assert_eq!(
            profile.dataset.overlap_groups.as_deref(),
            Some(&["helios-sg".to_string()][..])
        );

        let mut contradictory = profile.clone();
        contradictory.dataset.declared_disjoint_public = Some(true);
        assert!(contradictory.validate().is_err());

        // Ensure "Laurate" classifies as Fatty Acids, never Xenobiotics ("urate" false-positive regression guard).
        assert_eq!(
            profile.classify_category("Laurate (12:0) levels", None),
            "Fatty Acids & Acylcarnitines"
        );
        assert_eq!(
            profile.classify_category("Myristoyl dihydrosphingomyelin (d18:0/14:0) levels", None),
            "Sphingolipids"
        );
        assert_eq!(
            profile.classify_category("1-palmitoyl-2-arachidonoyl-gpc (16:0/20:4n6) levels", None),
            "Phospholipids"
        );
        assert_eq!(
            profile.classify_category("X-24947 metabolite level", None),
            "Uncharacterized (X-*)"
        );
        assert_eq!(
            profile.classify_category("16alpha-hydroxy DHEA 3-sulfate levels", None),
            "Steroids"
        );
        assert_eq!(
            profile.classify_category("Creatine levels", None),
            "Amino Acids & Peptides"
        );
    }
}
