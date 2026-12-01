use std::cmp::Ordering;

pub const GENOME_WIDE_SIG: f64 = 5e-8;
pub const PEAK_PVAL_THRESHOLD: f64 = 1e-6;
pub const PEAK_SPRAWL_DIST: u32 = 200_000;

pub const CHROM_ORDER: [&str; 25] = [
    "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", "11", "12", "13", "14", "15", "16", "17",
    "18", "19", "20", "21", "22", "X", "Y", "MT",
];

pub fn normalize_chrom(raw: &str) -> Option<&'static str> {
    let trimmed = raw.trim();
    let stripped = trimmed
        .strip_prefix("chr")
        .or_else(|| trimmed.strip_prefix("CHR"))
        .or_else(|| trimmed.strip_prefix("Chr"))
        .unwrap_or(trimmed);
    match stripped {
        "1" => Some("1"),
        "2" => Some("2"),
        "3" => Some("3"),
        "4" => Some("4"),
        "5" => Some("5"),
        "6" => Some("6"),
        "7" => Some("7"),
        "8" => Some("8"),
        "9" => Some("9"),
        "10" => Some("10"),
        "11" => Some("11"),
        "12" => Some("12"),
        "13" => Some("13"),
        "14" => Some("14"),
        "15" => Some("15"),
        "16" => Some("16"),
        "17" => Some("17"),
        "18" => Some("18"),
        "19" => Some("19"),
        "20" => Some("20"),
        "21" => Some("21"),
        "22" => Some("22"),
        "X" | "x" | "23" => Some("X"),
        "Y" | "y" | "24" => Some("Y"),
        "MT" | "mt" | "M" | "m" | "25" => Some("MT"),
        _ => None,
    }
}

pub fn chrom_rank(chrom: &str) -> usize {
    CHROM_ORDER
        .iter()
        .position(|&c| c == chrom)
        .unwrap_or(CHROM_ORDER.len())
}

pub fn is_autosomal(chrom: &str) -> bool {
    chrom_rank(chrom) < 22
}

/// Exact port of `src/lib/plots/contracts/normal-quantile.mjs` (Acklam rational approximation).
pub fn inverse_normal(probability: f64) -> f64 {
    if !(probability > 0.0 && probability < 1.0) {
        return f64::NAN;
    }
    const A: [f64; 6] = [
        -39.69683028665376,
        220.9460984245205,
        -275.9285104469687,
        138.357751867269,
        -30.66479806614716,
        2.506628277459239,
    ];
    const B: [f64; 5] = [
        -54.47609879822406,
        161.5858368580409,
        -155.6989798598866,
        66.80131188771972,
        -13.28068155288572,
    ];
    const C: [f64; 6] = [
        -0.007784894002430293,
        -0.3223964580411365,
        -2.400758277161838,
        -2.549732539343734,
        4.374664141464968,
        2.938163982698783,
    ];
    const D: [f64; 4] = [
        0.007784695709041462,
        0.3224671290700398,
        2.445134137142996,
        3.754408661907416,
    ];
    if probability < 0.02425 {
        let q = (-2.0 * probability.ln()).sqrt();
        (((((C[0] * q + C[1]) * q + C[2]) * q + C[3]) * q + C[4]) * q + C[5])
            / ((((D[0] * q + D[1]) * q + D[2]) * q + D[3]) * q + 1.0)
    } else if probability <= 0.97575 {
        let q = probability - 0.5;
        let r = q * q;
        (((((A[0] * r + A[1]) * r + A[2]) * r + A[3]) * r + A[4]) * r + A[5]) * q
            / (((((B[0] * r + B[1]) * r + B[2]) * r + B[3]) * r + B[4]) * r + 1.0)
    } else {
        let q = (-2.0 * (-probability).ln_1p()).sqrt();
        -(((((C[0] * q + C[1]) * q + C[2]) * q + C[3]) * q + C[4]) * q + C[5])
            / ((((D[0] * q + D[1]) * q + D[2]) * q + D[3]) * q + 1.0)
    }
}

/// Genomic inflation factor λ at quantile `q` (standard median λ_GC uses `q = 0.5`).
pub fn lambda_at_quantile(observed_p: f64, expected_q: f64) -> Option<f64> {
    if observed_p == 0.0 {
        return None;
    }
    if observed_p == 1.0 {
        return Some(0.0);
    }
    if !(observed_p > 0.0 && observed_p < 1.0) {
        return None;
    }
    let z_obs = inverse_normal(1.0 - observed_p / 2.0);
    let chi2_obs = z_obs * z_obs;
    let chi2_exp = if (expected_q - 0.5).abs() < 1e-12 {
        0.4549364
    } else {
        let z_exp = inverse_normal(1.0 - expected_q / 2.0);
        z_exp * z_exp
    };
    let lam = chi2_obs / chi2_exp;
    if lam.is_finite() && lam >= 0.0 {
        Some((lam * 100_000.0).round() / 100_000.0)
    } else {
        None
    }
}

/// Compute ascending-order quantile in O(N) via `select_nth_unstable_by` without full sort.
pub fn quantile_pvalue(pvals: &mut [f64], q: f64) -> Option<f64> {
    if pvals.is_empty() {
        return None;
    }
    let cmp = |a: &f64, b: &f64| a.partial_cmp(b).unwrap_or(Ordering::Equal);
    let n = pvals.len();
    if (q - 0.5).abs() < 1e-12 && n.is_multiple_of(2) {
        let hi_idx = n / 2;
        let (_, hi_val, _) = pvals.select_nth_unstable_by(hi_idx, cmp);
        let hi = *hi_val;
        let lo = pvals[..hi_idx]
            .iter()
            .copied()
            .fold(f64::NEG_INFINITY, f64::max);
        Some((lo + hi) * 0.5)
    } else {
        let idx = ((n as f64) * q).floor().clamp(0.0, (n - 1) as f64) as usize;
        let (_, val, _) = pvals.select_nth_unstable_by(idx, cmp);
        Some(*val)
    }
}

/// Format a floating-point frequency cleanly (up to 6 decimal places, trimming trailing zeros).
pub fn format_freq(v: f64) -> String {
    let clamped = v.clamp(0.0, 1.0);
    let s = format!("{clamped:.6}");
    let trimmed = s.trim_end_matches('0').trim_end_matches('.');
    if trimmed.is_empty() || trimmed == "-0" {
        "0".to_string()
    } else {
        trimmed.to_string()
    }
}

/// Format beta / se cleanly (up to 6 significant/decimal places, no floating noise).
pub fn format_stat(v: f64) -> String {
    if v == 0.0 {
        return "0".to_string();
    }
    let abs = v.abs();
    if (1e-4..1e6).contains(&abs) {
        let s = format!("{v:.6}");
        let trimmed = s.trim_end_matches('0').trim_end_matches('.');
        if trimmed == "-0" {
            "0".to_string()
        } else {
            trimmed.to_string()
        }
    } else {
        format!("{v:.4e}")
    }
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct PeakCandidate {
    pub chrom: String,
    pub pos: u32,
    pub ref_allele: String,
    pub alt_allele: String,
    pub rsids: String,
    pub nearest_genes: String,
    pub pval: f64,
    #[serde(default)]
    pub mlogp: Option<f64>,
    pub beta: f64,
    pub se: f64,
    pub af: Option<f64>,
    pub maf: Option<f64>,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct PeakGroupSummary {
    pub representative: PeakCandidate,
    pub num_significant_in_peak: u32,
}

/// Parse `-log10(p)` from a GWAS-SSF `p_value` string without IEEE-754 underflow on extreme values (e.g. `1.2e-450`).
pub fn parse_mlogp_from_pval_str(raw: &str, pval: f64) -> Option<f64> {
    let trimmed = raw.trim();
    if let Some((mant_s, exp_s)) = trimmed.split_once(['e', 'E'])
        && let (Ok(mant), Ok(exp)) = (mant_s.parse::<f64>(), exp_s.parse::<f64>())
        && mant.is_finite()
        && mant > 0.0
        && exp.is_finite()
    {
        let mlp = -(exp + mant.log10());
        if mlp.is_finite() && mlp >= 0.0 {
            return Some(mlp);
        }
    }
    if pval > 0.0 && pval <= 1.0 {
        let mlp = -pval.log10();
        if mlp.is_finite() && mlp >= 0.0 {
            return Some(mlp);
        }
    }
    None
}

/// Compare two `(pval, mlogp)` pairs from strongest to weakest without losing ordering below `f64::MIN_POSITIVE`.
pub fn compare_significance(a_pval: f64, a_mlogp: Option<f64>, b_pval: f64, b_mlogp: Option<f64>) -> Ordering {
    let primary = a_pval.partial_cmp(&b_pval).unwrap_or(Ordering::Equal);
    if primary != Ordering::Equal {
        return primary;
    }
    match (a_mlogp, b_mlogp) {
        (Some(ma), Some(mb)) => mb.partial_cmp(&ma).unwrap_or(Ordering::Equal),
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (None, None) => Ordering::Equal,
    }
}

fn compare_peak_strength(a: &PeakCandidate, b: &PeakCandidate) -> Ordering {
    compare_significance(a.pval, a.mlogp, b.pval, b.mlogp)
        .then_with(|| chrom_rank(&a.chrom).cmp(&chrom_rank(&b.chrom)))
        .then_with(|| a.pos.cmp(&b.pos))
        .then_with(|| a.ref_allele.cmp(&b.ref_allele))
        .then_with(|| a.alt_allele.cmp(&b.alt_allele))
}

/// Exact connected-200kb peak clustering matching `detectPeaks` in `src/lib/pheweb/series-scan.ts`.
pub fn detect_peaks(mut eligible: Vec<PeakCandidate>) -> Vec<PeakGroupSummary> {
    eligible.sort_by(|a, b| {
        chrom_rank(&a.chrom)
            .cmp(&chrom_rank(&b.chrom))
            .then_with(|| a.pos.cmp(&b.pos))
            .then_with(|| a.pval.partial_cmp(&b.pval).unwrap_or(Ordering::Equal))
            .then_with(|| a.ref_allele.cmp(&b.ref_allele))
            .then_with(|| a.alt_allele.cmp(&b.alt_allele))
    });

    let mut groups: Vec<PeakGroupSummary> = Vec::new();
    let mut current: Vec<PeakCandidate> = Vec::new();

    let flush = |current: &mut Vec<PeakCandidate>, groups: &mut Vec<PeakGroupSummary>| {
        if current.is_empty() {
            return;
        }
        let mut best_idx = 0usize;
        let mut sig_count = 0u32;
        for (i, row) in current.iter().enumerate() {
            if compare_peak_strength(row, &current[best_idx]) == Ordering::Less {
                best_idx = i;
            }
            if row.pval <= GENOME_WIDE_SIG {
                sig_count += 1;
            }
        }
        groups.push(PeakGroupSummary {
            representative: current[best_idx].clone(),
            num_significant_in_peak: sig_count,
        });
        current.clear();
    };

    for row in eligible {
        if let Some(prev) = current.last()
            && prev.chrom == row.chrom
            && row.pos.saturating_sub(prev.pos) <= PEAK_SPRAWL_DIST
        {
            current.push(row);
            continue;
        }
        flush(&mut current, &mut groups);
        current.push(row);
    }
    flush(&mut current, &mut groups);

    groups.sort_by(|a, b| compare_peak_strength(&a.representative, &b.representative));
    groups
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_peak(chrom: &str, pos: u32, pval: f64) -> PeakCandidate {
        PeakCandidate {
            chrom: chrom.to_string(),
            pos,
            ref_allele: "A".to_string(),
            alt_allele: "G".to_string(),
            rsids: format!("rs{pos}"),
            nearest_genes: "GENE1".to_string(),
            pval,
            mlogp: if pval > 0.0 { Some(-pval.log10()) } else { None },
            beta: 0.1,
            se: 0.02,
            af: Some(0.25),
            maf: Some(0.25),
        }
    }

    #[test]
    fn normalizes_chromosomes_and_autosomes() {
        assert_eq!(normalize_chrom("chr1"), Some("1"));
        assert_eq!(normalize_chrom("CHR22"), Some("22"));
        assert_eq!(normalize_chrom("23"), Some("X"));
        assert_eq!(normalize_chrom("chr23"), Some("X"));
        assert_eq!(normalize_chrom("24"), Some("Y"));
        assert_eq!(normalize_chrom("chrM"), Some("MT"));
        assert_eq!(normalize_chrom("25"), Some("MT"));
        assert_eq!(normalize_chrom("chrUn_gl000220"), None);
        assert!(is_autosomal("22"));
        assert!(!is_autosomal("X"));
        assert!(!is_autosomal("MT"));
    }

    #[test]
    fn computes_inverse_normal_and_lambda_gc() {
        assert!((inverse_normal(0.5)).abs() < 1e-12);
        assert!((inverse_normal(0.975) - 1.9599639845).abs() < 1e-6);
        assert!((inverse_normal(0.025) + 1.9599639845).abs() < 1e-6);
        assert!(inverse_normal(0.0).is_nan());
        assert!(inverse_normal(1.0).is_nan());

        // Null median p = 0.5 -> lambda_GC = 1.00000
        let lam_null = lambda_at_quantile(0.5, 0.5).unwrap();
        assert!((lam_null - 1.0).abs() < 1e-4, "expected ~1.0, got {lam_null}");
        assert_eq!(lambda_at_quantile(1.0, 0.5), Some(0.0));
        assert_eq!(lambda_at_quantile(0.0, 0.5), None);
    }

    #[test]
    fn computes_quantiles_for_odd_and_even_slices() {
        let mut odd = vec![0.9, 0.1, 0.5, 0.3, 0.7];
        assert_eq!(quantile_pvalue(&mut odd, 0.5), Some(0.5));
        let mut even = vec![0.8, 0.2, 0.6, 0.4];
        assert!((quantile_pvalue(&mut even, 0.5).unwrap() - 0.5).abs() < 1e-12);
        let mut empty: Vec<f64> = Vec::new();
        assert_eq!(quantile_pvalue(&mut empty, 0.5), None);
    }

    #[test]
    fn clusters_connected_200kb_peaks_and_counts_genome_wide_hits() {
        let peaks = detect_peaks(vec![
            mk_peak("20", 12_900_000, 1e-7),
            mk_peak("20", 13_050_000, 1e-30), // within 200 kb of 12.9M -> same peak, lead variant
            mk_peak("20", 13_200_000, 1e-12), // within 200 kb of 13.05M -> connected sprawl
            mk_peak("20", 13_500_000, 2e-9),  // > 200 kb away -> distinct peak
            mk_peak("1", 500_000, 1e-50),     // strongest overall -> sorted first
        ]);
        assert_eq!(peaks.len(), 3);
        assert_eq!(peaks[0].representative.chrom, "1");
        assert_eq!(peaks[0].num_significant_in_peak, 1);
        assert_eq!(peaks[1].representative.pos, 13_050_000);
        assert_eq!(peaks[1].num_significant_in_peak, 2); // 1e-30 and 1e-12 (1e-7 > 5e-8)
        assert_eq!(peaks[2].representative.pos, 13_500_000);
        assert_eq!(peaks[2].num_significant_in_peak, 1);
    }
}
