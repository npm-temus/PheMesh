"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeftRight,
  ArrowRight,
  Download,
  GitCompareArrows,
  Info,
  Layers,
  LoaderCircle,
  RefreshCw,
  RotateCcw,
  Search,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useExportsEnabled } from "@/components/ExportsEnabledProvider";
import { SharedTraitsIcon } from "@/components/icons";
import { createExportDownloadClient } from "@/features/visualizations-next/export/download-client";
import { formatBeta, formatFreq, formatPShort } from "@/features/variant-page/format";
import { GlobalColocPanel } from "@/features/global-coloc/coloc-panel";
import { DATASET_ANCESTRY_GROUPS, GLOBAL_VARIANT_COMPARE_PATH } from "@/lib/datasets";
import {
  effectScaleLabel,
  swapOrientation,
  type AlleleOrientation,
} from "@/lib/genomics/allele-alignment";
import type { GenomeBuild } from "@/lib/genomics/genome-build";
import type { ReleaseKind, SourceReceipt } from "@/lib/pheweb/provenance-types";
import type {
  CohortLiftoverInfo,
  CohortVariantResult,
  CompareDatasetDescriptor,
  CompareStreamEvent,
  ParsedCompareQuery,
} from "./contracts";
import {
  buildDelimitedCompareDocument,
  buildGlobalForestSvgMarkup,
  buildJsonCompareDocument,
  compareExportFilename,
} from "./export";
import { GlobalForestPlot } from "./global-forest-plot";
import {
  buildAlignedCompareModel,
  DEFAULT_COMPARE_FILTERS,
  suggestTraitChips,
  type CompareAncestryFilter,
  type CompareBuildFilter,
  type ComparePlotMetric,
  type CompareScaleFilter,
  type CompareSortKey,
  type GlobalCompareFilters,
} from "./model";
import { COMPARE_EXAMPLES, compareApiUrl, compareQueryHref, globalVariantCompareHref, parseCompareQuery } from "./query";
import styles from "./global-variant-compare.module.css";

export interface GlobalVariantCompareWorkspaceProps {
  readonly datasets: readonly CompareDatasetDescriptor[];
  readonly initialQuery: string;
  readonly initialBuild: GenomeBuild;
  readonly initialTraitFilter: string;
  readonly initialError: string | null;
  readonly initialParsed: ParsedCompareQuery | null;
}

function pendingCohortFromDescriptor(
  descriptor: CompareDatasetDescriptor,
): CohortVariantResult {
  return {
    ...descriptor,
    status: "pending",
    strata: [],
    associations: [],
    totalAssociations: 0,
    retrievedAt: null,
    elapsedMs: 0,
  };
}

function pendingCohorts(
  datasets: readonly CompareDatasetDescriptor[],
): Map<string, CohortVariantResult> {
  return new Map(datasets.map((d) => [d.datasetId, pendingCohortFromDescriptor(d)]));
}

/** A variant-ID query fixes the target orientation up front; an rsID query waits for the cohorts to resolve one. */
function queryOrientation(query: ParsedCompareQuery): AlleleOrientation | null {
  return query.kind === "variant_id" ? { ref: query.variant.ref, alt: query.variant.alt } : null;
}

/**
 * Names one run of a query. The URL-driven auto-run and a submitted run must produce the same key, so when
 * the `router.replace` after a submit re-runs the auto-run effect, the effect recognises the run the submit
 * already started and does not start the stream twice.
 */
function compareRunKey(query: ParsedCompareQuery): string {
  return `${query.kind}:${query.kind === "rsid" ? query.rsid : `${query.canonicalId}:${query.requestedBuild}`}`;
}

export function GlobalVariantCompareWorkspace({
  datasets,
  initialQuery,
  initialBuild,
  initialTraitFilter,
  initialError,
  initialParsed,
}: GlobalVariantCompareWorkspaceProps) {
  const router = useRouter();
  const exportsEnabled = useExportsEnabled();

  const [inputText, setInputText] = useState(initialQuery);
  const [inputBuild, setInputBuild] = useState<GenomeBuild>(initialBuild);
  const [inputError, setInputError] = useState<string | null>(initialError);

  const [activeQuery, setActiveQuery] = useState<ParsedCompareQuery | null>(initialParsed);
  const [cohortsById, setCohortsById] = useState<ReadonlyMap<string, CohortVariantResult>>(() =>
    initialParsed ? pendingCohorts(datasets) : new Map(),
  );
  const [streaming, setStreaming] = useState(false);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [snapshotId, setSnapshotId] = useState<string | null>(null);
  const [queriedAt, setQueriedAt] = useState<string | null>(null);
  const [completedAt, setCompletedAt] = useState<string | null>(null);
  const [localReleaseId, setLocalReleaseId] = useState<string | null>(null);
  const [localReleaseKind, setLocalReleaseKind] = useState<ReleaseKind | null>(null);
  const [sources, setSources] = useState<readonly SourceReceipt[]>([]);
  const [bridgedRsid, setBridgedRsid] = useState<string | null>(null);
  const [liftover, setLiftover] = useState<CohortLiftoverInfo | null>(null);
  const [retryingIds, setRetryingIds] = useState<ReadonlySet<string>>(new Set());
  const [statusAnnouncement, setStatusAnnouncement] = useState<string>("");

  const [baseOrientation, setBaseOrientation] = useState<AlleleOrientation | null>(() =>
    initialParsed ? queryOrientation(initialParsed) : null,
  );
  const [displayFlipped, setDisplayFlipped] = useState(false);
  const userSwappedRef = useRef(false);
  const runIdRef = useRef(0);
  const retryControllersRef = useRef<Map<string, AbortController>>(new Map());

  const [filters, setFilters] = useState<GlobalCompareFilters>(() => ({
    ...DEFAULT_COMPARE_FILTERS,
    traitFilter: initialTraitFilter,
  }));

  const abortRef = useRef<AbortController | null>(null);
  const downloadClientRef = useRef<ReturnType<typeof createExportDownloadClient> | null>(null);
  const datasetsRef = useRef(datasets);
  useEffect(() => {
    datasetsRef.current = datasets;
  }, [datasets]);

  const abortAllRetries = useCallback(() => {
    for (const controller of retryControllersRef.current.values()) {
      controller.abort();
    }
    retryControllersRef.current.clear();
  }, []);

  const runStream = useCallback(
    (query: ParsedCompareQuery): AbortController => {
      abortRef.current?.abort();
      abortAllRetries();
      const runId = ++runIdRef.current;
      const controller = new AbortController();
      abortRef.current = controller;

      userSwappedRef.current = false;
      setDisplayFlipped(false);
      setRetryingIds(new Set());
      setActiveQuery(query);
      setStreaming(true);
      setStreamError(null);
      setSnapshotId(null);
      setCompletedAt(null);
      setLocalReleaseId(null);
      setLocalReleaseKind(null);
      setSources([]);
      setBridgedRsid(null);
      setLiftover(null);
      setStatusAnnouncement(`Querying ${datasetsRef.current.length} biobanks for ${query.raw}.`);
      setQueriedAt(new Date().toISOString());
      setBaseOrientation(queryOrientation(query));
      setCohortsById(pendingCohorts(datasetsRef.current));

      const url = compareApiUrl(query, { stream: "1" });

      void (async () => {
        try {
          const response = await fetch(url, {
            credentials: "same-origin",
            cache: "no-store",
            signal: controller.signal,
          });
          if (runId !== runIdRef.current || controller.signal.aborted) return;
          if (!response.ok || !response.body) {
            throw new Error(`Comparison request failed with HTTP ${response.status}.`);
          }

          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";

          const handleEvent = (event: CompareStreamEvent) => {
            if (runId !== runIdRef.current || controller.signal.aborted) return;
            if (event.type === "start") {
              setQueriedAt(event.queriedAt);
              return;
            }
            if (event.type === "cohort") {
              setCohortsById((prev) => {
                const next = new Map(prev);
                next.set(event.result.datasetId, event.result);
                return next;
              });
              if (
                query.kind === "rsid" &&
                !userSwappedRef.current &&
                event.result.status === "ready" &&
                event.result.variant
              ) {
                setBaseOrientation((current) =>
                  current ?? { ref: event.result.variant!.ref, alt: event.result.variant!.alt },
                );
              }
              return;
            }
            if (event.type === "done") {
              setCompletedAt(event.completedAt);
              setSnapshotId(event.snapshotId);
              setLocalReleaseId(event.localReleaseId ?? null);
              setLocalReleaseKind(event.localReleaseKind ?? null);
              setSources(event.sources ?? []);
              setBridgedRsid(event.bridgedRsid);
              setLiftover(event.liftover ?? null);
              // Apply deterministic server-selected orientation (GRCh38 priority) unless the user manually toggled Swap.
              if (query.kind === "rsid" && !userSwappedRef.current && event.defaultOrientation) {
                setBaseOrientation(event.defaultOrientation);
              }
              setStatusAnnouncement(`Comparison complete for ${query.raw}.`);
            }
          };

          while (true) {
            const { done, value } = await reader.read();
            if (done || runId !== runIdRef.current || controller.signal.aborted) break;
            buffer += decoder.decode(value, { stream: true });
            let nl = buffer.indexOf("\n");
            while (nl !== -1) {
              const line = buffer.slice(0, nl).trim();
              buffer = buffer.slice(nl + 1);
              if (line) {
                handleEvent(JSON.parse(line) as CompareStreamEvent);
              }
              nl = buffer.indexOf("\n");
            }
          }
          const trailing = buffer.trim();
          if (trailing && runId === runIdRef.current && !controller.signal.aborted) {
            handleEvent(JSON.parse(trailing) as CompareStreamEvent);
          }
        } catch (error) {
          if (controller.signal.aborted || runId !== runIdRef.current) return;
          const message =
            error instanceof Error ? error.message : "Could not complete cross-biobank comparison.";
          setStreamError(message);
          setStatusAnnouncement(message);
        } finally {
          if (abortRef.current === controller && runId === runIdRef.current) {
            abortRef.current = null;
            setStreaming(false);
          }
        }
      })();

      return controller;
    },
    [abortAllRetries],
  );

  // Trigger initial load when arriving via URL query parameters (e.g. `/variants/compare?q=rs7903146`).
  // Safe under React Strict Mode double-invocation: if cleanup aborts an in-flight auto-stream,
  // `autoRanKeyRef` is reset so the surviving mount starts cleanly.
  const initialRunKey = initialParsed ? compareRunKey(initialParsed) : null;
  const initialRawQuery = initialParsed?.raw ?? null;
  const initialRequestedBuild =
    initialParsed?.kind === "variant_id" ? initialParsed.requestedBuild : null;
  const manualRunKeyRef = useRef<string | null>(null);
  const autoRanKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!initialRunKey || !initialRawQuery) return;
    const reparsed = parseCompareQuery(initialRawQuery, initialRequestedBuild);
    if (!reparsed.ok) return;
    if (manualRunKeyRef.current === initialRunKey) {
      manualRunKeyRef.current = null;
      return;
    }
    if (autoRanKeyRef.current === initialRunKey) return;
    autoRanKeyRef.current = initialRunKey;
    const controller = runStream(reparsed.query);
    return () => {
      if (abortRef.current === controller) {
        if (!controller.signal.aborted) {
          controller.abort();
        }
        autoRanKeyRef.current = null;
      }
    };
  }, [initialRunKey, initialRawQuery, initialRequestedBuild, runStream]);

  useEffect(() => {
    const retryMap = retryControllersRef.current;
    return () => {
      abortRef.current?.abort();
      for (const controller of retryMap.values()) {
        controller.abort();
      }
      retryMap.clear();
    };
  }, []);

  const orderedCohorts = useMemo(
    () =>
      datasets
        .map((d) => cohortsById.get(d.datasetId))
        .filter((entry): entry is CohortVariantResult => entry !== undefined),
    [datasets, cohortsById],
  );

  const targetOrientation = useMemo<AlleleOrientation | null>(
    () => (baseOrientation ? (displayFlipped ? swapOrientation(baseOrientation) : baseOrientation) : null),
    [baseOrientation, displayFlipped],
  );

  const model = useMemo(
    () => buildAlignedCompareModel(orderedCohorts, baseOrientation, filters, { displayFlipped }),
    [orderedCohorts, baseOrientation, filters, displayFlipped],
  );
  // The chips depend on the loaded cohorts only, so a keystroke or filter toggle does not recompute them.
  const suggestedTraits = useMemo(() => suggestTraitChips(orderedCohorts), [orderedCohorts]);

  const effectiveMetric: ComparePlotMetric =
    filters.metric === "or" && !model.summary.hasLogOddsRows ? "beta" : filters.metric;

  const submitQuery = useCallback(
    (rawText: string, build: GenomeBuild, traitHint?: string) => {
      const parsed = parseCompareQuery(rawText, build);
      if (!parsed.ok) {
        setInputError(parsed.message);
        return;
      }
      setInputError(null);
      setInputText(rawText.trim());
      setInputBuild(build);
      const nextTrait = traitHint !== undefined ? traitHint : filters.traitFilter;
      setFilters({
        ...DEFAULT_COMPARE_FILTERS,
        traitFilter: nextTrait,
      });
      const href = compareQueryHref(parsed.query, nextTrait);
      const nextKey = compareRunKey(parsed.query);
      manualRunKeyRef.current = nextKey;
      autoRanKeyRef.current = nextKey;
      router.replace(href, { scroll: false });
      runStream(parsed.query);
    },
    [filters.traitFilter, router, runStream],
  );

  const retryCohort = useCallback(
    async (datasetId: string) => {
      if (!activeQuery) return;
      const runId = runIdRef.current;
      retryControllersRef.current.get(datasetId)?.abort();
      const controller = new AbortController();
      retryControllersRef.current.set(datasetId, controller);
      setRetryingIds((prev) => new Set(prev).add(datasetId));
      try {
        const response = await fetch(compareApiUrl(activeQuery, { dataset: datasetId }), {
          credentials: "same-origin",
          cache: "no-store",
          signal: controller.signal,
        });
        if (runId !== runIdRef.current || controller.signal.aborted) return;
        if (!response.ok) {
          setCohortsById((prev) => {
            const current = prev.get(datasetId);
            if (!current) return prev;
            const next = new Map(prev);
            next.set(datasetId, {
              ...current,
              status: "unavailable",
              message: `Retry failed with HTTP ${response.status}.`,
            });
            return next;
          });
          setStatusAnnouncement(`Retry failed for ${datasetId} (HTTP ${response.status}).`);
          return;
        }
        const json = (await response.json()) as {
          cohorts?: CohortVariantResult[];
          localReleaseId?: string | null;
          localReleaseKind?: ReleaseKind | null;
        };
        if (runId !== runIdRef.current || controller.signal.aborted) return;
        const updated = json.cohorts?.[0];
        if (updated) {
          setCohortsById((prev) => {
            const next = new Map(prev);
            next.set(updated.datasetId, updated);
            return next;
          });
          setSnapshotId(null);
          if (updated.datasetId === "local" && json.localReleaseId) {
            setLocalReleaseId(json.localReleaseId);
            setLocalReleaseKind(json.localReleaseKind ?? null);
          }
          if (updated.liftover) {
            setLiftover((prev) => prev ?? updated.liftover ?? null);
          }
          if (updated.sources && updated.sources.length > 0) {
            setSources((prev) => {
              const seen = new Set(prev.map((r) => `${r.sourceId}\0${r.contentDigest}\0${r.identityKind}`));
              const merged = [...prev];
              for (const receipt of updated.sources!) {
                const key = `${receipt.sourceId}\0${receipt.contentDigest}\0${receipt.identityKind}`;
                if (!seen.has(key)) {
                  seen.add(key);
                  merged.push(receipt);
                }
              }
              return merged;
            });
          }
          setStatusAnnouncement(`Updated ${updated.shortName}: ${updated.status.replaceAll("_", " ")}.`);
        }
      } catch (error) {
        if (controller.signal.aborted || runId !== runIdRef.current) return;
        const message =
          error instanceof Error ? error.message : "Could not retry cohort query.";
        setCohortsById((prev) => {
          const current = prev.get(datasetId);
          if (!current) return prev;
          const next = new Map(prev);
          next.set(datasetId, { ...current, status: "unavailable", message });
          return next;
        });
        setStatusAnnouncement(`Retry failed for ${datasetId}: ${message}`);
      } finally {
        if (retryControllersRef.current.get(datasetId) === controller) {
          retryControllersRef.current.delete(datasetId);
        }
        if (runId === runIdRef.current) {
          setRetryingIds((prev) => {
            const next = new Set(prev);
            next.delete(datasetId);
            return next;
          });
        }
      }
    },
    [activeQuery],
  );

  const handleSwapOrientation = () => {
    if (!baseOrientation) return;
    userSwappedRef.current = true;
    const nextFlipped = !displayFlipped;
    setDisplayFlipped(nextFlipped);
    const nextOrientation = nextFlipped ? swapOrientation(baseOrientation) : baseOrientation;
    setStatusAnnouncement(
      `Harmonized orientation swapped to Ref ${nextOrientation.ref}, Effect ${nextOrientation.alt}.`,
    );
  };

  const handlePickPhenotype = useCallback((datasetId: string, associationKey: string) => {
    setFilters((prev) => ({
      ...prev,
      overrides: { ...prev.overrides, [datasetId]: associationKey },
    }));
  }, []);

  const getDownloadClient = () => {
    downloadClientRef.current ??= createExportDownloadClient();
    return downloadClientRef.current;
  };

  const downloadExport = (blob: Blob, filename: string) => {
    void getDownloadClient().downloadBlob({ blob, filename });
    setStatusAnnouncement(`Exported ${filename}.`);
  };

  const handleExportSvg = () => {
    if (!activeQuery || model.rows.length === 0) return;
    const svg = buildGlobalForestSvgMarkup({
      query: activeQuery,
      targetOrientation,
      rows: model.rows,
      scale: model.scale,
      scalePartitions: model.scalePartitions,
      summary: model.summary,
      metric: effectiveMetric,
      traitFilter: filters.traitFilter,
      snapshotId,
      localReleaseId,
      queriedAt,
    });
    const filename = compareExportFilename(activeQuery, "svg");
    const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
    downloadExport(blob, filename);
  };

  const handleExportDelimited = (format: "tsv" | "csv") => {
    if (!activeQuery || model.rows.length === 0) return;
    const content = buildDelimitedCompareDocument({
      query: activeQuery,
      targetOrientation,
      rows: model.rows,
      snapshotId,
      format,
    });
    const filename = compareExportFilename(activeQuery, format);
    const mime = format === "csv" ? "text/csv;charset=utf-8" : "text/tab-separated-values;charset=utf-8";
    const blob = new Blob([content], { type: mime });
    downloadExport(blob, filename);
  };

  const handleExportJson = () => {
    if (!activeQuery || model.rows.length === 0) return;
    const content = buildJsonCompareDocument({
      query: activeQuery,
      targetOrientation,
      rows: model.rows,
      scalePartitions: model.scalePartitions,
      misHeterogeneity: model.misHeterogeneity,
      cohorts: orderedCohorts,
      summary: model.summary,
      filters,
      metric: effectiveMetric,
      snapshotId,
      localReleaseId,
      localReleaseKind,
      sources,
      bridgedRsid,
      liftover,
      queriedAt,
      completedAt,
    });
    const filename = compareExportFilename(activeQuery, "json");
    const blob = new Blob([content], { type: "application/json;charset=utf-8" });
    downloadExport(blob, filename);
  };

  const settledCount = orderedCohorts.filter((c) => c.status !== "pending").length;
  const nonPlottedCohorts = orderedCohorts.filter((c) => c.status !== "ready");
  const hasMultiStratumReady = orderedCohorts.some(
    (c) => c.status === "ready" && c.strata.length > 1,
  );
  const currentComparePath = activeQuery
    ? compareQueryHref(activeQuery, filters.traitFilter)
    : globalVariantCompareHref({});

  // Keep `?trait=...` synced in the address bar without triggering an RSC round-trip.
  useEffect(() => {
    if (!activeQuery || typeof window === "undefined") return;
    if (window.location.pathname !== GLOBAL_VARIANT_COMPARE_PATH) return;
    const current = `${window.location.pathname}${window.location.search}`;
    if (current === currentComparePath) return;
    const handle = window.setTimeout(() => {
      try {
        window.history.replaceState(null, "", currentComparePath);
      } catch {
        // Best-effort address-bar sync.
      }
    }, 200);
    return () => window.clearTimeout(handle);
  }, [activeQuery, currentComparePath]);

  const looksLikeCoordinate =
    inputText.trim().length > 0 && !/^rs\d*$/i.test(inputText.trim());

  return (
    <div className={styles.page}>
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {statusAnnouncement}
      </div>
      <section className={styles.hero} aria-labelledby="compare-variant-title">
        <div className={`app-container ${styles.heroInner}`}>
          <div className={styles.heroTop}>
            <div>
              <p className={styles.eyebrow}>
                <GitCompareArrows size={15} strokeWidth={1.7} aria-hidden="true" />
                Live {datasets.length}-Biobank Cross-Ancestry Replication
              </p>
              <h1 id="compare-variant-title" className={styles.title}>
                Allele-aligned variant comparison
              </h1>
              <p className={styles.subtitle}>
                Query one variant live across all {datasets.length} biobanks (GRCh38 &amp; GRCh37), harmonize effect alleles and frequencies, and visualize cohort-level β ± 95% CI side by side without pooling overlapping studies.
              </p>
            </div>
          </div>

          <form
            className={styles.searchForm}
            role="search"
            aria-label={`Compare variant across ${datasets.length} biobanks`}
            onSubmit={(e) => {
              e.preventDefault();
              submitQuery(inputText, inputBuild);
            }}
          >
            <div className={styles.searchBar}>
              <Search size={17} className="shrink-0 text-[#584199]" aria-hidden="true" />
              <input
                type="search"
                name="q"
                value={inputText}
                onChange={(e) => {
                  setInputText(e.target.value);
                  if (inputError) setInputError(null);
                }}
                placeholder="Enter an rsID (e.g. rs7903146, rs671) or variant ID (e.g. 10:112998590:C:T)"
                aria-label="Variant rsID or chr:pos:ref:alt"
                autoComplete="off"
                spellCheck={false}
                className={styles.searchInput}
              />
              {looksLikeCoordinate ? (
                <select
                  aria-label="Genome build for coordinate query"
                  value={inputBuild}
                  onChange={(e) => setInputBuild(e.target.value as GenomeBuild)}
                  className={styles.buildSelect}
                >
                  <option value="GRCh38">GRCh38</option>
                  <option value="GRCh37">GRCh37</option>
                </select>
              ) : null}
              <button type="submit" disabled={streaming} className={styles.submitBtn}>
                {streaming ? (
                  <LoaderCircle size={15} className="motion-safe:animate-spin" aria-hidden="true" />
                ) : (
                  <ArrowRight size={15} aria-hidden="true" />
                )}
                <span>Compare biobanks</span>
              </button>
            </div>

            {inputError ? (
              <p role="alert" className={styles.errorBox}>
                {inputError}
              </p>
            ) : null}

            <div className={styles.examples} role="group" aria-label="Example variants">
              <span className={styles.exampleLabel}>Try a showcase locus</span>
              {COMPARE_EXAMPLES.map((example) => {
                const active =
                  activeQuery?.kind === "rsid" && activeQuery.rsid === example.rsid;
                return (
                  <button
                    key={example.rsid}
                    type="button"
                    aria-pressed={active}
                    className={`${styles.exampleChip} ${active ? styles.exampleChipActive : ""}`}
                    onClick={() => submitQuery(example.rsid, "GRCh38", example.traitHint)}
                  >
                    <span className="font-mono font-semibold">{example.rsid}</span>
                    <span className={styles.exampleGene}>{example.gene}</span>
                  </button>
                );
              })}
            </div>
          </form>
        </div>
      </section>

      <div className={`app-container ${styles.workspace}`}>
        {!activeQuery ? (
          <section className={styles.emptyHeroCard} aria-label="Getting started">
            <div>
              <h2 className="text-lg font-bold text-foreground">
                Start with an rsID to harmonize across GRCh38 and GRCh37 automatically
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Searching by rsID resolves each cohort on its native genome build, while coordinate queries also map GRCh38 ↔ GRCh37 via reciprocal UCSC chain liftover (explicitly badged &ldquo;Lifted&rdquo;). The comparison detects REF/ALT allele flips, complements opposite-strand SNVs, fails closed on ambiguous palindromic swaps, and preserves cohort-specific phenotype scales.
              </p>
            </div>
            <div className={styles.emptyExamplesGrid}>
              {COMPARE_EXAMPLES.map((example) => (
                <button
                  key={example.rsid}
                  type="button"
                  onClick={() => submitQuery(example.rsid, "GRCh38", example.traitHint)}
                  className={styles.emptyExampleCard}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-sm font-bold text-[#584199]">
                      {example.rsid}
                    </span>
                    <span className="rounded bg-[#ede9f8] px-2 py-0.5 font-mono text-[11px] font-semibold text-[#493582]">
                      {example.gene}
                    </span>
                  </div>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {example.summary}
                  </p>
                </button>
              ))}
            </div>
          </section>
        ) : (
          <>
            {streaming ? (
              <div className={styles.progressStrip} role="status" aria-live="polite">
                <span className="inline-flex items-center gap-2">
                  <LoaderCircle size={15} className="motion-safe:animate-spin" aria-hidden="true" />
                  Querying {datasets.length} biobanks live — {settledCount} of {datasets.length} settled ({model.summary.readyCount} matched)…
                </span>
                <div className={styles.progressTrack} aria-hidden="true">
                  <div
                    className={styles.progressFill}
                    style={{ width: `${Math.round((settledCount / Math.max(1, datasets.length)) * 100)}%` }}
                  />
                </div>
              </div>
            ) : null}

            {streamError ? (
              <div role="alert" className={styles.errorBanner}>
                <div className={styles.noteContent}>
                  <span className={styles.noteIconWarn} aria-hidden="true">
                    <AlertTriangle size={13} />
                  </span>
                  <span className={styles.noteText}>{streamError}</span>
                </div>
                <button
                  type="button"
                  className={styles.noteActionBtn}
                  onClick={() => void runStream(activeQuery)}
                >
                  Retry all
                </button>
              </div>
            ) : null}

            {/* Allele orientation & resolved variant identity bar */}
            <section className={styles.orientationCard} aria-label="Target allele orientation">
              <div className={styles.orientationMeta}>
                <div className={styles.orientationPrimary}>
                  <span className="text-xs font-semibold uppercase tracking-[0.05em] text-muted-foreground">
                    Harmonized orientation
                  </span>
                  {targetOrientation ? (
                    <span className={styles.allelePill}>
                      <span>Ref {targetOrientation.ref}</span>
                      <span aria-hidden="true">→</span>
                      <span>Effect {targetOrientation.alt}</span>
                    </span>
                  ) : (
                    <span className="text-xs text-muted-foreground">Waiting for first matched cohort…</span>
                  )}
                </div>

                <div className={styles.coordList}>
                  {model.summary.resolvedCoordinates.grch38 ? (
                    <span className={styles.coordTag}>
                      <span className={styles.buildTag38}>GRCh38</span>
                      {model.summary.resolvedCoordinates.grch38}
                    </span>
                  ) : null}
                  {model.summary.resolvedCoordinates.grch37 ? (
                    <span className={styles.coordTag}>
                      <span className={styles.buildTag37}>GRCh37</span>
                      {model.summary.resolvedCoordinates.grch37}
                    </span>
                  ) : null}
                  {model.summary.resolvedCoordinates.genes.length > 0 ? (
                    <span>
                      Gene:{" "}
                      <strong className="font-mono text-foreground">
                        {model.summary.resolvedCoordinates.genes.join(", ")}
                      </strong>
                    </span>
                  ) : null}
                  {bridgedRsid ? (
                    <span className="rounded border border-[#d8cff0] bg-[#f4f1fb] px-2 py-0.5 text-[11px] font-semibold text-[#584199]">
                      Cross-build bridged via {bridgedRsid}
                    </span>
                  ) : null}
                  {liftover ? (
                    <span
                      className="rounded border border-[#d9b974] bg-[#fef8e8] px-2 py-0.5 text-[11px] font-semibold text-[#7c4d03]"
                      title={`Reciprocal UCSC chain ${liftover.chain} (strand ${liftover.strand})`}
                    >
                      Lifted {liftover.fromBuild} → {liftover.toBuild} ({liftover.liftedVariantId})
                    </span>
                  ) : null}
                </div>
              </div>

              {targetOrientation ? (
                <button
                  type="button"
                  onClick={handleSwapOrientation}
                  className={styles.swapBtn}
                  title="Swap reference and effect alleles across all biobanks instantaneously"
                >
                  <ArrowLeftRight size={14} aria-hidden="true" />
                  <span>
                    Swap Ref ↔ Alt ({targetOrientation.alt} → {targetOrientation.ref})
                  </span>
                </button>
              ) : null}
            </section>

            {/* Non-pooling cross-biobank summary telemetry */}
            <section className={styles.kpiGrid} aria-label="Cross-biobank replication summary">
              <div className={styles.kpiCard}>
                <div className={styles.kpiLabel}>Biobanks matched</div>
                <div className={styles.kpiValue}>
                  {model.summary.readyCount} / {model.summary.totalDatasets}
                </div>
                <div className={styles.kpiSub}>
                  {model.summary.plottedRowCount !== model.summary.visibleRowCount
                    ? `${model.summary.plottedRowCount} plotted (${model.summary.visibleRowCount} shown) · ${model.summary.genomeWideSigCount} GWS · ${model.summary.nominalSigCount} p ≤ 0.05`
                    : model.summary.visibleRowCount !== model.summary.readyCount
                      ? `${model.summary.plottedRowCount} plotted ${model.summary.plottedRowCount === 1 ? "row" : "rows"} · ${model.summary.genomeWideSigCount} GWS · ${model.summary.nominalSigCount} p ≤ 0.05`
                      : `${model.summary.genomeWideSigCount} genome-wide sig (p ≤ 5×10⁻⁸) · ${model.summary.nominalSigCount} p ≤ 0.05`}
                </div>
              </div>

              <div className={styles.kpiCard}>
                <div className={styles.kpiLabel}>Effect-direction concordance</div>
                <div className={styles.kpiValue}>
                  {model.summary.positiveBetaCount}+ / {model.summary.negativeBetaCount}−
                </div>
                <div className={styles.kpiSub}>
                  {model.summary.partitionConcordance.length > 1
                    ? model.summary.partitionConcordance
                        .map((part) => `${part.scale === "log_odds" ? "Log-odds" : "Quant"}: ${part.positiveCount}+/${part.negativeCount}−`)
                        .join(" · ")
                    : `${model.summary.alignedCount} aligned · ${model.summary.flippedCount} flipped`}
                  {model.summary.palindromicAmbiguousCount +
                    model.summary.strandFlipSuspectedCount +
                    model.summary.incompatibleCount >
                  0
                    ? ` · ${
                        model.summary.palindromicAmbiguousCount +
                        model.summary.strandFlipSuspectedCount +
                        model.summary.incompatibleCount
                      } excluded`
                    : ""}
                </div>
              </div>

              <div className={styles.kpiCard}>
                <div className={styles.kpiLabel}>Global EAF spectrum</div>
                <div className={styles.kpiValue}>
                  {model.summary.eafRange
                    ? `${formatFreq(model.summary.eafRange.min)} - ${formatFreq(model.summary.eafRange.max)}`
                    : "—"}
                </div>
                <div className={styles.kpiSub}>
                  {model.summary.eafRange
                    ? `${model.summary.eafRange.minCohort} → ${model.summary.eafRange.maxCohort}`
                    : "No effect-allele frequencies supplied"}
                </div>
              </div>

              <div className={styles.kpiCard}>
                <div className={styles.kpiLabel}>Ancestry coverage</div>
                <div className={styles.kpiValue}>
                  {model.summary.ancestryGroups.length}{" "}
                  {model.summary.ancestryGroups.length === 1 ? "group" : "groups"}
                </div>
                <div className={styles.kpiSub}>
                  {model.summary.ancestryGroups.length > 0
                    ? model.summary.ancestryGroups
                        .map((g) => (g === "Unverified" ? (datasets.find((d) => d.datasetId === "local")?.shortName ?? "Local") : g))
                        .join(" · ")
                    : "Awaiting matched cohorts"}
                </div>
              </div>
            </section>

            {/* Statistical guardrails: mixed scales, cohort overlap, excluded palindromics & strand flips */}
            {model.summary.mixedScales ||
            model.summary.unplottedScaleCount > 0 ||
            model.summary.overlaps.length > 0 ||
            model.summary.palindromicAmbiguousCount > 0 ||
            model.summary.strandFlipSuspectedCount > 0 ||
            model.summary.palindromicNearHalfCount > 0 ||
            model.summary.incompatibleCount > 0 ? (
              <section className={styles.notesCard} aria-label="Study and scale notes">
                {model.summary.mixedScales || model.summary.unplottedScaleCount > 0 ? (
                  <div
                    className={`${styles.noteRow} ${model.summary.hasQuantitativeRows || model.summary.unplottedScaleCount > 0 ? styles.noteRowSubtleWarn : ""}`}
                    role="note"
                  >
                    <div className={styles.noteContent}>
                      <span
                        className={
                          model.summary.hasQuantitativeRows || model.summary.unplottedScaleCount > 0
                            ? styles.noteIconWarn
                            : styles.noteIconInfo
                        }
                        aria-hidden="true"
                      >
                        {model.summary.hasQuantitativeRows || model.summary.unplottedScaleCount > 0 ? (
                          <AlertTriangle size={13} />
                        ) : (
                          <Info size={13} />
                        )}
                      </span>
                      <div className={styles.noteText}>
                        <strong className={styles.noteTitle}>
                          {model.summary.mixedScales
                            ? "Mixed phenotype scales partitioned onto separate axes:"
                            : "Unconfirmed regression scale kept table-only:"}
                        </strong>{" "}
                        {model.summary.scalesPresent.map(effectScaleLabel).join(", ")}.{" "}
                        {model.summary.hasQuantitativeRows
                          ? "Logistic log-odds β and quantitative/SD β are plotted on separate scale axes so magnitudes are never conflated; filter to one scale or inspect direction and p-values."
                          : "Cohorts without a confirmed logistic log-odds scale stay table-only (direction and p-values retained) rather than sharing a β magnitude axis."}
                      </div>
                    </div>
                    <div className={styles.noteActions}>
                      {model.summary.hasQuantitativeRows &&
                      (model.summary.hasLogOddsRows || model.summary.hasBinaryUnconfirmedRows) ? (
                        <button
                          type="button"
                          className={styles.noteActionBtn}
                          onClick={() => setFilters((f) => ({ ...f, scale: "binary" }))}
                        >
                          Binary only
                        </button>
                      ) : null}
                      {model.summary.hasLogOddsRows ? (
                        <button
                          type="button"
                          className={styles.noteActionBtn}
                          onClick={() => setFilters((f) => ({ ...f, scale: "log_odds" }))}
                        >
                          Log-odds only
                        </button>
                      ) : null}
                      {model.summary.hasQuantitativeRows ? (
                        <button
                          type="button"
                          className={styles.noteActionBtn}
                          onClick={() => setFilters((f) => ({ ...f, scale: "quantitative" }))}
                        >
                          Quantitative only
                        </button>
                      ) : null}
                    </div>
                  </div>
                ) : null}

                {model.summary.overlaps.length > 0 ? (
                  <div className={styles.noteRow} role="note">
                    <div className={styles.noteContent}>
                      <span className={styles.noteIconInfo} aria-hidden="true">
                        <Info size={13} />
                      </span>
                      <div className={styles.noteText}>
                        <strong className={styles.noteTitle}>
                          Participant overlap across plotted biobanks (no pooled meta-analysis computed):
                        </strong>{" "}
                        {model.summary.overlaps.map((o) => o.explanation).join(" ")}
                      </div>
                    </div>
                  </div>
                ) : null}

                {model.summary.palindromicAmbiguousCount > 0 ||
                model.summary.strandFlipSuspectedCount > 0 ||
                model.summary.incompatibleCount > 0 ? (
                  <div className={`${styles.noteRow} ${styles.noteRowSubtleWarn}`} role="note">
                    <div className={styles.noteContent}>
                      <span className={styles.noteIconWarn} aria-hidden="true">
                        <AlertTriangle size={13} />
                      </span>
                      <div className={styles.noteText}>
                        <strong className={styles.noteTitle}>
                          Fail-closed allele harmonization active:
                        </strong>{" "}
                        {model.summary.strandFlipSuspectedCount > 0
                          ? `STRAND_FLIP_SUSPECTED: ${model.summary.strandFlipSuspectedCount} same-ancestry palindromic row(s) with complementary EAF excluded from aligned β, OR, and EAF. `
                          : ""}
                        {model.summary.palindromicAmbiguousCount > 0
                          ? `${model.summary.palindromicAmbiguousCount} palindromic A/T or C/G allele-swapped row(s) excluded from aligned β/AF to prevent silent strand inversion. `
                          : ""}
                        {model.summary.incompatibleCount > 0
                          ? `${model.summary.incompatibleCount} allele-mismatched / multiallelic row(s) excluded.`
                          : ""}
                      </div>
                    </div>
                  </div>
                ) : null}

                {model.summary.palindromicNearHalfCount > 0 ? (
                  <div className={styles.noteRow} role="note">
                    <div className={styles.noteContent}>
                      <span className={styles.noteIconInfo} aria-hidden="true">
                        <Info size={13} />
                      </span>
                      <div className={styles.noteText}>
                        <strong className={styles.noteTitle}>
                          Palindromic near-0.50 EAF advisory:
                        </strong>{" "}
                        {model.summary.palindromicNearHalfCount} palindromic A/T or C/G row(s) have EAF inside [0.42, 0.58], where strand orientation cannot be independently verified from allele frequency alone.
                      </div>
                    </div>
                  </div>
                ) : null}
              </section>
            ) : null}

            {/* Interactive filtering, trait matching, axis toggle, and exports */}
            <section className={styles.controlsCard} aria-label="Filter and export controls">
              <div className={styles.controlsPrimary}>
                <div className={styles.controlsRow}>
                  <div className={styles.traitSearchWrap}>
                    <Search size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                    <input
                      type="search"
                      value={filters.traitFilter}
                      onChange={(e) =>
                        setFilters((prev) => ({
                          ...prev,
                          traitFilter: e.target.value,
                          overrides: {},
                        }))
                      }
                      placeholder={`Match phenotype across all ${datasets.length} biobanks (e.g. diabetes, LDL, glucose, BMI)…`}
                      aria-label="Match phenotype across all biobanks"
                      className={styles.traitSearchInput}
                    />
                    {filters.traitFilter ? (
                      <button
                        type="button"
                        aria-label="Clear phenotype filter"
                        onClick={() =>
                          setFilters((prev) => ({ ...prev, traitFilter: "", overrides: {} }))
                        }
                        className={styles.clearInputBtn}
                      >
                        <X size={13} aria-hidden="true" />
                      </button>
                    ) : null}
                  </div>

                  {exportsEnabled ? (
                    <div className={styles.exportGroup}>
                      <button
                        type="button"
                        className={styles.exportBtn}
                        disabled={model.rows.length === 0}
                        onClick={handleExportSvg}
                      >
                        <Download size={13} aria-hidden="true" />
                        SVG figure
                      </button>
                      <button
                        type="button"
                        className={styles.exportBtn}
                        disabled={model.rows.length === 0}
                        onClick={() => handleExportDelimited("tsv")}
                      >
                        <Download size={13} aria-hidden="true" />
                        TSV
                      </button>
                      <button
                        type="button"
                        className={styles.exportBtn}
                        disabled={model.rows.length === 0}
                        onClick={() => handleExportDelimited("csv")}
                      >
                        <Download size={13} aria-hidden="true" />
                        CSV
                      </button>
                      <button
                        type="button"
                        className={styles.exportBtn}
                        disabled={model.rows.length === 0}
                        onClick={handleExportJson}
                      >
                        <Download size={13} aria-hidden="true" />
                        JSON
                      </button>
                    </div>
                  ) : null}
                </div>

                {suggestedTraits.length > 0 ? (
                  <div className={styles.sharedTraitsRow}>
                    <span className={styles.sharedTraitsLabel}>
                      <SharedTraitsIcon size={14} className="shrink-0 text-[#584199]" />
                      Shared traits
                    </span>
                    <div className={styles.sharedTraitsList}>
                      {suggestedTraits.map((chip) => {
                        const active =
                          filters.traitFilter.trim().toLowerCase() === chip.query.toLowerCase();
                        return (
                          <button
                            key={chip.query}
                            type="button"
                            aria-pressed={active}
                            className={styles.traitChip}
                            onClick={() =>
                              setFilters((prev) => ({
                                ...prev,
                                traitFilter: active ? "" : chip.query,
                                overrides: {},
                              }))
                            }
                          >
                            <span>{chip.label}</span>
                            <span className={styles.chipCount}>{chip.cohortCount}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : null}
              </div>

              <div className={styles.toolbarSection}>
                <div className={styles.toolbarSegments}>
                  <div className={styles.segmented} role="group" aria-label="Plot axis metric">
                    <button
                      type="button"
                      aria-pressed={effectiveMetric === "beta"}
                      className={styles.segBtn}
                      onClick={() => setFilters((f) => ({ ...f, metric: "beta" }))}
                    >
                      Effect size (β)
                    </button>
                    <button
                      type="button"
                      aria-pressed={effectiveMetric === "or"}
                      disabled={!model.summary.hasLogOddsRows}
                      title={
                        model.summary.hasLogOddsRows
                          ? "Plot confirmed log-odds cohorts as Odds Ratios on a log scale"
                          : "Odds Ratio requires at least one confirmed logistic log-odds binary cohort"
                      }
                      className={styles.segBtn}
                      onClick={() => setFilters((f) => ({ ...f, metric: "or" }))}
                    >
                      Odds Ratio (OR)
                    </button>
                  </div>

                  <span className={styles.toolbarDivider} aria-hidden="true" />

                  <div className={styles.segmented} role="group" aria-label="Filter by effect scale">
                    {(
                      [
                        ["all", "All scales"],
                        ["log_odds", "Log-odds"],
                        ["binary", "Binary"],
                        ["quantitative", "Quantitative"],
                      ] as const
                    ).map(([val, label]) => (
                      <button
                        key={val}
                        type="button"
                        aria-pressed={filters.scale === val}
                        className={styles.segBtn}
                        onClick={() =>
                          setFilters((f) => ({ ...f, scale: val as CompareScaleFilter }))
                        }
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  <span className={styles.toolbarDivider} aria-hidden="true" />

                  <div className={styles.segmented} role="group" aria-label="Filter by genome build">
                    {(["all", "GRCh38", "GRCh37"] as const).map((b) => (
                      <button
                        key={b}
                        type="button"
                        aria-pressed={filters.build === b}
                        className={`${styles.segBtn} ${b !== "all" ? "font-mono" : ""}`}
                        onClick={() =>
                          setFilters((f) => ({ ...f, build: b as CompareBuildFilter }))
                        }
                      >
                        {b === "all" ? "All builds" : b}
                      </button>
                    ))}
                  </div>

                  {hasMultiStratumReady ? (
                    <>
                      <span className={styles.toolbarDivider} aria-hidden="true" />
                      <button
                        type="button"
                        aria-pressed={filters.expandStrata}
                        className={styles.strataToggleBtn}
                        onClick={() =>
                          setFilters((f) => ({ ...f, expandStrata: !f.expandStrata }))
                        }
                      >
                        <Layers size={13} aria-hidden="true" />
                        <span>{filters.expandStrata ? "Collapse strata" : "Expand strata"}</span>
                      </button>
                    </>
                  ) : null}
                </div>
              </div>

              <div className={styles.toolbarFooter}>
                <div className={styles.toolbarSelects}>
                  <label className={styles.selectField}>
                    <span>Ancestry</span>
                    <select
                      aria-label="Filter by ancestry group"
                      value={filters.ancestry}
                      onChange={(e) =>
                        setFilters((f) => ({
                          ...f,
                          ancestry: e.target.value as CompareAncestryFilter,
                        }))
                      }
                      className={styles.selectControl}
                    >
                      <option value="all">All groups</option>
                      {DATASET_ANCESTRY_GROUPS.map((group) => (
                        <option key={group} value={group}>{group}</option>
                      ))}
                      {datasets.some(
                        (d) => d.datasetId === "local" && d.ancestryGroup === "Unverified",
                      ) ? (
                        <option value="Unverified">
                          Local ({datasets.find((d) => d.datasetId === "local")?.shortName ?? "Local"})
                        </option>
                      ) : null}
                    </select>
                  </label>

                  <label className={styles.selectField}>
                    <span>Sort</span>
                    <select
                      aria-label="Sort forest plot rows"
                      value={filters.sort}
                      onChange={(e) =>
                        setFilters((f) => ({ ...f, sort: e.target.value as CompareSortKey }))
                      }
                      className={styles.selectControl}
                    >
                      <option value="ancestry">Ancestry group</option>
                      <option value="pval">Strongest P-value</option>
                      <option value="beta">Aligned β (desc)</option>
                      <option value="eaf">Effect AF (desc)</option>
                      <option value="samples">Sample size (N)</option>
                    </select>
                  </label>

                  {(filters.traitFilter ||
                    filters.ancestry !== "all" ||
                    filters.build !== "all" ||
                    filters.scale !== "all" ||
                    filters.expandStrata ||
                    Object.keys(filters.overrides).length > 0) ? (
                    <button
                      type="button"
                      className={styles.resetBtn}
                      onClick={() => setFilters(DEFAULT_COMPARE_FILTERS)}
                    >
                      <RotateCcw size={12} aria-hidden="true" />
                      Reset
                    </button>
                  ) : null}
                </div>

                {model.summary.readyCount > 0 ? (
                  <div className={styles.toolbarSummary}>
                    {model.summary.plottedRowCount !== model.summary.visibleRowCount ? (
                      <>
                        Showing <strong className="font-mono text-foreground">{model.summary.visibleRowCount}</strong>{" "}
                        {model.summary.visibleRowCount === 1 ? "row" : "rows"} (
                        <strong className="font-mono text-foreground">{model.summary.plottedRowCount}</strong> plotted across{" "}
                        <strong className="font-mono text-foreground">{model.summary.plottedCohortCount}</strong> of{" "}
                        <strong className="font-mono text-foreground">{model.summary.readyCount}</strong> matched biobanks)
                      </>
                    ) : model.summary.visibleRowCount !== model.summary.plottedCohortCount ? (
                      <>
                        Showing <strong className="font-mono text-foreground">{model.summary.visibleRowCount}</strong> strata rows across{" "}
                        <strong className="font-mono text-foreground">{model.summary.plottedCohortCount}</strong> of{" "}
                        <strong className="font-mono text-foreground">{model.summary.readyCount}</strong> matched biobanks
                      </>
                    ) : (
                      <>
                        Showing <strong className="font-mono text-foreground">{model.summary.plottedCohortCount}</strong> of{" "}
                        <strong className="font-mono text-foreground">{model.summary.readyCount}</strong> matched biobanks
                      </>
                    )}
                  </div>
                ) : null}
              </div>
            </section>

            {/* Main Global Forest Plot */}
            {model.rows.length > 0 ? (
              <GlobalForestPlot
                rows={model.rows}
                scale={model.scale}
                scalePartitions={model.scalePartitions}
                metric={effectiveMetric}
                effectAllele={targetOrientation?.alt ?? null}
                traitFilter={filters.traitFilter}
                onPickPhenotype={handlePickPhenotype}
              />
            ) : !streaming && model.summary.pendingCount === 0 ? (
              <section className={styles.emptyHeroCard} role="status">
                <p className="text-sm font-medium text-foreground">
                  {model.summary.readyCount === 0
                    ? `No biobank returned associations for "${activeQuery.raw}".`
                    : "No matched biobanks satisfy the active phenotype, scale, ancestry, or build filters."}
                </p>
                {model.summary.readyCount > 0 ? (
                  <button
                    type="button"
                    className={`${styles.swapBtn} w-fit`}
                    onClick={() => setFilters(DEFAULT_COMPARE_FILTERS)}
                  >
                    <RotateCcw size={13} aria-hidden="true" />
                    Reset filters
                  </button>
                ) : null}
              </section>
            ) : null}

            {/* Zero-Overlap Maximal Independent Subset (MIS) Heterogeneity Decomposition */}
            {model.misHeterogeneity.length > 0 ? (
              <section
                className={styles.misCard}
                aria-labelledby="mis-heterogeneity-heading"
                data-mis-panel="true"
              >
                <div className={styles.forestHeader}>
                  <div>
                    <h2 id="mis-heterogeneity-heading" className={styles.forestTitle}>
                      Zero-Overlap Heterogeneity Decomposition (Maximal Independent Subset)
                    </h2>
                    <p className={styles.forestCaption}>
                      Hierarchical Cochran&apos;s Q = Q_within-ancestry + Q_between-ancestry and EAF-vs-β variance attribution computed strictly within each confirmed regression scale across zero-overlap cohorts (overlapping biobanks automatically excluded).
                    </p>
                  </div>
                </div>
                <div className={styles.misBody}>
                  {model.misHeterogeneity.map((het) => (
                    <div key={het.scale} className={styles.misScaleBlock} data-mis-scale={het.scale}>
                      <div className={styles.misScaleHeader}>
                        <strong>
                          {het.scale === "log_odds" ? "Logistic log-odds β" : "Quantitative / SD β"} ·{" "}
                          {het.cohortCount} zero-overlap {het.cohortCount === 1 ? "cohort" : "cohorts"} across{" "}
                          {het.ancestryGroupCount} {het.ancestryGroupCount === 1 ? "ancestry group" : "ancestry groups"}
                        </strong>
                        <span className="font-mono text-[11px] text-muted-foreground">
                          MIS: {het.mis.selected.map((c) => c.shortName).join(", ")}
                        </span>
                      </div>
                      <div className={styles.colocMetricsGrid}>
                        <div className={styles.kpiCard}>
                          <div className={styles.kpiLabel}>Total Heterogeneity (Q_total)</div>
                          <div className={styles.kpiValue}>
                            Q = {het.qTotal.toFixed(2)} (I² = {(het.i2Total * 100).toFixed(0)}%)
                          </div>
                          <div className={styles.kpiSub}>
                            df = {het.dfTotal} · p = {het.pTotal !== null ? formatPShort(het.pTotal, het.pTotal === 0) : "—"} · τ² = {het.tau2PauleMandel.toFixed(4)} (RE β = {formatBeta(het.rePooledBeta)})
                          </div>
                        </div>
                        <div className={styles.kpiCard}>
                          <div className={styles.kpiLabel}>Within-Ancestry (Q_within)</div>
                          <div className={styles.kpiValue}>
                            Q = {het.qWithin.toFixed(2)} (I² = {(het.i2Within * 100).toFixed(0)}%)
                          </div>
                          <div className={styles.kpiSub}>
                            df = {het.dfWithin} · p = {het.pWithin !== null ? formatPShort(het.pWithin, het.pWithin === 0) : "—"}
                          </div>
                        </div>
                        <div className={styles.kpiCard}>
                          <div className={styles.kpiLabel}>Between-Ancestry (Q_between)</div>
                          <div className={styles.kpiValue}>
                            Q = {het.qBetween.toFixed(2)} (I² = {(het.i2Between * 100).toFixed(0)}%)
                          </div>
                          <div className={styles.kpiSub}>
                            df = {het.dfBetween} · p = {het.pBetween !== null ? formatPShort(het.pBetween, het.pBetween === 0) : "—"}
                          </div>
                        </div>
                        <div className={styles.kpiCard}>
                          <div className={styles.kpiLabel}>
                            EAF-vs-β Variance Share ({het.scale === "log_odds" ? "log-odds scale" : "trait scale"})
                          </div>
                          <div className={styles.kpiValue}>
                            {het.eafVsBeta
                              ? `${Math.round(het.eafVsBeta.eafDispersionShare * 100)}% EAF · ${Math.round(het.eafVsBeta.betaDispersionShare * 100)}% β`
                              : "—"}
                          </div>
                          <div className={styles.kpiSub}>
                            {het.eafVsBeta?.h2FoldRatio !== null && het.eafVsBeta?.h2FoldRatio !== undefined
                              ? `${het.eafVsBeta.h2FoldRatio.toFixed(1)}× variance fold range across ${het.eafVsBeta.cohortCount} cohorts`
                              : "Requires aligned EAF in ≥2 MIS cohorts"}
                          </div>
                        </div>
                      </div>
                      {het.mis.excludedForOverlap.length > 0 ? (
                        <p className="mt-2 text-[11px] text-muted-foreground">
                          Excluded from MIS to guarantee zero participant overlap:{" "}
                          {het.mis.excludedForOverlap
                            .map((ex) => `${ex.shortName} (${ex.reason})`)
                            .join("; ")}
                          .
                        </p>
                      ) : null}
                    </div>
                  ))}
                </div>
              </section>
            ) : null}

            {/* Live 500 kb Cross-Build Colocalization & Credible-Set Narrowing */}
            {model.rows.length >= 2 ? <GlobalColocPanel rows={model.rows} /> : null}

            {/* Unmatched trait cohorts + non-ready cohorts status tray */}
            {model.unmatchedTraitCohorts.length > 0 || nonPlottedCohorts.length > 0 ? (
              <section className={styles.trayCard} aria-label="Other biobanks status">
                <h2 className={styles.trayHeading}>
                  Other biobanks ({model.unmatchedTraitCohorts.length + nonPlottedCohorts.length})
                </h2>
                <div className={styles.trayGrid}>
                  {model.unmatchedTraitCohorts.map(({ cohort, totalAssociations }) => (
                    <div key={`unmatched-${cohort.datasetId}`} className={styles.trayItem}>
                      <div className={styles.trayItemTop}>
                        <Link
                          href={cohort.variant?.variantHref ?? cohort.homeHref}
                          prefetch={false}
                          className="font-semibold text-foreground hover:text-[#584199] hover:underline"
                        >
                          {cohort.shortName}
                        </Link>
                        <span className={cohort.genomeBuild === "GRCh37" ? styles.buildTag37 : styles.buildTag38}>
                          {cohort.genomeBuild ?? "?"}
                        </span>
                      </div>
                      <p className="text-muted-foreground">
                        Variant found ({totalAssociations.toLocaleString("en-US")} traits), but none matched &ldquo;{filters.traitFilter}&rdquo;.
                      </p>
                    </div>
                  ))}

                  {nonPlottedCohorts.map((cohort) => (
                    <div key={cohort.datasetId} className={styles.trayItem}>
                      <div className={styles.trayItemTop}>
                        <Link
                          href={cohort.homeHref}
                          prefetch={false}
                          className="font-semibold text-foreground hover:text-[#584199] hover:underline"
                        >
                          {cohort.shortName}
                        </Link>
                        <span className={cohort.genomeBuild === "GRCh37" ? styles.buildTag37 : styles.buildTag38}>
                          {cohort.genomeBuild ?? "?"}
                        </span>
                      </div>

                      {cohort.status === "pending" ? (
                        <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                          <LoaderCircle size={12} className="motion-safe:animate-spin" aria-hidden="true" />
                          Querying live API…
                        </span>
                      ) : cohort.status === "not_found" ? (
                        <span className="text-muted-foreground">Variant not present in this biobank.</span>
                      ) : cohort.status === "build_mismatch" ? (
                        <span className="text-amber-800">{cohort.message}</span>
                      ) : cohort.status === "no_data" ? (
                        <span className="text-muted-foreground">No local release configured.</span>
                      ) : (
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-amber-800">
                            {cohort.status === "slow"
                              ? "Timed out waiting for portal."
                              : cohort.status === "invalid"
                                ? "Unexpected upstream response."
                                : "Portal temporarily unavailable."}
                          </span>
                          <button
                            type="button"
                            disabled={retryingIds.has(cohort.datasetId)}
                            onClick={() => void retryCohort(cohort.datasetId)}
                            className={styles.retryBtn}
                          >
                            <span className="inline-flex items-center gap-1">
                              <RefreshCw size={11} aria-hidden="true" />
                              {retryingIds.has(cohort.datasetId) ? "Retrying…" : "Retry"}
                            </span>
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </section>
            ) : null}

            {/* Provenance footer */}
            <div role="note" className={styles.footerProvenance}>
              <span>
                {snapshotId ? (
                  <>
                    Snapshot <code className="font-mono text-foreground">{snapshotId}</code>
                  </>
                ) : (
                  "Live federated query"
                )}
                {localReleaseId ? (
                  <>
                    {" "}· Local release <code className="font-mono text-foreground">{localReleaseId}</code>
                  </>
                ) : null}
                {sources.length > 0 ? ` · ${sources.length} source receipts` : null}
                {queriedAt ? ` · Queried ${queriedAt}` : null}
              </span>
              <span>
                No participant-level data leaves any portal; no pooled meta-analysis is fabricated across cohorts.
              </span>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
