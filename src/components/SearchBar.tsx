"use client";

import { useDatasetFetch } from "@/lib/dataset-client";
import { useDataset } from "@/components/DatasetProvider";

import { useState, useEffect, useRef, useCallback, useId } from "react";
import { ArrowRight } from "lucide-react";
import { useDatasetRouter as useRouter } from "@/lib/dataset-router";
import { safeNextPath } from "@/lib/safe-next-path";
import { isSuggestionKind, type SuggestionKind, type WireSuggestion } from "@/lib/search-kinds";
import { canonicalVariantId, parseDecodedVariantId } from "@/lib/variants";
import { focusRing } from "@/lib/utils";
import { Badge, type BadgeProps } from "./ui/Badge";
import { LoadingSpinner } from "./ui/LoadingSpinner";

/** The phenotype list's own text search, which matches a domain and a phenotype's name word by word. */
const phenotypeSearch = (text: string) => `/phenotypes?${new URLSearchParams({ q: text }).toString()}`;

/**
 * Everything the box knows about a kind of row: how it is badged, and where a row of it goes
 * when the server named no destination. A kind added to the list has to be added here too,
 * or this does not type-check.
 */
const KIND: Record<
  SuggestionKind,
  { label: string; badge: BadgeProps["variant"]; path: (row: WireSuggestion) => string }
> = {
  trait: { label: "Phenotype", badge: "categorical", path: (row) => `/pheno/${encodeURIComponent(row.value)}` },
  gene: { label: "Gene", badge: "log", path: (row) => `/gene/${encodeURIComponent(row.value)}` },
  variant: { label: "Variant", badge: "binary", path: (row) => `/variant/${encodeURIComponent(row.value)}` },
  // A domain and a locus name their own destination; one the server did not give (or gave and
  // was refused) falls back to the phenotype list's text search for the row's name.
  domain: { label: "Domain", badge: "domain", path: (row) => phenotypeSearch(row.label) },
  locus: { label: "Locus", badge: "continuous", path: (row) => phenotypeSearch(row.label) },
};

type SuggestionScope = SuggestionKind | "all";

/**
 * The row with its `href` kept only if it is a destination this app will follow. A server-supplied
 * `href` goes to `router.push`, which runs whatever it is given (Next's own docs warn about
 * `javascript:`), and a bare `startsWith("/")` lets `/\evil.com` through, so it is vetted ONCE, as the
 * response becomes rows, by `safeNextPath`, which answers "/" for anything that could
 * leave the origin. No suggestion points at the home page, so "/" here means "refused". From then on an
 * `href` on a row means "safe to push".
 */
function withSafeHref(row: WireSuggestion): WireSuggestion {
  const { href, ...rest } = row;
  if (href === undefined) return row;
  const path = safeNextPath(href);
  return path === "/" ? rest : { ...rest, href: path };
}

/**
 * The row Enter opens when nothing is highlighted: an exact gene or variant,
 * the strongest phenotype of a locus, or a domain typed in full. Prefix matches
 * still need an explicit choice.
 */
function jumpRow(rows: readonly WireSuggestion[], text: string): WireSuggestion | undefined {
  const typed = text.toLowerCase();
  const isRsid = /^rs\d+$/i.test(typed);
  const exact = rows.find((row) => {
    if (row.type !== "gene" && row.type !== "variant") return false;
    if (row.value.toLowerCase() === typed || row.label.toLowerCase() === typed) return true;
    return (
      row.type === "variant" &&
      isRsid &&
      row.label.toLowerCase().split(/[^a-z0-9]+/).includes(typed)
    );
  });
  return exact ?? rows.find((row) =>
    row.href !== undefined &&
    (row.type === "locus" || (row.type === "domain" && row.label.toLowerCase() === typed)),
  );
}

function suggestionHref(row: WireSuggestion): string {
  return row.href ?? KIND[row.type].path(row);
}

interface SearchBarProps {
  placeholder?: string;
  className?: string;
  /** When provided, Enter (with no highlighted suggestion) calls this instead of navigating. */
  onSearch?: (query: string) => void;
  /** Limits autocomplete suggestions while keeping unified search as the default. */
  suggestionScope?: SuggestionScope;
  /** Catalogs with a distinct model use text filtering without additive detail suggestions. */
  suggestionsEnabled?: boolean;
  initialQuery?: string;
  /** `hero` is the borderless-on-purple style used by the landing page banner. */
  variant?: "default" | "hero";
}

/**
 * `default` carries exactly the utilities the input had before the variant
 * existed (the shared `border` now sits in the base string): `ListControls` on
 * /phenotypes renders it, so it must not drift.
 */
const INPUT_VARIANT = {
  default:
    "rounded-md border-[#d8dce3] py-2.5 pl-10 pr-9 text-[14px] shadow-[0_1px_2px_rgba(16,24,40,0.03)] focus:border-[#584199] focus:ring-2 focus:ring-[#584199]/20",
  hero: "py-4 pl-12 sm:pl-14 rounded-md border-transparent text-[16px] sm:text-[17px] shadow-[0_6px_20px_-6px_rgba(24,14,56,0.28)] focus:border-white focus:ring-white focus:shadow-[0_8px_24px_-6px_rgba(24,14,56,0.34)] focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-[#584199]",
} as const;

const ICON_VARIANT = {
  default: "left-3.5 text-muted-foreground h-[18px] w-[18px]",
  hero: "left-4 sm:left-5 text-[#6b6578] w-[21px] h-[21px]",
} as const;

export default function SearchBar({
  placeholder: requestedPlaceholder,
  className = "",
  onSearch,
  suggestionScope = "all",
  suggestionsEnabled = true,
  initialQuery = "",
  variant = "default",
}: SearchBarProps) {
  const router = useRouter();
  const dataset = useDataset();
  const datasetFetch = useDatasetFetch();
  const placeholder = requestedPlaceholder ?? (dataset.source === "public" ? "Search phenotypes, genes, or variants…" : "Search phenotypes, domains, genes, variants, or loci…");
  const [query, setQuery] = useState(initialQuery);
  const [suggestions, setSuggestions] = useState<WireSuggestion[]>([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(-1);
  const [isLoading, setIsLoading] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const suggestionsRef = useRef<HTMLDivElement>(null);
  const suggestionCacheRef = useRef(new Map<string, WireSuggestion[]>());
  const inFlightRef = useRef<{ key: string; signal: AbortSignal } | null>(null);
  const keyboardNavRef = useRef(false);
  const inputId = useId();
  const listboxId = `${inputId}-suggestions`;

  /*
   * Enter pressed before its rows have arrived. The text it is waiting on is
   * held in a ref so that `fetchSuggestions` -- which already owns the debounce, the cache
   * and the abort -- can finish the job when that very text settles: typing again, or
   * leaving the page, aborts the fetch and so cancels the navigation, and a second Enter
   * cannot push twice. `enterCount` only exists to re-run the debounce effect at once
   * when no identical fetch is already in flight.
   */
  const pendingEnterRef = useRef<string | null>(null);
  const [pendingEnterText, setPendingEnterText] = useState<string | null>(null);
  const [enterCount, setEnterCount] = useState(0);
  const routerRef = useRef(router);
  useEffect(() => {
    routerRef.current = router;
  });
  useEffect(() => {
    pendingEnterRef.current = null;
    inFlightRef.current = null;
  }, [initialQuery, dataset.id, suggestionScope, suggestionsEnabled]);

  const setPendingEnter = useCallback((text: string | null) => {
    pendingEnterRef.current = text;
    setPendingEnterText(text);
  }, []);

  const settleEnter = useCallback((text: string, rows: WireSuggestion[]) => {
    if (pendingEnterRef.current !== text) return;
    setPendingEnter(null);
    const row = jumpRow(rows, text);
    routerRef.current.push(row ? suggestionHref(row) : phenotypeSearch(text));
  }, [setPendingEnter]);

  // Reset rows before committing a changed search context, so an old dataset's
  // fully scoped destination can never remain clickable during the debounce.
  const [previousSearch, setPreviousSearch] = useState({ initialQuery, datasetId: dataset.id, suggestionScope, suggestionsEnabled });
  if (initialQuery !== previousSearch.initialQuery || dataset.id !== previousSearch.datasetId || suggestionScope !== previousSearch.suggestionScope || suggestionsEnabled !== previousSearch.suggestionsEnabled) {
    setPreviousSearch({ initialQuery, datasetId: dataset.id, suggestionScope, suggestionsEnabled });
    if (initialQuery !== previousSearch.initialQuery) setQuery(initialQuery);
    setSuggestions([]);
    setShowSuggestions(false);
    setSelectedIndex(-1);
    setIsLoading(false);
    setPendingEnterText(null);
  }

  // Fetch autocomplete suggestions, optionally scoped for browse pages.
  // Staleness is handled entirely by the signal: the effect cleanup aborts the
  // previous controller before the next debounce fires, so an aborted signal is
  // exactly the "a newer query has superseded this one" condition.
  const fetchSuggestions = useCallback(
    async (searchQuery: string, signal: AbortSignal) => {
      const text = searchQuery.trim();
      if (!suggestionsEnabled || text.length < 2) {
        setSuggestions([]);
        setIsLoading(false);
        return;
      }

      const cacheKey = `${dataset.id}:${suggestionScope}:${text}`;
      const cached = suggestionCacheRef.current.get(cacheKey);
      if (cached) {
        setSuggestions(cached);
        setIsLoading(false);
        settleEnter(text, cached);
        return;
      }

      inFlightRef.current = { key: cacheKey, signal };
      setIsLoading(true);
      try {
        const params = new URLSearchParams({ q: searchQuery });
        if (suggestionScope !== "all") params.set("scope", suggestionScope);
        const response = await datasetFetch(
          `/api/search/autocomplete?${params.toString()}`,
          { signal },
        );
        if (!response.ok)
          throw new Error(`Autocomplete failed (${response.status})`);
        const data = await response.json();
        // Superseded between the body arriving and this line: neither show it nor act on it.
        if (signal.aborted) return;

        const rawRows: unknown[] = Array.isArray(data?.suggestions) ? data.suggestions : [];
        const next = rawRows
          .filter(
            (row): row is WireSuggestion =>
              typeof row === "object" &&
              row !== null &&
              typeof (row as { type?: unknown }).type === "string" &&
              isSuggestionKind((row as { type: string }).type) &&
              typeof (row as { value?: unknown }).value === "string" &&
              typeof (row as { label?: unknown }).label === "string",
          )
          .map(withSafeHref);
        const cache = suggestionCacheRef.current;
        cache.set(cacheKey, next);
        if (cache.size > 40) cache.delete(cache.keys().next().value as string);
        setSuggestions(next);
        settleEnter(text, next);
      } catch (error) {
        if (signal.aborted) return;
        console.error("Error fetching suggestions:", error);
        setSuggestions([]);
        settleEnter(text, []);
      } finally {
        if (inFlightRef.current?.signal === signal) inFlightRef.current = null;
        if (!signal.aborted) setIsLoading(false);
      }
    },
    [dataset.id, datasetFetch, suggestionScope, suggestionsEnabled, settleEnter],
  );

  const trimmedQuery = query.trim();
  const shouldFetch =
    suggestionsEnabled &&
    trimmedQuery.length >= 2 &&
    (showSuggestions || pendingEnterText === trimmedQuery);

  // Debounced search — only runs when the dropdown is open or Enter is waiting on a lookup,
  // avoiding wasted mount fetches when `initialQuery` is prefilled and the dropdown is closed.
  useEffect(() => {
    if (!shouldFetch) return;
    const controller = new AbortController();
    // Enter is waiting on exactly this text: do not make it wait out the debounce as well.
    const waiting = pendingEnterRef.current === query.trim();
    const timer = setTimeout(() => {
      fetchSuggestions(query, controller.signal);
    }, waiting ? 0 : 200);

    return () => {
      clearTimeout(timer);
      controller.abort();
      if (inFlightRef.current?.signal === controller.signal) inFlightRef.current = null;
    };
  }, [query, fetchSuggestions, shouldFetch, enterCount]);

  // Close suggestions on outside click
  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setPendingEnter(null);
        setShowSuggestions(false);
        setSelectedIndex(-1);
        setIsLoading(false);
      }
    }

    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [setPendingEnter]);

  // Press Ctrl+K / ⌘K outside form inputs to focus the hero search bar (modifier shortcut, WCAG 2.1.4 safe).
  useEffect(() => {
    if (variant !== "hero") return;
    function handleGlobalKeyDown(event: KeyboardEvent) {
      if (
        event.key.toLowerCase() !== "k" ||
        (!event.metaKey && !event.ctrlKey) ||
        event.altKey ||
        event.defaultPrevented
      ) {
        return;
      }
      const target = event.target;
      if (target instanceof HTMLElement) {
        const tag = target.tagName;
        if (
          tag === "INPUT" ||
          tag === "TEXTAREA" ||
          tag === "SELECT" ||
          target.isContentEditable
        ) {
          return;
        }
      }
      event.preventDefault();
      inputRef.current?.focus();
    }

    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, [variant]);

  const handleContainerBlur = (e: React.FocusEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      setShowSuggestions(false);
      setSelectedIndex(-1);
      if (pendingEnterRef.current === null) setIsLoading(false);
    }
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const nextQuery = e.target.value;
    // Typing on cancels an Enter that was still waiting for its rows.
    setPendingEnter(null);
    setQuery(nextQuery);
    // Never leave results for the previous text visible/clickable while the new
    // debounced request is pending.
    setSuggestions([]);
    if (nextQuery.trim().length < 2) setIsLoading(false);
    setShowSuggestions(suggestionsEnabled);
    setSelectedIndex(-1);
  };

  const navigateToSuggestion = (suggestion: WireSuggestion) => {
    setPendingEnter(null);
    setShowSuggestions(false);
    setSelectedIndex(-1);
    // A row that carries its own destination (a domain, a locus) leaves what was typed
    // alone: its label is a phenotype or domain name, and searching that again is a
    // different question from the one that was asked.
    if (suggestion.href === undefined) setQuery(suggestion.label);
    router.push(suggestionHref(suggestion));
  };

  const handleSearch = () => {
    setPendingEnter(null);
    setShowSuggestions(false);
    setSelectedIndex(-1);
    if (onSearch) {
      onSearch(query);
      return;
    }
    const text = query.trim();
    if (!suggestionsEnabled) {
      router.push(phenotypeSearch(text));
      return;
    }
    // A full variant id needs no lookup, and is not a position, whatever its separators.
    const parsed = parseDecodedVariantId(text);
    if (parsed) {
      router.push(`/variant/${encodeURIComponent(canonicalVariantId(parsed))}`);
      return;
    }
    // Use only rows loaded for this dataset, scope and text, including an empty
    // successful response. This also avoids repeating a completed lookup.
    const cacheKey = `${dataset.id}:${suggestionScope}:${text}`;
    const cached = suggestionCacheRef.current.get(cacheKey);
    if (cached !== undefined) {
      const row = jumpRow(cached, text);
      router.push(row ? suggestionHref(row) : phenotypeSearch(text));
      return;
    }
    // Enter can arrive inside the debounce or while a request is pending. An
    // exact gene or rsID needs its lookup before choosing a destination.
    if (text.length >= 2) {
      setPendingEnter(text);
      // Avoid aborting and restarting an identical request that is already in flight.
      if (inFlightRef.current?.key === cacheKey && !inFlightRef.current.signal.aborted) {
        return;
      }
      setEnterCount((count) => count + 1);
      return;
    }
    router.push(phenotypeSearch(text));
  };

  const handleClear = () => {
    setPendingEnter(null);
    setQuery("");
    setSuggestions([]);
    setShowSuggestions(false);
    setSelectedIndex(-1);
    setIsLoading(false);
    onSearch?.("");
    inputRef.current?.focus();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      if (showSuggestions || isLoading || pendingEnterRef.current !== null) {
        e.preventDefault();
      }
      keyboardNavRef.current = false;
      setPendingEnter(null);
      setShowSuggestions(false);
      setSelectedIndex(-1);
      setIsLoading(false);
      return;
    }

    if (!showSuggestions || suggestions.length === 0) {
      if (e.key === "ArrowDown" && suggestionsEnabled && query.trim().length >= 2) {
        e.preventDefault();
        setShowSuggestions(true);
        if (suggestions.length > 0) {
          keyboardNavRef.current = true;
          setSelectedIndex(0);
        }
        return;
      }
      if (e.key === "Enter") {
        handleSearch();
      }
      return;
    }

    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        keyboardNavRef.current = true;
        setSelectedIndex((prev) =>
          prev < suggestions.length - 1 ? prev + 1 : prev,
        );
        break;
      case "ArrowUp":
        e.preventDefault();
        keyboardNavRef.current = true;
        setSelectedIndex((prev) => (prev > 0 ? prev - 1 : -1));
        break;
      case "Enter":
        e.preventDefault();
        if (selectedIndex >= 0 && selectedIndex < suggestions.length) {
          navigateToSuggestion(suggestions[selectedIndex]);
        } else {
          handleSearch();
        }
        break;
    }
  };

  const listboxOpen = suggestionsEnabled && showSuggestions && suggestions.length > 0;

  useEffect(() => {
    if (!listboxOpen || selectedIndex < 0 || !keyboardNavRef.current) return;
    const option = suggestionsRef.current?.children[selectedIndex] as HTMLElement | undefined;
    option?.scrollIntoView?.({ block: "nearest" });
  }, [listboxOpen, selectedIndex]);

  return (
    <div ref={containerRef} onBlur={handleContainerBlur} className={`relative ${className}`}>
      <div className="relative">
        <label htmlFor={inputId} className="sr-only">
          {placeholder}
        </label>
        <input
          id={inputId}
          ref={inputRef}
          type={suggestionsEnabled ? "text" : "search"}
          role={suggestionsEnabled ? "combobox" : "searchbox"}
          aria-autocomplete={suggestionsEnabled ? "list" : undefined}
          aria-haspopup={suggestionsEnabled ? "listbox" : undefined}
          aria-expanded={suggestionsEnabled ? listboxOpen : undefined}
          aria-controls={listboxOpen ? listboxId : undefined}
          aria-activedescendant={
            listboxOpen && selectedIndex >= 0
              ? `${listboxId}-option-${selectedIndex}`
              : undefined
          }
          aria-keyshortcuts={variant === "hero" ? "Control+K Meta+K" : undefined}
          value={query}
          onChange={handleInputChange}
          onKeyDown={handleKeyDown}
          onFocus={() => suggestionsEnabled && query.trim().length >= 2 && setShowSuggestions(true)}
          placeholder={placeholder}
          className={`
            w-full
            bg-white text-foreground
            border
            placeholder:text-muted-foreground
            transition-hand
            focus-visible:outline-2 focus-visible:outline-transparent
            [&::-webkit-search-cancel-button]:appearance-none
            ${INPUT_VARIANT[variant]}
            ${variant === "hero" ? (trimmedQuery.length > 0 ? "pr-28" : isLoading ? "pr-14" : "pr-5 sm:pr-20") : isLoading && query.length > 0 ? "pr-14" : ""}
          `}
        />
        {/* Search icon */}
        <svg
          aria-hidden="true"
          focusable="false"
          className={`pointer-events-none absolute top-1/2 transform -translate-y-1/2 ${ICON_VARIANT[variant]}`}
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
          strokeWidth={variant === "default" ? 2 : 2.5}
        >
          <path
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
          />
        </svg>
        {variant === "hero" ? (
          isLoading ? (
            <div className="absolute right-5 top-1/2 transform -translate-y-1/2">
              <LoadingSpinner size="sm" />
            </div>
          ) : trimmedQuery.length > 0 ? (
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={handleSearch}
              className="absolute right-2.5 top-1/2 inline-flex -translate-y-1/2 items-center gap-1 rounded-md bg-[#584199] px-3.5 py-2 text-[13px] font-semibold text-white transition-colors hover:bg-[#493582] focus-visible:outline-2 focus-visible:outline-transparent focus-visible:ring-2 focus-visible:ring-[#584199] focus-visible:ring-offset-1"
            >
              <span>Search</span>
              <ArrowRight size={14} strokeWidth={2.2} aria-hidden="true" focusable="false" />
            </button>
          ) : (
            <kbd
              aria-hidden="true"
              title="Press Ctrl+K or ⌘K to focus search"
              className="pointer-events-none absolute right-3.5 top-1/2 hidden -translate-y-1/2 select-none items-center justify-center rounded-md border border-[#d8d4e3] bg-[#f7f5fb] px-2 py-0.5 font-mono text-[11.5px] font-medium text-[#5e5473] shadow-[0_1px_0_rgba(24,14,56,0.06)] sm:inline-flex"
            >
              Ctrl+K
            </kbd>
          )
        ) : (
          <>
            {isLoading && (
              <div
                className={`absolute top-1/2 -translate-y-1/2 ${
                  query.length > 0 ? "right-9" : "right-3.5"
                }`}
              >
                <LoadingSpinner size="sm" />
              </div>
            )}
            {query.length > 0 && (
              <button
                type="button"
                onClick={handleClear}
                aria-label="Clear search"
                className={`absolute right-2.5 top-1/2 -translate-y-1/2 inline-flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-[#f1edf8] hover:text-[#584199] ${focusRing}`}
              >
                <svg
                  aria-hidden="true"
                  focusable="false"
                  className="h-3.5 w-3.5"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                >
                  <path d="M4 4l8 8M12 4l-8 8" />
                </svg>
              </button>
            )}
          </>
        )}
        <span role="status" aria-live="polite" className="sr-only">
          {isLoading
            ? "Loading suggestions"
            : listboxOpen
              ? `${suggestions.length} suggestions available`
              : ""}
        </span>
      </div>

      {/* Suggestions dropdown */}
      {listboxOpen && (
        <div
          id={listboxId}
          ref={suggestionsRef}
          role="listbox"
          aria-label="Search suggestions"
          onMouseDown={(e) => e.preventDefault()}
          className={`
            absolute z-100 w-full mt-2
            bg-white overflow-hidden rounded-md
            border
            max-h-80 overflow-y-auto
            text-left
            ${variant === "hero" ? "border-[#dcd9e4] shadow-[0_16px_40px_-10px_rgba(24,14,56,0.22)]" : "border-[#e2e4e8] shadow-md"}
          `}
        >
          {suggestions.map((suggestion, index) => (
            <button
              key={`${suggestion.type}-${suggestion.value}-${index}`}
              type="button"
              tabIndex={-1}
              id={`${listboxId}-option-${index}`}
              role="option"
              aria-selected={index === selectedIndex}
              onMouseEnter={() => {
                keyboardNavRef.current = false;
                setSelectedIndex(index);
              }}
              onClick={() => navigateToSuggestion(suggestion)}
              className={`
                w-full text-left
                border-b border-solid border-border/50 last:border-0
                transition-hand-fast
                ${variant === "hero" ? "px-5 py-3" : "px-4 py-2.5"}
                ${variant === "hero" ? (index === selectedIndex ? "bg-muted" : "hover:bg-muted/50") : (index === selectedIndex ? "bg-[#f9f8fc]" : "hover:bg-[#f9f8fc]")}
              `}
            >
              <div className="flex items-center justify-between gap-3">
                <span className={`font-heading font-bold truncate ${variant === "hero" ? "text-accent-secondary" : "text-[#584199]"}`}>
                  {suggestion.label}
                </span>
                <Badge
                  variant={KIND[suggestion.type].badge}
                  className="flex-shrink-0"
                >
                  {KIND[suggestion.type].label}
                </Badge>
              </div>
              {suggestion.sublabel && (
                // Two lines, not one: a locus row's sublabel starts with its window, and the
                // p-value and gene after it are worth a second line more than an ellipsis.
                <div className="text-sm text-muted-foreground line-clamp-2 mt-1">
                  {suggestion.sublabel}
                </div>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
