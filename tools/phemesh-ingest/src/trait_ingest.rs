use std::cmp::Ordering;
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{BufRead, BufReader, BufWriter, Read, Write};
use std::path::Path;

use flate2::read::MultiGzDecoder;
use md5::{Digest, Md5};
use noodles_bgzf as bgzf;
use noodles_core::Position;
use noodles_csi as csi;
use noodles_csi::binning_index::index::reference_sequence::bin::Chunk;
use noodles_tabix as tabix;
use serde::{Deserialize, Serialize};

use crate::catalog::{
    SidecarMeta, StudyCatalogEntry, build_harmonised_urls, curl_download_resumable,
    curl_fetch_text, parse_meta_yaml,
};
use crate::genes::GeneIndex;
use crate::stats::{
    CHROM_ORDER, GENOME_WIDE_SIG, PEAK_PVAL_THRESHOLD, PeakCandidate, PeakGroupSummary,
    chrom_rank, compare_significance, detect_peaks, format_freq, format_stat, is_autosomal,
    lambda_at_quantile, normalize_chrom, parse_mlogp_from_pval_str, quantile_pvalue,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GeneBestHit {
    pub pval: f64,
    #[serde(default)]
    pub mlogp: Option<f64>,
    pub beta: f64,
    pub sebeta: f64,
    pub af: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TraitSummary {
    pub accession: String,
    pub label: String,
    pub category: Option<String>,
    pub samples: Option<u64>,
    pub total_variants: u64,
    pub autosomal_variants: u64,
    pub lambda_50: Option<f64>,
    pub lambda_01: Option<f64>,
    pub num_peaks: usize,
    pub secondary_num_peaks: usize,
    pub best: Option<PeakCandidate>,
    pub top_hits: Vec<PeakGroupSummary>,
    /// Starting BGZF VirtualPosition `(compressed, uncompressed)` for each chromosome in `pheno_gz/<GCST>.gz`.
    pub chrom_start_vpos: HashMap<String, (u64, u16)>,
    /// Gene index -> best variant in this trait for that gene.
    pub gene_best: Vec<(u32, GeneBestHit)>,
}

struct ParsedRow {
    pos: u32,
    ref_allele: String,
    alt_allele: String,
    rsids: String,
    pval: f64,
    mlogp: Option<f64>,
    pval_str: String,
    beta: f64,
    se: f64,
    af: Option<f64>,
    maf: Option<f64>,
}

pub struct ProcessTraitConfig<'a> {
    pub default_sample_size: Option<u64>,
    pub genes: &'a GeneIndex,
    pub release_dir: &'a Path,
    pub work_dir: &'a Path,
    pub cleanup_raw: bool,
}

pub fn make_pheweb_tabix_header() -> csi::binning_index::index::Header {
    csi::binning_index::index::Header::builder()
        .set_format(csi::binning_index::index::header::Format::Generic(
            csi::binning_index::index::header::format::CoordinateSystem::Gff,
        ))
        .set_reference_sequence_name_index(0)
        .set_start_position_index(1)
        .set_end_position_index(Some(1))
        .set_line_comment_prefix(b'#')
        .set_line_skip_count(0)
        .build()
}

fn md5_file_hex(path: &Path) -> Result<String, String> {
    let mut file = File::open(path).map_err(|e| format!("open {} for md5: {e}", path.display()))?;
    let mut hasher = Md5::new();
    let mut buf = vec![0u8; 1024 * 1024];
    loop {
        let n = file.read(&mut buf).map_err(|e| format!("read md5: {e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(32);
    for b in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{b:02x}");
    }
    Ok(hex)
}

pub fn download_trait_raw(
    entry: &StudyCatalogEntry,
    expected_build: &str,
    work_raw_dir: &Path,
    work_meta_dir: &Path,
) -> Result<(std::path::PathBuf, SidecarMeta), String> {
    fs::create_dir_all(work_raw_dir).map_err(|e| e.to_string())?;
    fs::create_dir_all(work_meta_dir).map_err(|e| e.to_string())?;

    let (data_url, meta_url) = build_harmonised_urls(&entry.accession)?;
    let meta_path = work_meta_dir.join(format!("{}.meta.yaml", entry.accession));
    let meta_text = if meta_path.is_file() {
        fs::read_to_string(&meta_path).map_err(|e| e.to_string())?
    } else {
        let txt = curl_fetch_text(&meta_url, 60)?;
        let tmp = meta_path.with_extension("yaml.tmp");
        fs::write(&tmp, &txt).map_err(|e| e.to_string())?;
        fs::rename(&tmp, &meta_path).map_err(|e| e.to_string())?;
        txt
    };
    let meta = parse_meta_yaml(&meta_text);
    if meta.is_harmonised == Some(false) {
        return Err(format!(
            "{} is not harmonised according to -meta.yaml",
            entry.accession
        ));
    }
    if let Some(ref asm) = meta.genome_assembly
        && !asm.eq_ignore_ascii_case(expected_build)
    {
        return Err(format!(
            "{} genome_assembly is {asm}, expected {expected_build}",
            entry.accession
        ));
    }

    let raw_path = work_raw_dir.join(format!("{}.h.tsv.gz", entry.accession));
    if raw_path.is_file() {
        if let Some(ref expected_md5) = meta.data_file_md5sum {
            let actual = md5_file_hex(&raw_path)?;
            if &actual == expected_md5 {
                return Ok((raw_path, meta));
            }
            eprintln!(
                "[download] {} existing file MD5 mismatch (got {actual}, want {expected_md5}); re-downloading.",
                entry.accession
            );
            let _ = fs::remove_file(&raw_path);
        } else {
            return Ok((raw_path, meta));
        }
    }

    let part_path = work_raw_dir.join(format!("{}.h.tsv.gz.part", entry.accession));
    for attempt in 1..=3 {
        curl_download_resumable(&data_url, &part_path, 900)?;
        if let Some(ref expected_md5) = meta.data_file_md5sum {
            let actual = md5_file_hex(&part_path)?;
            if &actual == expected_md5 {
                fs::rename(&part_path, &raw_path).map_err(|e| e.to_string())?;
                return Ok((raw_path, meta));
            }
            eprintln!(
                "[download] {} attempt {attempt} MD5 mismatch (got {actual}, want {expected_md5}); retrying fresh...",
                entry.accession
            );
            let _ = fs::remove_file(&part_path);
        } else {
            fs::rename(&part_path, &raw_path).map_err(|e| e.to_string())?;
            return Ok((raw_path, meta));
        }
    }
    Err(format!(
        "MD5 verification failed 3 times for {}",
        entry.accession
    ))
}

fn parse_f64_opt(raw: &str) -> Option<f64> {
    let t = raw.trim();
    if t.is_empty() || t == "NA" || t == "." || t.eq_ignore_ascii_case("nan") {
        return None;
    }
    let v: f64 = t.parse().ok()?;
    if v.is_finite() { Some(v) } else { None }
}

fn parse_valid_pval(raw: &str) -> Option<f64> {
    let v = parse_f64_opt(raw)?;
    if (0.0..=1.0).contains(&v) { Some(v) } else { None }
}

pub fn is_trait_done(accession: &str, release_dir: &Path, work_dir: &Path) -> bool {
    let gz = release_dir.join("pheno_gz").join(format!("{accession}.gz"));
    let tbi = release_dir
        .join("pheno_gz")
        .join(format!("{accession}.gz.tbi"));
    let qq = release_dir.join("qq").join(format!("{accession}.json"));
    let sum = work_dir.join("summaries").join(format!("{accession}.json"));
    let ok = work_dir.join("done").join(format!("{accession}.ok"));
    gz.is_file() && tbi.is_file() && qq.is_file() && sum.is_file() && ok.is_file()
}

struct EmitContext<'a, W: Write> {
    acc: &'a str,
    samples_str: &'a str,
    genes: &'a GeneIndex,
    bgzf_writer: &'a mut bgzf::io::Writer<W>,
    indexer: &'a mut tabix::index::Indexer,
    autosomal_pvals: &'a mut Vec<f64>,
    peak_candidates: &'a mut Vec<PeakCandidate>,
    best_overall: &'a mut Option<PeakCandidate>,
    gene_best_map: &'a mut [Option<GeneBestHit>],
    chrom_start_vpos: &'a mut HashMap<String, (u64, u16)>,
    total_variants: &'a mut u64,
    gene_ids_buf: &'a mut Vec<u32>,
    line_buf: &'a mut String,
}

fn flush_chrom_bucket<W: Write>(
    c_idx: usize,
    bucket: &mut Vec<ParsedRow>,
    ctx: &mut EmitContext<'_, W>,
) -> Result<(), String> {
    if bucket.is_empty() {
        return Ok(());
    }
    let chrom = CHROM_ORDER[c_idx];
    let autosomal = is_autosomal(chrom);

    bucket.sort_unstable_by(|a, b| {
        a.pos
            .cmp(&b.pos)
            .then_with(|| a.ref_allele.cmp(&b.ref_allele))
            .then_with(|| a.alt_allele.cmp(&b.alt_allele))
            .then_with(|| compare_significance(a.pval, a.mlogp, b.pval, b.mlogp))
    });

    let mut prev_key: Option<(u32, String, String)> = None;
    let mut recorded_chrom_start = false;

    for row in bucket.drain(..) {
        if let Some((pp, ref pr, ref pa)) = prev_key
            && pp == row.pos
            && pr == &row.ref_allele
            && pa == &row.alt_allele
        {
            continue;
        }
        prev_key = Some((row.pos, row.ref_allele.clone(), row.alt_allele.clone()));

        ctx.genes.nearest_gene_ids(c_idx, row.pos, ctx.gene_ids_buf);
        let nearest_genes = ctx.genes.format_gene_names(ctx.gene_ids_buf);

        for &gid in ctx.gene_ids_buf.iter() {
            let slot = &mut ctx.gene_best_map[gid as usize];
            let replace = match slot {
                None => true,
                Some(prev) => {
                    compare_significance(row.pval, row.mlogp, prev.pval, prev.mlogp)
                        == Ordering::Less
                }
            };
            if replace {
                *slot = Some(GeneBestHit {
                    pval: row.pval,
                    mlogp: row.mlogp,
                    beta: row.beta,
                    sebeta: row.se,
                    af: row.af,
                });
            }
        }

        let af_str = row.af.map(format_freq).unwrap_or_default();
        let maf_str = row.maf.map(format_freq).unwrap_or_default();
        let beta_str = format_stat(row.beta);
        let se_str = format_stat(row.se);

        ctx.line_buf.clear();
        use std::fmt::Write as _;
        let _ = writeln!(
            ctx.line_buf,
            "{chrom}\t{}\t{}\t{}\t{}\t{}\t{}\t{beta_str}\t{se_str}\t{af_str}\t{maf_str}\t{}",
            row.pos,
            row.ref_allele,
            row.alt_allele,
            row.rsids,
            nearest_genes,
            row.pval_str,
            ctx.samples_str
        );

        let start_vpos = ctx.bgzf_writer.virtual_position();
        if !recorded_chrom_start {
            ctx.chrom_start_vpos.insert(
                chrom.to_string(),
                (start_vpos.compressed(), start_vpos.uncompressed()),
            );
            recorded_chrom_start = true;
        }
        ctx.bgzf_writer
            .write_all(ctx.line_buf.as_bytes())
            .map_err(|e| e.to_string())?;
        let end_vpos = ctx.bgzf_writer.virtual_position();

        let pos_core = Position::try_from(row.pos as usize)
            .map_err(|e| format!("Invalid position {}: {e}", row.pos))?;
        ctx.indexer
            .add_record(chrom, pos_core, pos_core, Chunk::new(start_vpos, end_vpos))
            .map_err(|e| format!("Tabix add_record {} {chrom}:{}: {e}", ctx.acc, row.pos))?;

        *ctx.total_variants += 1;
        if autosomal {
            ctx.autosomal_pvals.push(row.pval);
        }

        let is_new_best = match ctx.best_overall {
            None => true,
            Some(b) => {
                compare_significance(row.pval, row.mlogp, b.pval, b.mlogp) == Ordering::Less
            }
        };
        if is_new_best || row.pval <= PEAK_PVAL_THRESHOLD {
            let cand = PeakCandidate {
                chrom: chrom.to_string(),
                pos: row.pos,
                ref_allele: row.ref_allele,
                alt_allele: row.alt_allele,
                rsids: row.rsids,
                nearest_genes,
                pval: row.pval,
                mlogp: row.mlogp,
                beta: row.beta,
                se: row.se,
                af: row.af,
                maf: row.maf,
            };
            if is_new_best {
                *ctx.best_overall = Some(cand.clone());
            }
            if row.pval <= PEAK_PVAL_THRESHOLD {
                ctx.peak_candidates.push(cand);
            }
        }
    }
    Ok(())
}

/// Process one EBI GWAS-SSF archive into canonical PheWeb BGZF + `.tbi` + `qq/*.json` + summary.
///
/// Streams chromosomes one bucket at a time in canonical order (`1..22, X, Y, MT`) to bound peak
/// per-worker RAM, failing closed with an explicit error if non-canonical chromosome order is seen.
pub fn process_trait(
    entry: &StudyCatalogEntry,
    raw_path: &Path,
    meta: &SidecarMeta,
    cfg: &ProcessTraitConfig<'_>,
) -> Result<TraitSummary, String> {
    let acc = &entry.accession;
    let label = meta
        .trait_description
        .clone()
        .unwrap_or_else(|| entry.label.clone());
    let samples = meta
        .sample_size
        .or(entry.samples)
        .or(cfg.default_sample_size);
    let samples_str = samples.map(|n| n.to_string()).unwrap_or_default();
    let category = entry.category.clone();

    let pheno_gz_dir = cfg.release_dir.join("pheno_gz");
    let qq_dir = cfg.release_dir.join("qq");
    let summaries_dir = cfg.work_dir.join("summaries");
    let done_dir = cfg.work_dir.join("done");
    for d in [&pheno_gz_dir, &qq_dir, &summaries_dir, &done_dir] {
        fs::create_dir_all(d).map_err(|e| e.to_string())?;
    }

    let out_gz = pheno_gz_dir.join(format!("{acc}.gz"));
    let out_tbi = pheno_gz_dir.join(format!("{acc}.gz.tbi"));
    let tmp_gz = pheno_gz_dir.join(format!("{acc}.gz.tmp"));
    let tmp_tbi = pheno_gz_dir.join(format!("{acc}.gz.tbi.tmp"));

    let raw_file = File::open(raw_path).map_err(|e| format!("open {}: {e}", raw_path.display()))?;
    let mut reader = BufReader::with_capacity(512 * 1024, MultiGzDecoder::new(raw_file));

    let mut header_line = String::new();
    if reader
        .read_line(&mut header_line)
        .map_err(|e| format!("read header {acc}: {e}"))?
        == 0
    {
        return Err(format!("Empty GWAS-SSF file for {acc}"));
    }
    let cols: Vec<&str> = header_line
        .trim_end_matches(&['\r', '\n'][..])
        .trim_start_matches('#')
        .split('\t')
        .map(str::trim)
        .collect();
    let col_idx = |name: &str| -> Result<usize, String> {
        cols.iter()
            .position(|&c| c == name)
            .ok_or_else(|| format!("{acc}: missing required GWAS-SSF column '{name}'"))
    };
    let i_chrom = col_idx("chromosome")?;
    let i_pos = col_idx("base_pair_location")?;
    let i_alt = col_idx("effect_allele")?;
    let i_ref = col_idx("other_allele")?;
    let i_beta = col_idx("beta")?;
    let i_se = col_idx("standard_error")?;
    let i_pval = col_idx("p_value")?;
    let i_af = cols.iter().position(|&c| c == "effect_allele_frequency");
    let i_rsid = cols.iter().position(|&c| c == "rsid");

    let out_file = File::create(&tmp_gz).map_err(|e| e.to_string())?;
    let mut bgzf_writer = bgzf::io::Writer::new(BufWriter::with_capacity(256 * 1024, out_file));
    bgzf_writer
        .write_all(
            b"#chrom\tpos\tref\talt\trsids\tnearest_genes\tpval\tbeta\tsebeta\taf\tmaf\tnum_samples\n",
        )
        .map_err(|e| e.to_string())?;

    let mut indexer = tabix::index::Indexer::default();
    indexer.set_header(make_pheweb_tabix_header());

    let mut autosomal_pvals: Vec<f64> = Vec::new();
    let mut peak_candidates: Vec<PeakCandidate> = Vec::new();
    let mut best_overall: Option<PeakCandidate> = None;
    let mut gene_best_map: Vec<Option<GeneBestHit>> = vec![None; cfg.genes.genes.len()];
    let mut chrom_start_vpos: HashMap<String, (u64, u16)> = HashMap::new();
    let mut total_variants = 0u64;
    let mut gene_ids_buf: Vec<u32> = Vec::with_capacity(8);
    let mut line_buf = String::with_capacity(256);

    let mut active_chrom_idx: Option<usize> = None;
    let mut active_bucket: Vec<ParsedRow> = Vec::with_capacity(256 * 1024);
    let mut flushed_chroms = [false; 25];
    let mut line = String::with_capacity(256);

    loop {
        line.clear();
        if reader
            .read_line(&mut line)
            .map_err(|e| format!("read row {acc}: {e}"))?
            == 0
        {
            break;
        }
        let trimmed = line.trim_end_matches(&['\r', '\n'][..]);
        if trimmed.is_empty() {
            continue;
        }
        let fields: Vec<&str> = trimmed.split('\t').collect();
        let Some(&raw_chrom) = fields.get(i_chrom) else { continue };
        let Some(chrom) = normalize_chrom(raw_chrom) else { continue };
        let c_idx = chrom_rank(chrom);
        if c_idx >= 25 {
            continue;
        }
        let Some(&raw_pos) = fields.get(i_pos) else { continue };
        let Ok(pos) = raw_pos.trim().parse::<u32>() else { continue };
        if pos == 0 {
            continue;
        }
        let Some(&raw_ref) = fields.get(i_ref) else { continue };
        let Some(&raw_alt) = fields.get(i_alt) else { continue };
        let ref_allele = raw_ref.trim().to_ascii_uppercase();
        let alt_allele = raw_alt.trim().to_ascii_uppercase();
        if ref_allele.is_empty() || alt_allele.is_empty() {
            continue;
        }
        let Some(&raw_beta) = fields.get(i_beta) else { continue };
        let Some(&raw_se) = fields.get(i_se) else { continue };
        let Some(&raw_pval) = fields.get(i_pval) else { continue };
        let Some(beta) = parse_f64_opt(raw_beta) else { continue };
        let Some(se) = parse_f64_opt(raw_se) else { continue };
        if se <= 0.0 {
            continue;
        }
        let Some(pval) = parse_valid_pval(raw_pval) else { continue };
        let mlogp = parse_mlogp_from_pval_str(raw_pval, pval);

        // Flush previous chromosome as soon as chromosome advances in canonical order.
        if let Some(prev_idx) = active_chrom_idx {
            if c_idx != prev_idx {
                if c_idx < prev_idx || flushed_chroms[c_idx] {
                    return Err(format!(
                        "{acc}: chromosomes are not in canonical order ({} appeared after {}); pre-sort input before streaming ingest.",
                        CHROM_ORDER[c_idx], CHROM_ORDER[prev_idx]
                    ));
                }
                let mut ctx = EmitContext {
                    acc,
                    samples_str: &samples_str,
                    genes: cfg.genes,
                    bgzf_writer: &mut bgzf_writer,
                    indexer: &mut indexer,
                    autosomal_pvals: &mut autosomal_pvals,
                    peak_candidates: &mut peak_candidates,
                    best_overall: &mut best_overall,
                    gene_best_map: &mut gene_best_map,
                    chrom_start_vpos: &mut chrom_start_vpos,
                    total_variants: &mut total_variants,
                    gene_ids_buf: &mut gene_ids_buf,
                    line_buf: &mut line_buf,
                };
                flush_chrom_bucket(prev_idx, &mut active_bucket, &mut ctx)?;
                flushed_chroms[prev_idx] = true;
                active_chrom_idx = Some(c_idx);
            }
        } else {
            active_chrom_idx = Some(c_idx);
        }

        let af = i_af
            .and_then(|idx| fields.get(idx))
            .and_then(|s| parse_f64_opt(s))
            .filter(|&v| (0.0..=1.0).contains(&v));
        let maf = af.map(|v| v.min(1.0 - v));
        let rsids = i_rsid
            .and_then(|idx| fields.get(idx))
            .map(|s| s.trim())
            .filter(|s| !s.is_empty() && *s != "NA" && *s != ".")
            .unwrap_or("")
            .to_string();

        active_bucket.push(ParsedRow {
            pos,
            ref_allele,
            alt_allele,
            rsids,
            pval,
            mlogp,
            pval_str: raw_pval.trim().to_string(),
            beta,
            se,
            af,
            maf,
        });
    }

    if let Some(last_idx) = active_chrom_idx {
        let mut ctx = EmitContext {
            acc,
            samples_str: &samples_str,
            genes: cfg.genes,
            bgzf_writer: &mut bgzf_writer,
            indexer: &mut indexer,
            autosomal_pvals: &mut autosomal_pvals,
            peak_candidates: &mut peak_candidates,
            best_overall: &mut best_overall,
            gene_best_map: &mut gene_best_map,
            chrom_start_vpos: &mut chrom_start_vpos,
            total_variants: &mut total_variants,
            gene_ids_buf: &mut gene_ids_buf,
            line_buf: &mut line_buf,
        };
        flush_chrom_bucket(last_idx, &mut active_bucket, &mut ctx)?;
    }

    let mut inner_buf = bgzf_writer.finish().map_err(|e| e.to_string())?;
    inner_buf.flush().map_err(|e| e.to_string())?;
    drop(inner_buf);

    let index = indexer.build();
    tabix::fs::write(&tmp_tbi, &index).map_err(|e| format!("write tbi {acc}: {e}"))?;

    // Compute exact autosomal λ_GC quantiles in O(N).
    let autosomal_variants = autosomal_pvals.len() as u64;
    let p50 = quantile_pvalue(&mut autosomal_pvals, 0.5);
    let p10 = quantile_pvalue(&mut autosomal_pvals, 0.1);
    let p01 = quantile_pvalue(&mut autosomal_pvals, 0.01);
    let p001 = quantile_pvalue(&mut autosomal_pvals, 0.001);
    drop(autosomal_pvals);

    let lambda_50 = p50.and_then(|p| lambda_at_quantile(p, 0.5));
    let lambda_10 = p10.and_then(|p| lambda_at_quantile(p, 0.1));
    let lambda_01 = p01.and_then(|p| lambda_at_quantile(p, 0.01));
    let lambda_001 = p001.and_then(|p| lambda_at_quantile(p, 0.001));

    let mut gc_lambda = serde_json::Map::new();
    if let Some(v) = lambda_50 {
        gc_lambda.insert("0.5".to_string(), serde_json::json!(v));
    }
    if let Some(v) = lambda_10 {
        gc_lambda.insert("0.1".to_string(), serde_json::json!(v));
    }
    if let Some(v) = lambda_01 {
        gc_lambda.insert("0.01".to_string(), serde_json::json!(v));
    }
    if let Some(v) = lambda_001 {
        gc_lambda.insert("0.001".to_string(), serde_json::json!(v));
    }
    let qq_json = serde_json::json!({
        "overall": {
            "count": total_variants,
            "gc_lambda": gc_lambda,
        }
    });
    let qq_path = qq_dir.join(format!("{acc}.json"));
    let qq_tmp = qq_dir.join(format!("{acc}.json.tmp"));
    fs::write(
        &qq_tmp,
        format!(
            "{}\n",
            serde_json::to_string(&qq_json).map_err(|e| e.to_string())?
        ),
    )
    .map_err(|e| e.to_string())?;

    let peak_groups = detect_peaks(peak_candidates);
    let num_peaks = peak_groups
        .iter()
        .filter(|g| g.representative.pval <= GENOME_WIDE_SIG)
        .count();
    let secondary_num_peaks = peak_groups.len();
    let best = peak_groups
        .first()
        .map(|g| g.representative.clone())
        .or(best_overall);

    let gene_best: Vec<(u32, GeneBestHit)> = gene_best_map
        .into_iter()
        .enumerate()
        .filter_map(|(gid, hit)| hit.map(|h| (gid as u32, h)))
        .collect();

    let summary = TraitSummary {
        accession: acc.clone(),
        label,
        category,
        samples,
        total_variants,
        autosomal_variants,
        lambda_50,
        lambda_01,
        num_peaks,
        secondary_num_peaks,
        best,
        top_hits: peak_groups,
        chrom_start_vpos,
        gene_best,
    };

    let sum_path = summaries_dir.join(format!("{acc}.json"));
    let sum_tmp = summaries_dir.join(format!("{acc}.json.tmp"));
    fs::write(
        &sum_tmp,
        serde_json::to_string(&summary).map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;

    fs::rename(&tmp_gz, &out_gz).map_err(|e| e.to_string())?;
    fs::rename(&tmp_tbi, &out_tbi).map_err(|e| e.to_string())?;
    fs::rename(&qq_tmp, &qq_path).map_err(|e| e.to_string())?;
    fs::rename(&sum_tmp, &sum_path).map_err(|e| e.to_string())?;
    fs::write(done_dir.join(format!("{acc}.ok")), "ok\n").map_err(|e| e.to_string())?;

    if cfg.cleanup_raw {
        let _ = fs::remove_file(raw_path);
    }

    Ok(summary)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::genes::GeneEntry;
    use flate2::Compression;
    use flate2::write::GzEncoder;

    #[test]
    fn ingests_synthetic_gwas_ssf_and_orders_extreme_underflowed_pvals_by_mlogp() {
        let tmp = std::env::temp_dir().join(format!("phemesh-trait-ingest-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        let release_dir = tmp.join("release");
        let work_dir = tmp.join("work");
        fs::create_dir_all(&release_dir).unwrap();
        fs::create_dir_all(&work_dir).unwrap();

        let raw_path = tmp.join("GCST90557882.h.tsv.gz");
        {
            let f = File::create(&raw_path).unwrap();
            let mut gz = GzEncoder::new(f, Compression::fast());
            writeln!(
                gz,
                "chromosome\tbase_pair_location\teffect_allele\tother_allele\tbeta\tstandard_error\teffect_allele_frequency\tp_value\trsid"
            )
            .unwrap();
            // Two variants both underflowing f64 to 0.0: 1e-600 must beat 1e-400 as lead peak.
            writeln!(gz, "20\t12978000\tC\tT\t-0.40\t0.01\t0.30\t1e-400\trs100").unwrap();
            writeln!(gz, "20\t12978750\tC\tT\t-0.55\t0.01\t0.31\t1e-600\trs4814176").unwrap();
            writeln!(gz, "20\t13500000\tG\tA\t0.02\t0.02\t0.45\t0.50\trs200").unwrap();
            gz.finish().unwrap();
        }

        let genes = GeneIndex::from_genes(vec![GeneEntry {
            id: 0,
            chrom: "20",
            start1: 12_950_000,
            end1: 13_050_000,
            symbol: "SPTLC3".to_string(),
            ensembl_id: "ENSG00000172296".to_string(),
        }]);
        let entry = StudyCatalogEntry {
            accession: "GCST90557882".to_string(),
            label: "Myristoyl dihydrosphingomyelin".to_string(),
            category: Some("Sphingolipids".to_string()),
            samples: Some(8234),
        };
        let cfg = ProcessTraitConfig {
            default_sample_size: Some(8234),
            genes: &genes,
            release_dir: &release_dir,
            work_dir: &work_dir,
            cleanup_raw: false,
        };

        let summary = process_trait(&entry, &raw_path, &SidecarMeta::default(), &cfg).unwrap();
        assert_eq!(summary.total_variants, 3);
        assert_eq!(summary.num_peaks, 1);
        assert_eq!(summary.best.as_ref().unwrap().rsids, "rs4814176");
        assert!(summary.best.as_ref().unwrap().mlogp.unwrap() > 599.0);
        assert!(is_trait_done("GCST90557882", &release_dir, &work_dir));

        let _ = fs::remove_dir_all(&tmp);
    }
}
