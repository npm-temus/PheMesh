use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs::{self, File};
use std::io::{BufRead, BufReader, BufWriter, Write};
use std::path::Path;

use flate2::read::MultiGzDecoder;
use rusqlite::{Connection, params};

use crate::catalog::curl_download_resumable;
use crate::stats::{CHROM_ORDER, chrom_rank, normalize_chrom};

const GENCODE_V37_GTF_URL: &str =
    "https://ftp.ebi.ac.uk/pub/databases/gencode/Gencode_human/release_37/gencode.v37.basic.annotation.gtf.gz";
const HGNC_COMPLETE_SET_URL: &str =
    "https://storage.googleapis.com/public-download-files/hgnc/tsv/tsv/hgnc_complete_set.txt";

#[derive(Debug, Clone)]
pub struct GeneEntry {
    pub id: u32,
    pub chrom: &'static str,
    pub start1: u32,
    pub end1: u32,
    pub symbol: String,
    pub ensembl_id: String,
}

pub struct GeneIndex {
    pub genes: Vec<GeneEntry>,
    /// Per-chromosome sorted lists of `(start1, end1, gene_id)` sorted by `start1`.
    by_chrom: Vec<Vec<(u32, u32, u32)>>,
    /// Per-chromosome prefix maximum of `end1` so overlap search terminates in O(log G).
    max_end_prefix: Vec<Vec<u32>>,
}

impl GeneIndex {
    pub fn from_genes(genes: Vec<GeneEntry>) -> Self {
        let mut by_chrom: Vec<Vec<(u32, u32, u32)>> = vec![Vec::new(); CHROM_ORDER.len()];
        for g in &genes {
            let idx = chrom_rank(g.chrom);
            if idx < CHROM_ORDER.len() {
                by_chrom[idx].push((g.start1, g.end1, g.id));
            }
        }
        let mut max_end_prefix: Vec<Vec<u32>> = vec![Vec::new(); CHROM_ORDER.len()];
        for (c_idx, list) in by_chrom.iter_mut().enumerate() {
            list.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)).then_with(|| a.2.cmp(&b.2)));
            let mut running = 0u32;
            let mut pref = Vec::with_capacity(list.len());
            for &(_, end1, _) in list.iter() {
                if end1 > running {
                    running = end1;
                }
                pref.push(running);
            }
            max_end_prefix[c_idx] = pref;
        }
        Self {
            genes,
            by_chrom,
            max_end_prefix,
        }
    }

    /// Find overlapping genes (if any); otherwise the single nearest gene on the same chromosome.
    /// Returns gene IDs into `self.genes`.
    pub fn nearest_gene_ids(&self, chrom_idx: usize, pos: u32, out: &mut Vec<u32>) {
        out.clear();
        if chrom_idx >= self.by_chrom.len() {
            return;
        }
        let list = &self.by_chrom[chrom_idx];
        if list.is_empty() {
            return;
        }
        let pref = &self.max_end_prefix[chrom_idx];

        // First index with start1 > pos. All potentially overlapping genes have index < upper.
        let upper = list.partition_point(|&(start1, _, _)| start1 <= pos);

        // Scan backwards from upper while prefix max_end >= pos to collect exact overlaps.
        let mut i = upper;
        while i > 0 {
            i -= 1;
            if pref[i] < pos {
                break;
            }
            let (start1, end1, gid) = list[i];
            if start1 <= pos && end1 >= pos {
                out.push(gid);
            }
        }
        if !out.is_empty() {
            out.reverse();
            return;
        }

        // No overlapping gene: find nearest gene (either right neighbor at `upper` or closest left gene ending before `pos`).
        let mut best_dist = u32::MAX;
        let mut best_gid: Option<u32> = None;

        if upper < list.len() {
            let (start1, _, gid) = list[upper];
            let d = start1.saturating_sub(pos);
            best_dist = d;
            best_gid = Some(gid);
        }

        // Left side: walk back while `pos - pref[j] <= best_dist` (usually 1–3 steps!).
        let mut j = upper;
        while j > 0 {
            j -= 1;
            if pos.saturating_sub(pref[j]) > best_dist {
                break;
            }
            let (_, end1, gid) = list[j];
            let d = pos.saturating_sub(end1);
            if d < best_dist {
                best_dist = d;
                best_gid = Some(gid);
            }
        }

        if let Some(gid) = best_gid {
            out.push(gid);
        }
    }

    pub fn format_gene_names(&self, ids: &[u32]) -> String {
        if ids.is_empty() {
            return String::new();
        }
        if ids.len() == 1 {
            return self.genes[ids[0] as usize].symbol.clone();
        }
        let mut s = String::new();
        for (i, &id) in ids.iter().enumerate() {
            if i > 0 {
                s.push(',');
            }
            s.push_str(&self.genes[id as usize].symbol);
        }
        s
    }
}

fn parse_gtf_attr<'a>(attrs: &'a str, key: &str) -> Option<&'a str> {
    let needle = format!("{key} \"");
    let start = attrs.find(&needle)? + needle.len();
    let rest = &attrs[start..];
    let end = rest.find('"')?;
    Some(&rest[..end])
}

/// Ensure GENCODE v37 GRCh38 `genes-v37-hg38.bed` and HGNC `gene_aliases-v37.sqlite3` exist,
/// then return the loaded `GeneIndex`.
pub fn prepare_gene_resources(work_ref_dir: &Path, resources_dir: &Path) -> Result<GeneIndex, String> {
    fs::create_dir_all(work_ref_dir).map_err(|e| e.to_string())?;
    fs::create_dir_all(resources_dir).map_err(|e| e.to_string())?;

    let bed_path = resources_dir.join("genes-v37-hg38.bed");
    let alias_db_path = resources_dir.join("gene_aliases-v37.sqlite3");

    let genes = if bed_path.is_file() && alias_db_path.is_file() {
        eprintln!("[stage1] Reusing existing gene resources in {}", resources_dir.display());
        load_genes_from_bed(&bed_path)?
    } else {
        let gtf_path = work_ref_dir.join("gencode.v37.basic.annotation.gtf.gz");
        if !gtf_path.is_file() {
            eprintln!("[stage1] Downloading GENCODE v37 GRCh38 basic GTF...");
            let part = work_ref_dir.join("gencode.v37.basic.annotation.gtf.gz.part");
            curl_download_resumable(GENCODE_V37_GTF_URL, &part, 300)?;
            fs::rename(&part, &gtf_path).map_err(|e| e.to_string())?;
        }
        let hgnc_path = work_ref_dir.join("hgnc_complete_set.txt");
        if !hgnc_path.is_file() {
            eprintln!("[stage1] Downloading HGNC complete gene alias set...");
            let part = work_ref_dir.join("hgnc_complete_set.txt.part");
            curl_download_resumable(HGNC_COMPLETE_SET_URL, &part, 300)?;
            fs::rename(&part, &hgnc_path).map_err(|e| e.to_string())?;
        }

        eprintln!("[stage1] Building genes-v37-hg38.bed from GENCODE v37...");
        let genes = build_genes_bed(&gtf_path, &bed_path)?;
        eprintln!("[stage1] Wrote {} genes to {}", genes.len(), bed_path.display());

        eprintln!("[stage1] Building gene_aliases-v37.sqlite3 from HGNC...");
        let alias_count = build_gene_aliases_db(&hgnc_path, &genes, &alias_db_path)?;
        eprintln!(
            "[stage1] Wrote {} aliases to {}",
            alias_count,
            alias_db_path.display()
        );
        genes
    };

    Ok(GeneIndex::from_genes(genes))
}

fn load_genes_from_bed(bed_path: &Path) -> Result<Vec<GeneEntry>, String> {
    let f = File::open(bed_path).map_err(|e| e.to_string())?;
    let mut genes = Vec::with_capacity(22_000);
    for line in BufReader::new(f).lines() {
        let line = line.map_err(|e| e.to_string())?;
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let parts: Vec<&str> = line.split('\t').collect();
        if parts.len() < 4 {
            continue;
        }
        let Some(chrom) = normalize_chrom(parts[0]) else {
            continue;
        };
        let start0: u32 = match parts[1].parse() {
            Ok(v) => v,
            Err(_) => continue,
        };
        let end1: u32 = match parts[2].parse() {
            Ok(v) => v,
            Err(_) => continue,
        };
        let symbol = parts[3].trim().to_string();
        let ensembl_id = parts.get(4).map(|s| s.trim().to_string()).unwrap_or_default();
        let id = genes.len() as u32;
        genes.push(GeneEntry {
            id,
            chrom,
            start1: start0.saturating_add(1),
            end1,
            symbol,
            ensembl_id,
        });
    }
    Ok(genes)
}

fn build_genes_bed(gtf_gz_path: &Path, bed_path: &Path) -> Result<Vec<GeneEntry>, String> {
    let file = File::open(gtf_gz_path).map_err(|e| e.to_string())?;
    let reader = BufReader::with_capacity(256 * 1024, MultiGzDecoder::new(file));

    // Keep protein_coding + IG/TR genes, preferring autosomal/longest coordinates when duplicate symbols occur
    // (matches PheWeb's ~20k canonical GRCh38 coding-gene table cleanly).
    let mut by_symbol: HashMap<String, (bool, &'static str, u32, u32, String)> = HashMap::new();

    for line_res in reader.lines() {
        let line = line_res.map_err(|e| e.to_string())?;
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let mut cols = line.split('\t');
        let Some(raw_chrom) = cols.next() else { continue };
        let _source = cols.next();
        let Some(feature) = cols.next() else { continue };
        if feature != "gene" {
            continue;
        }
        let Some(start_s) = cols.next() else { continue };
        let Some(end_s) = cols.next() else { continue };
        let _score = cols.next();
        let _strand = cols.next();
        let _frame = cols.next();
        let Some(attrs) = cols.next() else { continue };

        let Some(chrom) = normalize_chrom(raw_chrom) else {
            continue;
        };
        let gene_type = parse_gtf_attr(attrs, "gene_type").unwrap_or("");
        let is_coding = gene_type == "protein_coding"
            || gene_type.starts_with("IG_")
            || gene_type.starts_with("TR_");
        if !is_coding {
            continue;
        }
        let Some(symbol) = parse_gtf_attr(attrs, "gene_name") else {
            continue;
        };
        if symbol.is_empty() {
            continue;
        }
        let start1: u32 = match start_s.parse() {
            Ok(v) if v >= 1 => v,
            _ => continue,
        };
        let end1: u32 = match end_s.parse() {
            Ok(v) if v >= start1 => v,
            _ => continue,
        };
        let ensembl_raw = parse_gtf_attr(attrs, "gene_id").unwrap_or("");
        let ensembl_id = ensembl_raw
            .split('.')
            .next()
            .unwrap_or(ensembl_raw)
            .to_string();

        // Keep the first / longest autosomal record per symbol (skip PAR_Y duplicates when X exists).
        let replace = match by_symbol.get(symbol) {
            None => true,
            Some((_, prev_chrom, prev_s, prev_e, _)) => {
                (chrom_rank(chrom) < chrom_rank(prev_chrom))
                    || (chrom == *prev_chrom && (end1 - start1) > (*prev_e - *prev_s))
            }
        };
        if replace {
            by_symbol.insert(symbol.to_string(), (is_coding, chrom, start1, end1, ensembl_id));
        }
    }

    let mut entries: Vec<GeneEntry> = by_symbol
        .into_iter()
        .map(|(symbol, (_, chrom, start1, end1, ensembl_id))| GeneEntry {
            id: 0,
            chrom,
            start1,
            end1,
            symbol,
            ensembl_id,
        })
        .collect();

    entries.sort_by(|a, b| {
        chrom_rank(a.chrom)
            .cmp(&chrom_rank(b.chrom))
            .then_with(|| a.start1.cmp(&b.start1))
            .then_with(|| a.end1.cmp(&b.end1))
            .then_with(|| a.symbol.cmp(&b.symbol))
    });
    for (idx, g) in entries.iter_mut().enumerate() {
        g.id = idx as u32;
    }

    let tmp_path = bed_path.with_extension("bed.tmp");
    {
        let mut w = BufWriter::new(File::create(&tmp_path).map_err(|e| e.to_string())?);
        for g in &entries {
            let start0 = g.start1.saturating_sub(1);
            writeln!(w, "{}\t{}\t{}\t{}\t{}", g.chrom, start0, g.end1, g.symbol, g.ensembl_id)
                .map_err(|e| e.to_string())?;
        }
        w.flush().map_err(|e| e.to_string())?;
    }
    fs::rename(&tmp_path, bed_path).map_err(|e| e.to_string())?;
    Ok(entries)
}

fn split_hgnc_pipe_field(raw: &str) -> impl Iterator<Item = &str> {
    raw.trim()
        .trim_matches('"')
        .split('|')
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn build_gene_aliases_db(
    hgnc_path: &Path,
    genes: &[GeneEntry],
    db_path: &Path,
) -> Result<usize, String> {
    let valid_symbols: HashSet<&str> = genes.iter().map(|g| g.symbol.as_str()).collect();
    let mut alias_map: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();

    let file = File::open(hgnc_path).map_err(|e| e.to_string())?;
    let mut lines = BufReader::new(file).lines();
    let header = lines
        .next()
        .ok_or("Empty HGNC file")?
        .map_err(|e| e.to_string())?;
    let cols: Vec<&str> = header.split('\t').collect();
    let sym_idx = cols.iter().position(|&c| c == "symbol").ok_or("HGNC missing symbol")?;
    let alias_idx = cols.iter().position(|&c| c == "alias_symbol");
    let prev_idx = cols.iter().position(|&c| c == "prev_symbol");

    for line_res in lines {
        let line = line_res.map_err(|e| e.to_string())?;
        if line.is_empty() {
            continue;
        }
        let fields: Vec<&str> = line.split('\t').collect();
        let Some(&raw_sym) = fields.get(sym_idx) else { continue };
        let sym = raw_sym.trim().trim_matches('"');
        if !valid_symbols.contains(sym) {
            continue;
        }
        for idx in [alias_idx, prev_idx].into_iter().flatten() {
            if let Some(&raw_val) = fields.get(idx) {
                for alias in split_hgnc_pipe_field(raw_val) {
                    if alias == sym || valid_symbols.contains(alias) {
                        continue;
                    }
                    alias_map
                        .entry(alias.to_string())
                        .or_default()
                        .insert(sym.to_string());
                    let upper = alias.to_uppercase();
                    if upper != alias && !valid_symbols.contains(upper.as_str()) {
                        alias_map.entry(upper).or_default().insert(sym.to_string());
                    }
                }
            }
        }
    }

    let tmp_path = db_path.with_extension("sqlite3.tmp");
    let _ = fs::remove_file(&tmp_path);
    let mut conn = Connection::open(&tmp_path).map_err(|e| e.to_string())?;
    conn.execute_batch(
        "PRAGMA synchronous=OFF;
         PRAGMA journal_mode=OFF;
         CREATE TABLE gene_aliases (alias TEXT PRIMARY KEY, canonicals_comma TEXT NOT NULL);",
    )
    .map_err(|e| e.to_string())?;

    let count = alias_map.len();
    {
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        {
            let mut stmt = tx
                .prepare("INSERT INTO gene_aliases (alias, canonicals_comma) VALUES (?1, ?2)")
                .map_err(|e| e.to_string())?;
            for (alias, canonicals) in alias_map {
                let joined: Vec<String> = canonicals.into_iter().collect();
                stmt.execute(params![alias, joined.join(",")])
                    .map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
    }
    drop(conn);
    fs::rename(&tmp_path, db_path).map_err(|e| e.to_string())?;
    Ok(count)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_index() -> GeneIndex {
        GeneIndex::from_genes(vec![
            GeneEntry {
                id: 0,
                chrom: "20",
                start1: 1000,
                end1: 5000,
                symbol: "GENEA".to_string(),
                ensembl_id: "ENSG0001".to_string(),
            },
            GeneEntry {
                id: 1,
                chrom: "20",
                start1: 3000,
                end1: 4000,
                symbol: "GENEB".to_string(),
                ensembl_id: "ENSG0002".to_string(),
            },
            GeneEntry {
                id: 2,
                chrom: "20",
                start1: 10000,
                end1: 12000,
                symbol: "GENEC".to_string(),
                ensembl_id: "ENSG0003".to_string(),
            },
        ])
    }

    #[test]
    fn resolves_exact_overlaps_and_nearest_intergenic_genes() {
        let idx = test_index();
        let chr20 = chrom_rank("20");
        let mut ids = Vec::new();

        // Multi-gene overlap
        idx.nearest_gene_ids(chr20, 3500, &mut ids);
        assert_eq!(idx.format_gene_names(&ids), "GENEA,GENEB");

        // Single gene overlap inside longer outer gene past inner gene's end
        idx.nearest_gene_ids(chr20, 4500, &mut ids);
        assert_eq!(idx.format_gene_names(&ids), "GENEA");

        // Intergenic closer to left (GENEA ends at 5000, dist=1000 vs GENEC starts at 10000, dist=4000)
        idx.nearest_gene_ids(chr20, 6000, &mut ids);
        assert_eq!(idx.format_gene_names(&ids), "GENEA");

        // Intergenic closer to right (dist to GENEC = 1000 vs dist to GENEA = 4000)
        idx.nearest_gene_ids(chr20, 9000, &mut ids);
        assert_eq!(idx.format_gene_names(&ids), "GENEC");

        // Upstream of first gene
        idx.nearest_gene_ids(chr20, 100, &mut ids);
        assert_eq!(idx.format_gene_names(&ids), "GENEA");

        // Downstream of last gene
        idx.nearest_gene_ids(chr20, 50_000, &mut ids);
        assert_eq!(idx.format_gene_names(&ids), "GENEC");
    }
}
