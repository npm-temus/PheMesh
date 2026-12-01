use std::cmp::Ordering;
use std::fs::{self, File};
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};

use rusqlite::{Connection, params};

use crate::config::IngestProfile;
use crate::genes::GeneIndex;
use crate::trait_ingest::TraitSummary;

pub fn build_rsids_sqlite(
    rsid_part_paths: &[PathBuf],
    release_dir: &Path,
) -> Result<u64, String> {
    let sites_dir = release_dir.join("sites");
    fs::create_dir_all(&sites_dir).map_err(|e| e.to_string())?;
    let rsid_db_path = sites_dir.join("cpras-rsids.sqlite3");
    let tmp_rsid_db = sites_dir.join("cpras-rsids.sqlite3.tmp");
    let _ = fs::remove_file(&tmp_rsid_db);

    eprintln!("[release] Building sites/cpras-rsids.sqlite3...");
    let mut conn = Connection::open(&tmp_rsid_db).map_err(|e| e.to_string())?;
    conn.execute_batch(
        "PRAGMA synchronous=OFF;
         PRAGMA journal_mode=OFF;
         PRAGMA temp_store=MEMORY;
         PRAGMA cache_size=-262144;
         CREATE TABLE cpras_rsids (cpra TEXT NOT NULL, rsid TEXT NOT NULL);",
    )
    .map_err(|e| e.to_string())?;

    let mut total_rsids = 0u64;
    {
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        {
            let mut stmt = tx
                .prepare("INSERT INTO cpras_rsids (cpra, rsid) VALUES (?1, ?2)")
                .map_err(|e| e.to_string())?;
            for rsid_path in rsid_part_paths {
                let f = File::open(rsid_path).map_err(|e| e.to_string())?;
                for line_res in BufReader::with_capacity(512 * 1024, f).lines() {
                    let line = line_res.map_err(|e| e.to_string())?;
                    if let Some((cpra, rsid)) = line.split_once('\t') {
                        stmt.execute(params![cpra, rsid])
                            .map_err(|e| e.to_string())?;
                        total_rsids += 1;
                    }
                }
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
    }
    eprintln!("[release] Indexing {total_rsids} rsID rows in cpras-rsids.sqlite3...");
    conn.execute_batch("CREATE INDEX rsid_idx ON cpras_rsids (rsid);")
        .map_err(|e| e.to_string())?;
    drop(conn);
    fs::rename(&tmp_rsid_db, &rsid_db_path).map_err(|e| e.to_string())?;

    if let Some(first) = rsid_part_paths.first()
        && let Some(parent) = first.parent()
    {
        let _ = fs::remove_dir_all(parent);
    }
    Ok(total_rsids)
}

pub fn build_gene_db_and_catalog_files(
    profile: &IngestProfile,
    summaries: &[TraitSummary],
    genes: &GeneIndex,
    data_dir: &Path,
    release_dir: &Path,
) -> Result<(), String> {
    let ancestry_id = &profile.ancestry.id;

    // 1. best-phenos-by-gene.sqlite3
    eprintln!("[release] Building best-phenos-by-gene.sqlite3...");
    let mut per_gene: Vec<Vec<(usize, &crate::trait_ingest::GeneBestHit)>> =
        vec![Vec::new(); genes.genes.len()];
    for (t_idx, sum) in summaries.iter().enumerate() {
        for (gid, hit) in &sum.gene_best {
            if let Some(slot) = per_gene.get_mut(*gid as usize) {
                slot.push((t_idx, hit));
            }
        }
    }

    let gene_db_path = release_dir.join("best-phenos-by-gene.sqlite3");
    let tmp_gene_db = release_dir.join("best-phenos-by-gene.sqlite3.tmp");
    let _ = fs::remove_file(&tmp_gene_db);
    let mut conn = Connection::open(&tmp_gene_db).map_err(|e| e.to_string())?;
    conn.execute_batch(
        "PRAGMA synchronous=OFF;
         PRAGMA journal_mode=OFF;
         CREATE TABLE best_phenos_for_each_gene (gene TEXT PRIMARY KEY, json TEXT NOT NULL);",
    )
    .map_err(|e| e.to_string())?;

    let mut populated_genes = 0usize;
    {
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        {
            let mut stmt = tx
                .prepare("INSERT INTO best_phenos_for_each_gene (gene, json) VALUES (?1, ?2)")
                .map_err(|e| e.to_string())?;
            for (gid, mut hits) in per_gene.into_iter().enumerate() {
                if hits.is_empty() {
                    continue;
                }
                hits.sort_by(|a, b| {
                    a.1.pval
                        .partial_cmp(&b.1.pval)
                        .unwrap_or(Ordering::Equal)
                        .then_with(|| summaries[a.0].accession.cmp(&summaries[b.0].accession))
                });
                let arr: Vec<serde_json::Value> = hits
                    .into_iter()
                    .map(|(t_idx, h)| {
                        let s = &summaries[t_idx];
                        let cat = profile.classify_category(&s.label, s.category.as_deref());
                        serde_json::json!({
                            "phenocode": s.accession,
                            "ancestry": ancestry_id,
                            "phenostring": s.label,
                            "category": cat,
                            "pval": h.pval,
                            "beta": h.beta,
                            "sebeta": h.sebeta,
                            "af": h.af,
                        })
                    })
                    .collect();
                let json = serde_json::to_string(&arr).map_err(|e| e.to_string())?;
                stmt.execute(params![genes.genes[gid].symbol, json])
                    .map_err(|e| e.to_string())?;
                populated_genes += 1;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
    }
    drop(conn);
    fs::rename(&tmp_gene_db, &gene_db_path).map_err(|e| e.to_string())?;
    eprintln!("[release] Populated {populated_genes} genes in best-phenos-by-gene.sqlite3.");

    // 2. pheno-list.json, phenotypes.json, top_hits.json
    let mut pheno_list = Vec::with_capacity(summaries.len());
    let mut phenotypes = Vec::with_capacity(summaries.len());
    let mut top_hits: Vec<serde_json::Value> = Vec::new();

    for s in summaries {
        let cat = profile.classify_category(&s.label, s.category.as_deref());
        let mut pl = serde_json::Map::new();
        pl.insert("phenocode".into(), serde_json::json!(s.accession));
        pl.insert("ancestry".into(), serde_json::json!(ancestry_id));
        pl.insert("phenostring".into(), serde_json::json!(s.label));
        pl.insert("category".into(), serde_json::json!(cat));
        if let Some(n) = s.samples {
            pl.insert("num_samples".into(), serde_json::json!(n));
        }
        pheno_list.push(serde_json::Value::Object(pl));

        let mut pheno_obj = serde_json::Map::new();
        pheno_obj.insert("phenocode".into(), serde_json::json!(s.accession));
        pheno_obj.insert("ancestry".into(), serde_json::json!(ancestry_id));
        pheno_obj.insert("phenostring".into(), serde_json::json!(s.label));
        pheno_obj.insert("category".into(), serde_json::json!(cat));
        if let Some(n) = s.samples {
            pheno_obj.insert("num_samples".into(), serde_json::json!(n));
        }
        pheno_obj.insert("num_peaks".into(), serde_json::json!(s.num_peaks));
        pheno_obj.insert(
            "secondary_num_peaks".into(),
            serde_json::json!(s.secondary_num_peaks),
        );
        if let Some(l01) = s.lambda_01 {
            pheno_obj.insert("gc_lambda_hundred".into(), serde_json::json!(l01));
        }
        if let Some(ref b) = s.best {
            pheno_obj.insert("chrom".into(), serde_json::json!(b.chrom));
            pheno_obj.insert("pos".into(), serde_json::json!(b.pos));
            pheno_obj.insert("ref".into(), serde_json::json!(b.ref_allele));
            pheno_obj.insert("alt".into(), serde_json::json!(b.alt_allele));
            pheno_obj.insert("rsids".into(), serde_json::json!(b.rsids));
            pheno_obj.insert("nearest_genes".into(), serde_json::json!(b.nearest_genes));
            pheno_obj.insert("pval".into(), serde_json::json!(b.pval));
        }
        phenotypes.push(serde_json::Value::Object(pheno_obj));

        for g in &s.top_hits {
            let r = &g.representative;
            top_hits.push(serde_json::json!({
                "phenocode": s.accession,
                "ancestry": ancestry_id,
                "phenostring": s.label,
                "category": cat,
                "chrom": r.chrom,
                "pos": r.pos,
                "ref": r.ref_allele,
                "alt": r.alt_allele,
                "rsids": r.rsids,
                "nearest_genes": r.nearest_genes,
                "pval": r.pval,
                "beta": r.beta,
                "sebeta": r.se,
                "af": r.af,
                "maf": r.maf,
                "num_significant_in_peak": g.num_significant_in_peak,
            }));
        }
    }

    top_hits.sort_by(|a, b| {
        let pa = a.get("pval").and_then(|v| v.as_f64()).unwrap_or(1.0);
        let pb = b.get("pval").and_then(|v| v.as_f64()).unwrap_or(1.0);
        pa.partial_cmp(&pb).unwrap_or(Ordering::Equal)
    });

    let write_json = |path: &Path, val: &serde_json::Value| -> Result<(), String> {
        let tmp = path.with_extension("json.tmp");
        let text = serde_json::to_string_pretty(val).map_err(|e| e.to_string())?;
        fs::write(&tmp, format!("{text}\n")).map_err(|e| e.to_string())?;
        fs::rename(&tmp, path).map_err(|e| e.to_string())
    };

    write_json(
        &data_dir.join("pheno-list.json"),
        &serde_json::Value::Array(pheno_list),
    )?;
    write_json(
        &release_dir.join("phenotypes.json"),
        &serde_json::Value::Array(phenotypes),
    )?;
    write_json(
        &release_dir.join("top_hits.json"),
        &serde_json::Value::Array(top_hits),
    )?;

    // 3. ancestries.json (from declarative profile)
    let ancestries_json = serde_json::json!({
        "ancestries": [
            {
                "id": profile.ancestry.id,
                "label": profile.ancestry.label,
                "pooled": profile.ancestry.pooled,
                "color": profile.ancestry.color,
            }
        ]
    });
    write_json(&data_dir.join("ancestries.json"), &ancestries_json)?;

    // 4. dataset.json (strictly matching local-dataset.ts contract from declarative profile)
    let ds = &profile.dataset;
    let mut ds_obj = serde_json::Map::new();
    ds_obj.insert("schemaVersion".into(), serde_json::json!(1));
    ds_obj.insert("name".into(), serde_json::json!(ds.name));
    ds_obj.insert("shortName".into(), serde_json::json!(ds.short_name));
    ds_obj.insert("identityStatus".into(), serde_json::json!(ds.identity_status));
    ds_obj.insert("genomeBuild".into(), serde_json::json!(ds.genome_build));
    ds_obj.insert("ancestryGroup".into(), serde_json::json!(ds.ancestry_group));
    ds_obj.insert("modality".into(), serde_json::json!(ds.modality));
    if let Some(ref pop) = ds.default_ld_population {
        ds_obj.insert("defaultLdPopulation".into(), serde_json::json!(pop));
    }
    if let Some(ref groups) = ds.overlap_groups {
        ds_obj.insert("overlapGroups".into(), serde_json::json!(groups));
    }
    if let Some(disjoint) = ds.declared_disjoint_public {
        ds_obj.insert("declaredDisjointPublic".into(), serde_json::json!(disjoint));
    }
    ds_obj.insert("participants".into(), serde_json::json!(ds.participants));
    ds_obj.insert("description".into(), serde_json::json!(ds.description));
    ds_obj.insert("provenance".into(), serde_json::json!(ds.provenance));
    ds_obj.insert("methods".into(), serde_json::json!(ds.methods));
    write_json(&data_dir.join("dataset.json"), &serde_json::Value::Object(ds_obj))?;

    // Clear stale manifest before final sealing.
    let _ = fs::remove_file(data_dir.join("release-manifest.json"));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::IngestProfile;
    use crate::genes::GeneEntry;
    use crate::stats::{PeakCandidate, PeakGroupSummary};
    use crate::trait_ingest::GeneBestHit;
    use std::collections::HashMap;

    #[test]
    fn writes_gene_sqlite_catalogs_and_dataset_metadata_with_overlap_groups() {
        let tmp = std::env::temp_dir().join(format!("phemesh-release-files-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        let release_dir = tmp.join("release");
        fs::create_dir_all(&release_dir).unwrap();

        let profile_path = Path::new(env!("CARGO_MANIFEST_DIR")).join("profiles/helios-sg10k.json");
        let profile = IngestProfile::load(&profile_path).unwrap();
        let genes = GeneIndex::from_genes(vec![GeneEntry {
            id: 0,
            chrom: "20",
            start1: 12_950_000,
            end1: 13_050_000,
            symbol: "SPTLC3".to_string(),
            ensembl_id: "ENSG00000172296".to_string(),
        }]);
        let peak = PeakCandidate {
            chrom: "20".to_string(),
            pos: 12_978_750,
            ref_allele: "T".to_string(),
            alt_allele: "C".to_string(),
            rsids: "rs4814176".to_string(),
            nearest_genes: "SPTLC3".to_string(),
            pval: 1e-27,
            mlogp: Some(27.0),
            beta: -0.15,
            se: 0.014,
            af: Some(0.30),
            maf: Some(0.30),
        };
        let summaries = vec![TraitSummary {
            accession: "GCST90557882".to_string(),
            label: "Myristoyl dihydrosphingomyelin (d18:0/14:0) levels".to_string(),
            category: None,
            samples: Some(8234),
            total_variants: 100,
            autosomal_variants: 100,
            lambda_50: Some(1.01),
            lambda_01: Some(1.02),
            num_peaks: 1,
            secondary_num_peaks: 1,
            best: Some(peak.clone()),
            top_hits: vec![PeakGroupSummary {
                representative: peak,
                num_significant_in_peak: 1,
            }],
            chrom_start_vpos: HashMap::new(),
            gene_best: vec![(
                0,
                GeneBestHit {
                    pval: 1e-27,
                    mlogp: Some(27.0),
                    beta: -0.15,
                    sebeta: 0.014,
                    af: Some(0.30),
                },
            )],
        }];

        build_gene_db_and_catalog_files(&profile, &summaries, &genes, &tmp, &release_dir).unwrap();

        let ds_json: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(tmp.join("dataset.json")).unwrap()).unwrap();
        assert_eq!(ds_json["overlapGroups"], serde_json::json!(["helios-sg"]));
        assert!(ds_json.get("declaredDisjointPublic").is_none());

        let conn = Connection::open(release_dir.join("best-phenos-by-gene.sqlite3")).unwrap();
        let raw_gene_json: String = conn
            .query_row(
                "SELECT json FROM best_phenos_for_each_gene WHERE gene = 'SPTLC3'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&raw_gene_json).unwrap();
        assert_eq!(parsed[0]["phenocode"], "GCST90557882");
        assert_eq!(parsed[0]["category"], "Sphingolipids");

        let _ = fs::remove_dir_all(&tmp);
    }
}
