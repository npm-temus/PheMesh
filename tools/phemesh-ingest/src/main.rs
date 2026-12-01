mod catalog;
mod config;
mod genes;
mod matrix;
mod release_files;
mod stats;
mod trait_ingest;

use std::collections::VecDeque;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::Instant;

use catalog::{SidecarMeta, StudyCatalogEntry, load_or_fetch_catalog};
use config::parse_cli_args;
use genes::prepare_gene_resources;
use matrix::build_matrix_parallel;
use release_files::{build_gene_db_and_catalog_files, build_rsids_sqlite};
use trait_ingest::{
    ProcessTraitConfig, TraitSummary, download_trait_raw, is_trait_done, process_trait,
};

struct BoundedQueue<T> {
    state: Mutex<(VecDeque<T>, bool)>,
    not_empty: Condvar,
    not_full: Condvar,
    capacity: usize,
}

impl<T> BoundedQueue<T> {
    fn new(capacity: usize) -> Self {
        Self {
            state: Mutex::new((VecDeque::with_capacity(capacity), false)),
            not_empty: Condvar::new(),
            not_full: Condvar::new(),
            capacity,
        }
    }

    fn push(&self, item: T) {
        let mut guard = self.state.lock().unwrap();
        while guard.0.len() >= self.capacity && !guard.1 {
            guard = self.not_full.wait(guard).unwrap();
        }
        if !guard.1 {
            guard.0.push_back(item);
            self.not_empty.notify_one();
        }
    }

    fn pop(&self) -> Option<T> {
        let mut guard = self.state.lock().unwrap();
        loop {
            if let Some(item) = guard.0.pop_front() {
                self.not_full.notify_one();
                return Some(item);
            }
            if guard.1 {
                return None;
            }
            guard = self.not_empty.wait(guard).unwrap();
        }
    }

    fn close(&self) {
        let mut guard = self.state.lock().unwrap();
        guard.1 = true;
        self.not_empty.notify_all();
        self.not_full.notify_all();
    }
}

fn run() -> Result<(), String> {
    let started = Instant::now();
    let args = parse_cli_args()?;

    if args.dry_run {
        println!(
            "{}",
            serde_json::to_string_pretty(&serde_json::json!({
                "mode": "dry-run",
                "profileId": args.profile.id,
                "pubmedId": args.profile.pubmed_id,
                "datasetName": args.profile.dataset.name,
                "ancestry": args.profile.ancestry,
                "outDir": args.out_dir,
                "workDir": args.work_dir,
                "downloadJobs": args.download_jobs,
                "processJobs": args.process_jobs,
                "limit": args.limit,
                "cleanupRaw": args.cleanup_raw,
                "cleanWork": args.clean_work,
                "skipMatrix": args.skip_matrix,
            }))
            .map_err(|e| e.to_string())?
        );
        return Ok(());
    }

    let release_dir = args.out_dir.join("release");
    fs::create_dir_all(&release_dir).map_err(|e| e.to_string())?;
    fs::create_dir_all(&args.work_dir).map_err(|e| e.to_string())?;

    // Stage 1: Fetch live EBI GWAS Catalog manifest + GENCODE v37 & HGNC gene resources.
    let catalog_path = args
        .work_dir
        .join(format!("catalog-pmid-{}.json", args.profile.pubmed_id));
    let mut studies = load_or_fetch_catalog(&args.profile.pubmed_id, &catalog_path)?;
    if let Some(limit) = args.limit {
        studies.truncate(limit);
    }
    let total_studies = studies.len();
    eprintln!(
        "[pipeline] Profile '{}' (PMID {}): {} studies -> {} (dl_jobs={}, proc_jobs={})",
        args.profile.id,
        args.profile.pubmed_id,
        total_studies,
        args.out_dir.display(),
        args.download_jobs,
        args.process_jobs
    );

    let genes = Arc::new(prepare_gene_resources(
        &args.work_dir.join("ref"),
        &release_dir.join("resources"),
    )?);

    // Stage 2 + 3: Pipelined resumable download -> streaming per-chrom Rust BGZF/Tabix/QQ/Peak ingest.
    let pending: Vec<StudyCatalogEntry> = studies
        .iter()
        .filter(|e| !is_trait_done(&e.accession, &release_dir, &args.work_dir))
        .cloned()
        .collect();
    let already_done = total_studies - pending.len();
    if already_done > 0 {
        eprintln!("[pipeline] Resuming: {already_done}/{total_studies} traits already processed.");
    }

    if !pending.is_empty() {
        let dl_queue = Arc::new(Mutex::new(VecDeque::from(pending)));
        let proc_queue: Arc<BoundedQueue<(StudyCatalogEntry, PathBuf, SidecarMeta)>> =
            Arc::new(BoundedQueue::new(args.process_jobs * 2));
        let errors: Arc<Mutex<Vec<String>>> = Arc::new(Mutex::new(Vec::new()));
        let downloaded_count = Arc::new(AtomicUsize::new(already_done));
        let processed_count = Arc::new(AtomicUsize::new(already_done));

        let work_raw_dir = args.work_dir.join("raw");
        let work_meta_dir = args.work_dir.join("meta");
        let expected_build = Arc::new(args.profile.dataset.genome_build.clone());
        let default_sample_size = args.profile.dataset.default_sample_size;

        let mut dl_handles = Vec::with_capacity(args.download_jobs);
        for _ in 0..args.download_jobs {
            let dl_q = Arc::clone(&dl_queue);
            let proc_q = Arc::clone(&proc_queue);
            let errs = Arc::clone(&errors);
            let dl_cnt = Arc::clone(&downloaded_count);
            let raw_dir = work_raw_dir.clone();
            let meta_dir = work_meta_dir.clone();
            let build = Arc::clone(&expected_build);
            dl_handles.push(thread::spawn(move || {
                loop {
                    let entry = {
                        let mut g = dl_q.lock().unwrap();
                        g.pop_front()
                    };
                    let Some(entry) = entry else { break };
                    let t0 = Instant::now();
                    match download_trait_raw(&entry, &build, &raw_dir, &meta_dir) {
                        Ok((raw_path, meta)) => {
                            let done_n = dl_cnt.fetch_add(1, Ordering::Relaxed) + 1;
                            eprintln!(
                                "[dl {done_n}/{total_studies}] {} ready in {:.1}s",
                                entry.accession,
                                t0.elapsed().as_secs_f64()
                            );
                            proc_q.push((entry, raw_path, meta));
                        }
                        Err(err) => {
                            eprintln!("[dl ERROR] {}: {err}", entry.accession);
                            errs.lock()
                                .unwrap()
                                .push(format!("dl {}: {err}", entry.accession));
                        }
                    }
                }
            }));
        }

        let mut proc_handles = Vec::with_capacity(args.process_jobs);
        for _ in 0..args.process_jobs {
            let proc_q = Arc::clone(&proc_queue);
            let errs = Arc::clone(&errors);
            let proc_cnt = Arc::clone(&processed_count);
            let genes_ref = Arc::clone(&genes);
            let rel_dir = release_dir.clone();
            let wrk_dir = args.work_dir.clone();
            let cleanup_raw = args.cleanup_raw;
            proc_handles.push(thread::spawn(move || {
                while let Some((entry, raw_path, meta)) = proc_q.pop() {
                    let t0 = Instant::now();
                    let cfg = ProcessTraitConfig {
                        default_sample_size,
                        genes: &genes_ref,
                        release_dir: &rel_dir,
                        work_dir: &wrk_dir,
                        cleanup_raw,
                    };
                    match process_trait(&entry, &raw_path, &meta, &cfg) {
                        Ok(sum) => {
                            let done_n = proc_cnt.fetch_add(1, Ordering::Relaxed) + 1;
                            eprintln!(
                                "[proc {done_n}/{total_studies}] {} ({}) -> {} variants, {} peaks (λ={:.3}) in {:.1}s",
                                sum.accession,
                                sum.label,
                                sum.total_variants,
                                sum.num_peaks,
                                sum.lambda_50.unwrap_or(0.0),
                                t0.elapsed().as_secs_f64()
                            );
                        }
                        Err(err) => {
                            eprintln!("[proc ERROR] {}: {err}", entry.accession);
                            errs.lock()
                                .unwrap()
                                .push(format!("proc {}: {err}", entry.accession));
                        }
                    }
                }
            }));
        }

        for h in dl_handles {
            let _ = h.join();
        }
        proc_queue.close();
        for h in proc_handles {
            let _ = h.join();
        }

        let errs = errors.lock().unwrap();
        if !errs.is_empty() {
            return Err(format!(
                "{} trait(s) failed during download/process:\n  {}",
                errs.len(),
                errs.join("\n  ")
            ));
        }
    }

    let mut summaries: Vec<TraitSummary> = Vec::with_capacity(studies.len());
    for entry in &studies {
        let sum_path = args
            .work_dir
            .join("summaries")
            .join(format!("{}.json", entry.accession));
        let text = fs::read_to_string(&sum_path)
            .map_err(|e| format!("Read summary {}: {e}", sum_path.display()))?;
        let sum: TraitSummary = serde_json::from_str(&text)
            .map_err(|e| format!("Parse summary {}: {e}", sum_path.display()))?;
        summaries.push(sum);
    }

    // Stage 4: Build matrix.tsv.gz + .tbi, SQLite indexes, and catalog/metadata JSONs.
    if !args.skip_matrix {
        let mat = build_matrix_parallel(&summaries, &release_dir, &args.work_dir)?;
        let n_rsids = build_rsids_sqlite(&mat.rsid_part_paths, &release_dir)?;
        eprintln!(
            "[release] Built matrix.tsv.gz ({} variants) + cpras-rsids.sqlite3 ({n_rsids} rsID mappings).",
            mat.total_variants
        );
    }
    build_gene_db_and_catalog_files(
        &args.profile,
        &summaries,
        &genes,
        &args.out_dir,
        &release_dir,
    )?;

    if args.clean_work {
        let _ = fs::remove_dir_all(&args.work_dir);
    }

    eprintln!(
        "[done] Built canonical PheMesh local release '{}' ({} traits) at {} in {:.1}s.",
        args.profile.id,
        summaries.len(),
        args.out_dir.display(),
        started.elapsed().as_secs_f64()
    );
    Ok(())
}

fn main() {
    if let Err(err) = run() {
        eprintln!("FATAL: {err}");
        std::process::exit(1);
    }
}
