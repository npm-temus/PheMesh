#!/usr/bin/env Rscript
# Official CRAN `coloc::coloc.abf()` parity verifier for PheMesh.
# Usage: Rscript scripts/verify-r-coloc-parity.R <r-parity-inputs-private.json> <r-parity-outputs.json>

suppressPackageStartupMessages({
  library(jsonlite)
  library(coloc)
})

args <- commandArgs(trailingOnly = TRUE)
if (length(args) < 2) {
  stop("Usage: Rscript scripts/verify-r-coloc-parity.R <inputs.json> <outputs.json>")
}
in_path <- args[[1]]
out_path <- args[[2]]

payload <- fromJSON(in_path, simplifyVector = FALSE)

build_dataset <- function(meta, snps, idx, use_resolved_sdy = TRUE) {
  beta <- vapply(snps, function(x) as.numeric(x[[paste0("beta", idx)]]), numeric(1))
  varbeta <- vapply(snps, function(x) as.numeric(x[[paste0("varbeta", idx)]]), numeric(1))
  snp_ids <- vapply(snps, function(x) as.character(x$snp), character(1))
  maf_raw <- lapply(snps, function(x) x[[paste0("maf", idx)]])
  maf_num <- vapply(maf_raw, function(v) {
    if (!is.null(v) && is.numeric(v) && is.finite(v) && v > 0 && v <= 0.5) as.numeric(v) else NA_real_
  }, numeric(1))

  d <- list(
    beta = beta,
    varbeta = varbeta,
    snp = snp_ids,
    type = as.character(meta$colocType)
  )
  if (!is.null(meta$n)) d$N <- as.numeric(meta$n)
  if (d$type == "cc" && !is.null(meta$s)) d$s <- as.numeric(meta$s)
  if (all(is.finite(maf_num))) {
    d$MAF <- maf_num
  }
  if (d$type == "quant") {
    if (use_resolved_sdy && !is.null(meta$resolvedSdY)) {
      d$sdY <- as.numeric(meta$resolvedSdY)
    } else if (!is.null(meta$explicitSdY)) {
      d$sdY <- as.numeric(meta$explicitSdY)
    }
  }
  list(dataset = d, maf_num = maf_num)
}

extract_cs <- function(results_df, level = 0.95) {
  ord <- order(results_df$SNP.PP.H4, decreasing = TRUE)
  pips <- results_df$SNP.PP.H4[ord]
  snps <- as.character(results_df$snp[ord])
  cs <- character(0)
  cum <- 0
  for (i in seq_along(pips)) {
    cum <- cum + pips[[i]]
    cs <- c(cs, snps[[i]])
    if (cum >= level) break
  }
  cs
}

extract_posteriors <- function(sm) {
  list(
    ppH0 = unname(as.numeric(sm[["PP.H0.abf"]])),
    ppH1 = unname(as.numeric(sm[["PP.H1.abf"]])),
    ppH2 = unname(as.numeric(sm[["PP.H2.abf"]])),
    ppH3 = unname(as.numeric(sm[["PP.H3.abf"]])),
    ppH4 = unname(as.numeric(sm[["PP.H4.abf"]]))
  )
}

run_sweep <- function(d1, d2, p1, p2, sweep_grid) {
  lapply(sweep_grid, function(p12_val) {
    rs <- suppressWarnings(suppressMessages(
      coloc::coloc.abf(dataset1 = d1, dataset2 = d2, p1 = p1, p2 = p2, p12 = p12_val)
    ))
    c(list(p12 = p12_val), extract_posteriors(rs$summary))
  })
}

results_out <- vector("list", length(payload$cases))
for (i in seq_along(payload$cases)) {
  c <- payload$cases[[i]]
  b1_exact <- build_dataset(c$cohort1, c$snps, 1, use_resolved_sdy = TRUE)
  b2_exact <- build_dataset(c$cohort2, c$snps, 2, use_resolved_sdy = TRUE)
  d1_exact <- b1_exact$dataset
  d2_exact <- b2_exact$dataset
  p1 <- as.numeric(c$priors$p1)
  p2 <- as.numeric(c$priors$p2)
  p12 <- as.numeric(c$priors$p12)

  sweep_grid <- if (length(c$priorSensitivity) > 0) {
    vapply(c$priorSensitivity, function(x) as.numeric(x$p12), numeric(1))
  } else {
    c(1e-6, 5e-6, 1e-5, 5e-5)
  }

  res_exact <- suppressWarnings(suppressMessages(
    coloc::coloc.abf(dataset1 = d1_exact, dataset2 = d2_exact, p1 = p1, p2 = p2, p12 = p12)
  ))
  df <- res_exact$results

  # Align SNP.PP.H4 back to input SNP order; fail loudly if any SNP was dropped
  pm_pip <- vapply(c$snps, function(x) as.numeric(x$phemeshSnpPpH4), numeric(1))
  in_ids <- vapply(c$snps, function(x) as.character(x$snp), character(1))
  r_pip <- df$SNP.PP.H4[match(in_ids, as.character(df$snp))]
  if (anyNA(r_pip)) {
    stop(sprintf("Missing SNP.PP.H4 match in case %s", c$caseId))
  }
  max_pip_diff <- max(abs(pm_pip - r_pip))

  sweep_exact <- run_sweep(d1_exact, d2_exact, p1, p2, sweep_grid)

  # Mode 2: Let R coloc:::sdY.est estimate sdY on intersected variants (valid-MAF subset)
  needs_est <- (c$cohort1$colocType == "quant" && is.null(c$cohort1$explicitSdY)) ||
    (c$cohort2$colocType == "quant" && is.null(c$cohort2$explicitSdY))

  est_out <- list(skipped = TRUE)
  if (needs_est) {
    b1_est <- build_dataset(c$cohort1, c$snps, 1, use_resolved_sdy = FALSE)
    b2_est <- build_dataset(c$cohort2, c$snps, 2, use_resolved_sdy = FALSE)
    d1_est <- b1_est$dataset
    d2_est <- b2_est$dataset

    est_sdy_safe <- function(b) {
      d <- b$dataset
      if (d$type != "quant") return(NULL)
      if (!is.null(d$sdY)) return(d$sdY)
      if (is.null(d$N)) return(NA_real_)
      ok <- is.finite(b$maf_num) & is.finite(d$varbeta) & d$varbeta > 0
      if (sum(ok) < 3) return(NA_real_)
      coloc:::sdY.est(d$varbeta[ok], b$maf_num[ok], d$N)
    }

    sdy1 <- est_sdy_safe(b1_est)
    sdy2 <- est_sdy_safe(b2_est)
    ok1 <- d1_est$type != "quant" || (!is.null(sdy1) && is.finite(sdy1) && sdy1 > 0)
    ok2 <- d2_est$type != "quant" || (!is.null(sdy2) && is.finite(sdy2) && sdy2 > 0)
    if (ok1 && ok2) {
      if (d1_est$type == "quant") d1_est$sdY <- unname(as.numeric(sdy1))
      if (d2_est$type == "quant") d2_est$sdY <- unname(as.numeric(sdy2))
      res_est <- suppressWarnings(suppressMessages(
        coloc::coloc.abf(dataset1 = d1_est, dataset2 = d2_est, p1 = p1, p2 = p2, p12 = p12)
      ))
      sweep_est <- run_sweep(d1_est, d2_est, p1, p2, sweep_grid)
      est_out <- list(
        skipped = FALSE,
        sdY1 = if (is.null(sdy1)) NULL else unname(as.numeric(sdy1)),
        sdY2 = if (is.null(sdy2)) NULL else unname(as.numeric(sdy2)),
        posteriors = extract_posteriors(res_est$summary),
        jointCsIds = I(extract_cs(res_est$results, 0.95)),
        priorSensitivity = sweep_est
      )
    }
  }

  results_out[[i]] <- list(
    caseId = c$caseId,
    exactMatchedSdY = list(
      posteriors = extract_posteriors(res_exact$summary),
      maxAbsSnpPipDiff = unname(as.numeric(max_pip_diff)),
      jointCsIds = I(extract_cs(df, 0.95)),
      priorSensitivity = sweep_exact
    ),
    rEstimatedSdY = est_out
  )
}

out_payload <- list(
  rVersion = R.version.string,
  colocPackageVersion = as.character(packageVersion("coloc")),
  cases = results_out
)
write_json(out_payload, out_path, auto_unbox = TRUE, digits = 16, null = "null")
cat(sprintf("[verify-r-coloc-parity.R] Completed %d cases using R coloc %s -> %s\n",
            length(results_out), as.character(packageVersion("coloc")), out_path))
