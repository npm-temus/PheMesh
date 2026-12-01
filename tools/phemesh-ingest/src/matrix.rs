use std::cmp::Ordering;
use std::collections::BinaryHeap;
use std::fs::{self, File};
use std::io::{BufRead, BufWriter, Read, Write};
use std::path::{Path, PathBuf};

use noodles_bgzf as bgzf;
use noodles_core::Position;
use noodles_csi::binning_index::index::reference_sequence::bin::Chunk;
use noodles_tabix as tabix;
use rayon::prelude::*;

use crate::stats::{CHROM_ORDER, chrom_rank};
use crate::trait_ingest::{TraitSummary, make_pheweb_tabix_header};

pub const BGZF_EOF: [u8; 28] = [
    0x1f, 0x8b, 0x08, 0x04, 0x00, 0x00, 0x00, 0x00, 0x00, 0xff, 0x06, 0x00, 0x42, 0x43, 0x02,
    0x00, 0x1b, 0x00, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
];

pub struct MatrixBuildOutput {
    pub total_variants: u64,
    pub rsid_part_paths: Vec<PathBuf>,
}

struct StreamRow {
    pos: u32,
    ref_allele: String,
    alt_allele: String,
    rsids: String,
    nearest_genes: String,
    pval: String,
    beta: String,
    sebeta: String,
    af: String,
}

struct HeapItem {
    pos: u32,
    ref_allele: String,
    alt_allele: String,
    trait_idx: usize,
    row: StreamRow,
}

impl PartialEq for HeapItem {
    fn eq(&self, other: &Self) -> bool {
        self.pos == other.pos
            && self.ref_allele == other.ref_allele
            && self.alt_allele == other.alt_allele
            && self.trait_idx == other.trait_idx
    }
}
impl Eq for HeapItem {}

impl PartialOrd for HeapItem {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

// Reversed ordering for Rust's max-heap -> min-heap by (pos, ref, alt, trait_idx).
impl Ord for HeapItem {
    fn cmp(&self, other: &Self) -> Ordering {
        other
            .pos
            .cmp(&self.pos)
            .then_with(|| other.ref_allele.cmp(&self.ref_allele))
            .then_with(|| other.alt_allele.cmp(&self.alt_allele))
            .then_with(|| other.trait_idx.cmp(&self.trait_idx))
    }
}

struct ChromTraitCursor {
    chrom: &'static str,
    reader: bgzf::io::Reader<File>,
    line_buf: String,
}

impl ChromTraitCursor {
    fn open(path: &Path, chrom: &'static str, vpos: (u64, u16)) -> Result<Self, String> {
        let f = File::open(path).map_err(|e| format!("open {}: {e}", path.display()))?;
        let mut reader = bgzf::io::Reader::new(f);
        let vp = bgzf::VirtualPosition::try_from(vpos)
            .map_err(|e| format!("invalid vpos {vpos:?}: {e}"))?;
        reader
            .seek(vp)
            .map_err(|e| format!("seek {} {chrom}: {e}", path.display()))?;
        Ok(Self {
            chrom,
            reader,
            line_buf: String::with_capacity(256),
        })
    }

    fn next_row(&mut self) -> Result<Option<StreamRow>, String> {
        loop {
            self.line_buf.clear();
            let n = self
                .reader
                .read_line(&mut self.line_buf)
                .map_err(|e| format!("read bgzf line: {e}"))?;
            if n == 0 {
                return Ok(None);
            }
            let trimmed = self.line_buf.trim_end_matches(&['\r', '\n'][..]);
            if trimmed.is_empty() || trimmed.starts_with('#') {
                continue;
            }
            let mut it = trimmed.split('\t');
            let Some(c) = it.next() else { continue };
            if c != self.chrom {
                return Ok(None);
            }
            let Some(pos_s) = it.next() else { continue };
            let Ok(pos) = pos_s.parse::<u32>() else { continue };
            let Some(ref_a) = it.next() else { continue };
            let Some(alt_a) = it.next() else { continue };
            let Some(rsids) = it.next() else { continue };
            let Some(nearest_genes) = it.next() else { continue };
            let Some(pval) = it.next() else { continue };
            let Some(beta) = it.next() else { continue };
            let Some(sebeta) = it.next() else { continue };
            let Some(af) = it.next() else { continue };
            return Ok(Some(StreamRow {
                pos,
                ref_allele: ref_a.to_string(),
                alt_allele: alt_a.to_string(),
                rsids: rsids.to_string(),
                nearest_genes: nearest_genes.to_string(),
                pval: pval.to_string(),
                beta: beta.to_string(),
                sebeta: sebeta.to_string(),
                af: af.to_string(),
            }));
        }
    }
}

pub struct ChromMatrixPart {
    pub chrom: &'static str,
    pub part_path: PathBuf,
    pub rsid_path: PathBuf,
    pub variant_count: u64,
    pub chunks: Vec<(u32, u64, u16, u64, u16)>,
}

fn build_chrom_matrix_part(
    chrom: &'static str,
    summaries: &[TraitSummary],
    pheno_gz_dir: &Path,
    parts_dir: &Path,
    rsid_dir: &Path,
) -> Result<Option<ChromMatrixPart>, String> {
    let n_traits = summaries.len();
    let mut cursors: Vec<Option<ChromTraitCursor>> = Vec::with_capacity(n_traits);
    let mut heap: BinaryHeap<HeapItem> = BinaryHeap::with_capacity(n_traits);

    for (idx, sum) in summaries.iter().enumerate() {
        let Some(&vpos) = sum.chrom_start_vpos.get(chrom) else {
            cursors.push(None);
            continue;
        };
        let gz_path = pheno_gz_dir.join(format!("{}.gz", sum.accession));
        let mut cursor = ChromTraitCursor::open(&gz_path, chrom, vpos)?;
        if let Some(row) = cursor.next_row()? {
            heap.push(HeapItem {
                pos: row.pos,
                ref_allele: row.ref_allele.clone(),
                alt_allele: row.alt_allele.clone(),
                trait_idx: idx,
                row,
            });
            cursors.push(Some(cursor));
        } else {
            cursors.push(None);
        }
    }

    if heap.is_empty() {
        return Ok(None);
    }

    let part_path = parts_dir.join(format!("chr_{chrom}.bgz"));
    let rsid_path = rsid_dir.join(format!("chr_{chrom}.rsids.tsv"));
    let out_file = File::create(&part_path).map_err(|e| e.to_string())?;
    let mut bgzf_writer = bgzf::io::Writer::new(BufWriter::with_capacity(512 * 1024, out_file));
    let mut rsid_writer = BufWriter::with_capacity(
        256 * 1024,
        File::create(&rsid_path).map_err(|e| e.to_string())?,
    );

    let mut chunks: Vec<(u32, u64, u16, u64, u16)> = Vec::with_capacity(500_000);
    let mut variant_count = 0u64;

    let mut cells: Vec<Option<(String, String, String, String)>> = vec![None; n_traits];
    let mut touched: Vec<usize> = Vec::with_capacity(n_traits);
    let mut line_buf = String::with_capacity(n_traits * 32 + 128);

    while let Some(first) = heap.pop() {
        let cur_pos = first.pos;
        let cur_ref = first.ref_allele;
        let cur_alt = first.alt_allele;
        let mut rsids = first.row.rsids;
        let mut nearest_genes = first.row.nearest_genes;

        touched.clear();
        let absorb = |trait_idx: usize,
                      row: StreamRow,
                      cells: &mut [Option<(String, String, String, String)>],
                      touched: &mut Vec<usize>,
                      rsids: &mut String,
                      nearest_genes: &mut String| {
            if rsids.is_empty() && !row.rsids.is_empty() {
                *rsids = row.rsids;
            }
            if nearest_genes.is_empty() && !row.nearest_genes.is_empty() {
                *nearest_genes = row.nearest_genes;
            }
            cells[trait_idx] = Some((row.pval, row.beta, row.sebeta, row.af));
            touched.push(trait_idx);
        };

        absorb(
            first.trait_idx,
            StreamRow {
                pos: cur_pos,
                ref_allele: String::new(),
                alt_allele: String::new(),
                rsids: String::new(),
                nearest_genes: String::new(),
                pval: first.row.pval,
                beta: first.row.beta,
                sebeta: first.row.sebeta,
                af: first.row.af,
            },
            &mut cells,
            &mut touched,
            &mut rsids,
            &mut nearest_genes,
        );
        if let Some(ref mut cur) = cursors[first.trait_idx]
            && let Some(next_row) = cur.next_row()?
        {
            heap.push(HeapItem {
                pos: next_row.pos,
                ref_allele: next_row.ref_allele.clone(),
                alt_allele: next_row.alt_allele.clone(),
                trait_idx: first.trait_idx,
                row: next_row,
            });
        }

        while let Some(top) = heap.peek() {
            if top.pos != cur_pos || top.ref_allele != cur_ref || top.alt_allele != cur_alt {
                break;
            }
            let item = heap.pop().unwrap();
            absorb(
                item.trait_idx,
                item.row,
                &mut cells,
                &mut touched,
                &mut rsids,
                &mut nearest_genes,
            );
            if let Some(ref mut cur) = cursors[item.trait_idx]
                && let Some(next_row) = cur.next_row()?
            {
                heap.push(HeapItem {
                    pos: next_row.pos,
                    ref_allele: next_row.ref_allele.clone(),
                    alt_allele: next_row.alt_allele.clone(),
                    trait_idx: item.trait_idx,
                    row: next_row,
                });
            }
        }

        if !rsids.is_empty() {
            for rsid in rsids.split(',') {
                let r = rsid.trim();
                if !r.is_empty() {
                    writeln!(rsid_writer, "{chrom}-{cur_pos}-{cur_ref}-{cur_alt}\t{r}")
                        .map_err(|e| e.to_string())?;
                }
            }
        }

        line_buf.clear();
        use std::fmt::Write as _;
        let _ = write!(
            &mut line_buf,
            "{chrom}\t{cur_pos}\t{cur_ref}\t{cur_alt}\t{rsids}\t{nearest_genes}"
        );
        for slot in cells.iter() {
            if let Some((pval, beta, se, af)) = slot {
                line_buf.push('\t');
                line_buf.push_str(pval);
                line_buf.push('\t');
                line_buf.push_str(beta);
                line_buf.push('\t');
                line_buf.push_str(se);
                line_buf.push('\t');
                line_buf.push_str(af);
            } else {
                line_buf.push_str("\t\t\t\t");
            }
        }
        line_buf.push('\n');

        let sv = bgzf_writer.virtual_position();
        bgzf_writer
            .write_all(line_buf.as_bytes())
            .map_err(|e| e.to_string())?;
        let ev = bgzf_writer.virtual_position();
        chunks.push((
            cur_pos,
            sv.compressed(),
            sv.uncompressed(),
            ev.compressed(),
            ev.uncompressed(),
        ));
        variant_count += 1;

        for &idx in &touched {
            cells[idx] = None;
        }
    }

    let mut inner = bgzf_writer.finish().map_err(|e| e.to_string())?;
    inner.flush().map_err(|e| e.to_string())?;
    rsid_writer.flush().map_err(|e| e.to_string())?;

    eprintln!(
        "[matrix] chr{chrom}: merged {variant_count} unique variants across {n_traits} traits"
    );
    Ok(Some(ChromMatrixPart {
        chrom,
        part_path,
        rsid_path,
        variant_count,
        chunks,
    }))
}

pub fn copy_bgzf_body_without_eof(src: &Path, dst: &mut BufWriter<File>) -> Result<u64, String> {
    let meta = fs::metadata(src).map_err(|e| format!("stat {}: {e}", src.display()))?;
    let total_len = meta.len();
    if total_len < 28 {
        return Err(format!("BGZF part {} shorter than 28 bytes", src.display()));
    }
    let body_len = total_len - 28;
    let mut f = File::open(src).map_err(|e| e.to_string())?;
    let mut remaining = body_len;
    let mut buf = vec![0u8; 4 * 1024 * 1024];
    while remaining > 0 {
        let to_read = (remaining as usize).min(buf.len());
        f.read_exact(&mut buf[..to_read])
            .map_err(|e| e.to_string())?;
        dst.write_all(&buf[..to_read]).map_err(|e| e.to_string())?;
        remaining -= to_read as u64;
    }
    let mut tail = [0u8; 28];
    f.read_exact(&mut tail).map_err(|e| e.to_string())?;
    if tail != BGZF_EOF {
        return Err(format!(
            "BGZF part {} did not end with canonical BGZF EOF marker",
            src.display()
        ));
    }
    Ok(body_len)
}

pub fn concatenate_bgzf_parts_with_tabix(
    header_line: &str,
    parts: &[ChromMatrixPart],
    out_gz: &Path,
    out_tbi: &Path,
) -> Result<u64, String> {
    let mut header_bgz_vec = Vec::new();
    {
        let mut w = bgzf::io::Writer::new(&mut header_bgz_vec);
        w.write_all(header_line.as_bytes())
            .map_err(|e| e.to_string())?;
        w.finish().map_err(|e| e.to_string())?;
    }
    if header_bgz_vec.len() < 28 || header_bgz_vec[header_bgz_vec.len() - 28..] != BGZF_EOF {
        return Err("Header BGZF did not terminate with canonical EOF".to_string());
    }
    let header_body_len = (header_bgz_vec.len() - 28) as u64;

    let tmp_matrix = out_gz.with_extension("gz.tmp");
    let tmp_tbi = out_tbi.with_extension("tbi.tmp");

    let mut matrix_out = BufWriter::with_capacity(
        4 * 1024 * 1024,
        File::create(&tmp_matrix).map_err(|e| e.to_string())?,
    );
    matrix_out
        .write_all(&header_bgz_vec[..header_body_len as usize])
        .map_err(|e| e.to_string())?;

    let mut indexer = tabix::index::Indexer::default();
    indexer.set_header(make_pheweb_tabix_header());

    let mut base_offset = header_body_len;
    let mut total_variants = 0u64;

    for part in parts {
        let body_len = copy_bgzf_body_without_eof(&part.part_path, &mut matrix_out)?;
        for &(pos, sc, su, ec, eu) in &part.chunks {
            let start = bgzf::VirtualPosition::try_from((sc + base_offset, su))
                .map_err(|e| format!("shift start vpos: {e}"))?;
            let end = bgzf::VirtualPosition::try_from((ec + base_offset, eu))
                .map_err(|e| format!("shift end vpos: {e}"))?;
            let pos_core = Position::try_from(pos as usize).map_err(|e| e.to_string())?;
            indexer
                .add_record(part.chrom, pos_core, pos_core, Chunk::new(start, end))
                .map_err(|e| format!("matrix tabix add_record: {e}"))?;
        }
        base_offset += body_len;
        total_variants += part.variant_count;
    }
    matrix_out.write_all(&BGZF_EOF).map_err(|e| e.to_string())?;
    matrix_out.flush().map_err(|e| e.to_string())?;
    drop(matrix_out);

    let index = indexer.build();
    tabix::fs::write(&tmp_tbi, &index).map_err(|e| format!("write matrix tbi: {e}"))?;
    fs::rename(&tmp_matrix, out_gz).map_err(|e| e.to_string())?;
    fs::rename(&tmp_tbi, out_tbi).map_err(|e| e.to_string())?;

    Ok(total_variants)
}

pub fn build_matrix_parallel(
    summaries: &[TraitSummary],
    release_dir: &Path,
    work_dir: &Path,
) -> Result<MatrixBuildOutput, String> {
    let pheno_gz_dir = release_dir.join("pheno_gz");
    let parts_dir = work_dir.join("matrix_parts");
    let rsid_dir = work_dir.join("rsid_parts");
    for d in [&parts_dir, &rsid_dir] {
        fs::create_dir_all(d).map_err(|e| e.to_string())?;
    }

    eprintln!(
        "[matrix] Running chromosome-parallel {}-way k-way merge...",
        summaries.len()
    );
    let active_chroms: Vec<&'static str> = CHROM_ORDER
        .iter()
        .copied()
        .filter(|c| summaries.iter().any(|s| s.chrom_start_vpos.contains_key(*c)))
        .collect();

    let parts_res: Result<Vec<Option<ChromMatrixPart>>, String> = active_chroms
        .par_iter()
        .map(|&chrom| build_chrom_matrix_part(chrom, summaries, &pheno_gz_dir, &parts_dir, &rsid_dir))
        .collect();
    let mut parts: Vec<ChromMatrixPart> = parts_res?.into_iter().flatten().collect();
    parts.sort_by_key(|p| chrom_rank(p.chrom));

    let mut header_line = String::from("#chrom\tpos\tref\talt\trsids\tnearest_genes");
    for sum in summaries {
        use std::fmt::Write as _;
        let acc = &sum.accession;
        let _ = write!(
            &mut header_line,
            "\tpval@{acc}\tbeta@{acc}\tsebeta@{acc}\taf@{acc}"
        );
    }
    header_line.push('\n');

    eprintln!(
        "[matrix] Concatenating {} chromosome BGZF streams & writing matrix.tsv.gz.tbi...",
        parts.len()
    );
    let total_variants = concatenate_bgzf_parts_with_tabix(
        &header_line,
        &parts,
        &release_dir.join("matrix.tsv.gz"),
        &release_dir.join("matrix.tsv.gz.tbi"),
    )?;

    let rsid_part_paths = parts.into_iter().map(|p| p.rsid_path).collect();
    let _ = fs::remove_dir_all(&parts_dir);

    Ok(MatrixBuildOutput {
        total_variants,
        rsid_part_paths,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use noodles_csi::BinningIndex;

    #[test]
    fn concatenates_bgzf_parts_and_shifts_tabix_virtual_positions_accurately() {
        let tmp = std::env::temp_dir().join(format!("phemesh-bgzf-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();

        let write_part = |chrom: &'static str, rows: &[(u32, &str)]| -> ChromMatrixPart {
            let p = tmp.join(format!("chr_{chrom}.bgz"));
            let mut w = bgzf::io::Writer::new(File::create(&p).unwrap());
            let mut chunks = Vec::new();
            for &(pos, rest) in rows {
                let sv = w.virtual_position();
                writeln!(w, "{chrom}\t{pos}\t{rest}").unwrap();
                let ev = w.virtual_position();
                chunks.push((pos, sv.compressed(), sv.uncompressed(), ev.compressed(), ev.uncompressed()));
            }
            w.finish().unwrap();
            ChromMatrixPart {
                chrom,
                part_path: p,
                rsid_path: tmp.join(format!("chr_{chrom}.rsids")),
                variant_count: rows.len() as u64,
                chunks,
            }
        };

        let p1 = write_part("1", &[(1000, "A\tG\trs1\tGENE1\t0.01\t0.1\t0.02\t0.2")]);
        let p20 = write_part("20", &[(12978750, "T\tC\trs4814176\tSPTLC3\t1e-27\t-0.15\t0.014\t0.3")]);
        let out_gz = tmp.join("matrix.tsv.gz");
        let out_tbi = tmp.join("matrix.tsv.gz.tbi");
        let header = "#chrom\tpos\tref\talt\trsids\tnearest_genes\tpval@T1\tbeta@T1\tsebeta@T1\taf@T1\n";

        let count = concatenate_bgzf_parts_with_tabix(header, &[p1, p20], &out_gz, &out_tbi).unwrap();
        assert_eq!(count, 2);

        // Verify Tabix index seek to chr20 lands on the exact record after shifting compressed offsets.
        let idx = tabix::fs::read(&out_tbi).unwrap();
        let names = idx.header().unwrap().reference_sequence_names();
        let chr20_id = names.get_index_of(b"20".as_slice()).unwrap();
        let region = noodles_core::region::Interval::from(
            Position::try_from(12978750).unwrap()..=Position::try_from(12978750).unwrap(),
        );
        let chunks = idx.query(chr20_id, region).unwrap();
        assert!(!chunks.is_empty());

        let mut reader = bgzf::io::Reader::new(File::open(&out_gz).unwrap());
        reader.seek(chunks[0].start()).unwrap();
        let mut line = String::new();
        reader.read_line(&mut line).unwrap();
        assert!(line.starts_with("20\t12978750\tT\tC\trs4814176\tSPTLC3"));

        let _ = fs::remove_dir_all(&tmp);
    }
}
