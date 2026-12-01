use std::fs;
use std::path::Path;
use std::process::Command;

use rayon::prelude::*;
use serde::{Deserialize, Serialize};

const EBI_API_ORIGIN: &str = "https://www.ebi.ac.uk";
const EBI_FTP_ORIGIN: &str = "https://ftp.ebi.ac.uk";
const EBI_SUMSTATS_PREFIX: &str = "/pub/databases/gwas/summary_statistics";
const PAGE_SIZE: usize = 50;
const MAX_CATALOG_PAGES: u64 = 100;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StudyCatalogEntry {
    pub accession: String,
    pub label: String,
    pub category: Option<String>,
    pub samples: Option<u64>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SidecarMeta {
    pub trait_description: Option<String>,
    pub ontology_mapping: Option<String>,
    pub sample_size: Option<u64>,
    pub genome_assembly: Option<String>,
    pub is_harmonised: Option<bool>,
    pub data_file_md5sum: Option<String>,
}

pub fn gwas_catalog_range_bucket(accession: &str) -> Result<String, String> {
    let clean = accession.trim().to_uppercase();
    let digits = clean
        .strip_prefix("GCST")
        .ok_or_else(|| format!("Invalid GCST accession: {accession}"))?;
    let width = digits.len();
    let num: u64 = digits
        .parse()
        .map_err(|_| format!("Invalid GCST accession number: {accession}"))?;
    if num == 0 {
        return Err(format!("Invalid GCST accession number: {accession}"));
    }
    let start = ((num - 1) / 1000) * 1000 + 1;
    let end = start + 999;
    Ok(format!("GCST{start:0width$}-GCST{end:0width$}"))
}

pub fn build_harmonised_urls(accession: &str) -> Result<(String, String), String> {
    let clean = accession.trim().to_uppercase();
    let bucket = gwas_catalog_range_bucket(&clean)?;
    let data_url = format!(
        "{EBI_FTP_ORIGIN}{EBI_SUMSTATS_PREFIX}/{bucket}/{clean}/harmonised/{clean}.h.tsv.gz"
    );
    let meta_url = format!("{data_url}-meta.yaml");
    Ok((data_url, meta_url))
}

pub fn curl_fetch_text(url: &str, timeout_secs: u64) -> Result<String, String> {
    let out = Command::new("curl")
        .args([
            "-fsSL",
            "--retry",
            "5",
            "--retry-delay",
            "2",
            "--retry-all-errors",
            "--connect-timeout",
            "30",
            "--max-time",
            &timeout_secs.to_string(),
            "-H",
            "Accept: application/json, text/plain, */*",
            url,
        ])
        .output()
        .map_err(|e| format!("Failed to spawn curl for {url}: {e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(format!("curl failed for {url} ({}): {stderr}", out.status));
    }
    String::from_utf8(out.stdout).map_err(|e| format!("Non-UTF8 response from {url}: {e}"))
}

pub fn curl_download_resumable(url: &str, dest_part: &Path, timeout_secs: u64) -> Result<(), String> {
    if let Some(parent) = dest_part.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("mkdir {}: {e}", parent.display()))?;
    }
    let out = Command::new("curl")
        .args([
            "-fsSL",
            "-C",
            "-",
            "--retry",
            "6",
            "--retry-delay",
            "3",
            "--retry-all-errors",
            "--connect-timeout",
            "30",
            "--max-time",
            &timeout_secs.to_string(),
            "-o",
            dest_part.to_str().ok_or("Invalid UTF-8 destination path")?,
            url,
        ])
        .output()
        .map_err(|e| format!("Failed to spawn curl download for {url}: {e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        return Err(format!(
            "curl download failed for {url} ({}): {}",
            out.status,
            stderr.trim()
        ));
    }
    Ok(())
}

fn parse_sample_size_text(raw: &str) -> Option<u64> {
    let mut total = 0u64;
    let mut current = String::new();
    let flush = |cur: &mut String, total: &mut u64| {
        if !cur.is_empty() {
            let clean: String = cur.chars().filter(|c| c.is_ascii_digit()).collect();
            if let Ok(v) = clean.parse::<u64>()
                && v > 0
            {
                *total = total.saturating_add(v);
            }
            cur.clear();
        }
    };
    for ch in raw.chars() {
        if ch.is_ascii_digit() || (ch == ',' && !current.is_empty()) {
            current.push(ch);
        } else {
            flush(&mut current, &mut total);
        }
    }
    flush(&mut current, &mut total);
    if total > 0 { Some(total) } else { None }
}

fn parse_studies_page(payload: &serde_json::Value) -> Result<(Vec<StudyCatalogEntry>, usize), String> {
    let raw_total_pages = payload
        .get("page")
        .and_then(|p| p.get("totalPages"))
        .and_then(|v| v.as_u64())
        .unwrap_or(1);
    if raw_total_pages > MAX_CATALOG_PAGES {
        eprintln!(
            "[stage1] WARNING: GWAS Catalog returned {raw_total_pages} pages; capping at {MAX_CATALOG_PAGES} pages ({} studies).",
            MAX_CATALOG_PAGES * PAGE_SIZE as u64
        );
    }
    let total_pages = raw_total_pages.clamp(1, MAX_CATALOG_PAGES) as usize;
    let studies_val = payload
        .get("_embedded")
        .and_then(|e| e.get("studies"))
        .and_then(|s| s.as_array())
        .ok_or("GWAS Catalog page missing _embedded.studies")?;

    let mut out = Vec::new();
    for item in studies_val {
        if item.get("full_summary_stats_available").and_then(|v| v.as_bool()) != Some(true) {
            continue;
        }
        let acc = match item.get("accession_id").and_then(|v| v.as_str()) {
            Some(s) => s.trim().to_uppercase(),
            None => continue,
        };
        if !acc.starts_with("GCST") || acc.len() < 10 {
            continue;
        }
        let label = item
            .get("disease_trait")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| acc.clone());
        let category = item
            .get("efo_traits")
            .and_then(|v| v.as_array())
            .and_then(|arr| arr.first())
            .and_then(|e| e.get("efo_trait"))
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let samples = item
            .get("initial_sample_size")
            .and_then(|v| v.as_str())
            .and_then(parse_sample_size_text);
        out.push(StudyCatalogEntry {
            accession: acc,
            label,
            category,
            samples,
        });
    }
    Ok((out, total_pages))
}

/// Dynamically fetch and cache the full study catalog for a GWAS Catalog PubMed ID (zero hardcoding).
pub fn load_or_fetch_catalog(pubmed_id: &str, cache_path: &Path) -> Result<Vec<StudyCatalogEntry>, String> {
    if cache_path.is_file() {
        let text = fs::read_to_string(cache_path)
            .map_err(|e| format!("Read {}: {e}", cache_path.display()))?;
        let parsed: Vec<StudyCatalogEntry> = serde_json::from_str(&text)
            .map_err(|e| format!("Parse {}: {e}", cache_path.display()))?;
        if !parsed.is_empty() {
            return Ok(parsed);
        }
    }

    eprintln!("[stage1] Fetching live EBI GWAS Catalog v2 manifest for PMID {pubmed_id}...");
    let fetch_page = |page: usize| -> Result<(Vec<StudyCatalogEntry>, usize), String> {
        let url = format!(
            "{EBI_API_ORIGIN}/gwas/rest/api/v2/studies?pubmed_id={pubmed_id}&size={PAGE_SIZE}&page={page}"
        );
        let text = curl_fetch_text(&url, 90)?;
        let val: serde_json::Value =
            serde_json::from_str(&text).map_err(|e| format!("Invalid JSON from {url}: {e}"))?;
        parse_studies_page(&val)
    };

    let (mut studies, total_pages) = fetch_page(0)?;
    if total_pages > 1 {
        let rest: Result<Vec<_>, String> = (1..total_pages)
            .into_par_iter()
            .map(fetch_page)
            .collect();
        for (page_studies, _) in rest? {
            studies.extend(page_studies);
        }
    }
    studies.sort_by(|a, b| a.accession.cmp(&b.accession));
    studies.dedup_by(|a, b| a.accession == b.accession);

    if let Some(parent) = cache_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("mkdir {}: {e}", parent.display()))?;
    }
    let tmp = cache_path.with_extension("json.tmp");
    let json = serde_json::to_string_pretty(&studies).map_err(|e| e.to_string())?;
    fs::write(&tmp, format!("{json}\n")).map_err(|e| e.to_string())?;
    fs::rename(&tmp, cache_path).map_err(|e| e.to_string())?;
    eprintln!(
        "[stage1] Cached {} live EBI GWAS Catalog studies for PMID {pubmed_id}.",
        studies.len()
    );
    Ok(studies)
}

pub fn parse_meta_yaml(text: &str) -> SidecarMeta {
    let mut meta = SidecarMeta::default();
    let strip_quotes = |s: &str| {
        s.trim()
            .trim_matches(|c| c == '\'' || c == '"')
            .trim()
            .to_string()
    };
    let mut active_section: Option<&str> = None;

    for raw_line in text.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if let Some(sec) = active_section
            && let Some(rest) = trimmed.strip_prefix("- ")
        {
            let is_quoted = rest.starts_with('\'') || rest.starts_with('"');
            let looks_like_yaml_mapping = !is_quoted
                && rest.split_once(':').is_some_and(|(k, v)| {
                    !k.is_empty()
                        && k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
                        && (v.is_empty() || v.starts_with(' '))
                });
            if !looks_like_yaml_mapping {
                let item = strip_quotes(rest);
                if !item.is_empty() {
                    if sec == "trait_description" && meta.trait_description.is_none() {
                        meta.trait_description = Some(item);
                    } else if sec == "ontology_mapping" && meta.ontology_mapping.is_none() {
                        meta.ontology_mapping = Some(item);
                    }
                }
                continue;
            }
        }

        let kv_line = trimmed.strip_prefix("- ").map(str::trim).unwrap_or(trimmed);
        let Some((raw_k, raw_v)) = kv_line.split_once(':') else {
            active_section = None;
            continue;
        };
        let key = raw_k.trim();
        let val = strip_quotes(raw_v);
        active_section = None;

        match key {
            "trait_description" => {
                if !val.is_empty() {
                    meta.trait_description = Some(val);
                } else {
                    active_section = Some("trait_description");
                }
            }
            "ontology_mapping" => {
                if !val.is_empty() {
                    meta.ontology_mapping = Some(val);
                } else {
                    active_section = Some("ontology_mapping");
                }
            }
            "genome_assembly" if !val.is_empty() => meta.genome_assembly = Some(val),
            "data_file_md5sum" if !val.is_empty() => meta.data_file_md5sum = Some(val.to_lowercase()),
            "is_harmonised" if val == "true" || val == "false" => {
                meta.is_harmonised = Some(val == "true");
            }
            "sample_size" => {
                if let Ok(n) = val.parse::<u64>()
                    && n > 0
                {
                    meta.sample_size = Some(meta.sample_size.unwrap_or(0).saturating_add(n));
                }
            }
            _ => {}
        }
    }
    meta
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_gcst_accessions_to_ebi_thousand_buckets() {
        assert_eq!(
            gwas_catalog_range_bucket("GCST90557814").unwrap(),
            "GCST90557001-GCST90558000"
        );
        assert_eq!(
            gwas_catalog_range_bucket("GCST90558000").unwrap(),
            "GCST90557001-GCST90558000"
        );
        assert_eq!(
            gwas_catalog_range_bucket("GCST90558001").unwrap(),
            "GCST90558001-GCST90559000"
        );
        assert!(gwas_catalog_range_bucket("GCST00000000").is_err());
        assert!(gwas_catalog_range_bucket("NOTAGCST").is_err());

        let (data_url, meta_url) = build_harmonised_urls("gcst90557882").unwrap();
        assert_eq!(
            data_url,
            "https://ftp.ebi.ac.uk/pub/databases/gwas/summary_statistics/GCST90557001-GCST90558000/GCST90557882/harmonised/GCST90557882.h.tsv.gz"
        );
        assert_eq!(meta_url, format!("{data_url}-meta.yaml"));
    }

    #[test]
    fn parses_ebi_sidecar_meta_yaml_block_lists_and_samples() {
        let sample = r#"
# GWAS-SSF metadata
genome_assembly: GRCh38
is_harmonised: true
data_file_md5sum: ABCDEF0123456789abcdef0123456789
trait_description:
  - 'Myristoyl dihydrosphingomyelin (d18:0/14:0) levels'
ontology_mapping:
  - EFO_0010539
samples:
  - sample_size: 5200
  - sample_size: 3034
"#;
        let meta = parse_meta_yaml(sample);
        assert_eq!(meta.genome_assembly.as_deref(), Some("GRCh38"));
        assert_eq!(meta.is_harmonised, Some(true));
        assert_eq!(
            meta.data_file_md5sum.as_deref(),
            Some("abcdef0123456789abcdef0123456789")
        );
        assert_eq!(
            meta.trait_description.as_deref(),
            Some("Myristoyl dihydrosphingomyelin (d18:0/14:0) levels")
        );
        assert_eq!(meta.ontology_mapping.as_deref(), Some("EFO_0010539"));
        assert_eq!(meta.sample_size, Some(8234));

        // Also handles unquoted lipid names containing colons like (16:0/20:4n6)
        let unquoted = "trait_description:\n  - 1-palmitoyl-2-arachidonoyl-gpc (16:0/20:4n6) levels\n";
        assert_eq!(
            parse_meta_yaml(unquoted).trait_description.as_deref(),
            Some("1-palmitoyl-2-arachidonoyl-gpc (16:0/20:4n6) levels")
        );
    }

    #[test]
    fn filters_studies_page_to_full_sumstats_available() {
        let payload = serde_json::json!({
            "page": { "totalPages": 4 },
            "_embedded": {
                "studies": [
                    {
                        "accession_id": "GCST90557882",
                        "full_summary_stats_available": true,
                        "disease_trait": "Sphingomyelin levels",
                        "efo_traits": [{ "efo_trait": "sphingomyelin measurement" }],
                        "initial_sample_size": "5,200 East Asian, 3,034 South Asian"
                    },
                    {
                        "accession_id": "GCST90557999",
                        "full_summary_stats_available": false,
                        "disease_trait": "No sumstats"
                    }
                ]
            }
        });
        let (studies, pages) = parse_studies_page(&payload).unwrap();
        assert_eq!(pages, 4);
        assert_eq!(studies.len(), 1);
        assert_eq!(studies[0].accession, "GCST90557882");
        assert_eq!(studies[0].samples, Some(8234));
        assert_eq!(studies[0].category.as_deref(), Some("sphingomyelin measurement"));
    }
}
