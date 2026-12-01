"use client";

import { useId, useRef, useState, useTransition, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, LoaderCircle, Search, X } from "lucide-react";
import { ALL_DATASETS_PATH } from "@/lib/datasets";
import { globalSearchHref, MAX_QUERY_LENGTH, searchQuery, searchQueryError } from "./query";
import styles from "./global-search.module.css";

/** A changed URL query resets the draft, including on browser back/forward. */
export function GlobalSearchBox({ initialQuery, initialError = null }: { initialQuery: string; initialError?: string | null }) {
  return <SearchForm key={`${initialQuery}\0${initialError ?? ""}`} initialQuery={initialQuery} initialError={initialError} />;
}

/** Search on explicit submission only: typing must not fan out requests to every study. */
function SearchForm({ initialQuery, initialError }: { initialQuery: string; initialError: string | null }) {
  const router = useRouter();
  const [query, setQuery] = useState(initialQuery);
  const [error, setError] = useState<string | null>(initialError);
  const [pending, startTransition] = useTransition();
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const errorId = `${inputId}-error`;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const parsed = searchQuery(query);
    if ("problem" in parsed && parsed.problem !== "empty") {
      setError(searchQueryError(parsed.problem));
      inputRef.current?.focus();
      return;
    }
    setError(null);
    const text = "text" in parsed ? parsed.text : "";
    const href = text ? globalSearchHref(text) : ALL_DATASETS_PATH;
    startTransition(() => {
      if (text === initialQuery.trim()) router.refresh();
      else router.push(href, { scroll: false });
    });
  }

  return (
    <form action={ALL_DATASETS_PATH} method="get" role="search" aria-label="Search all datasets" onSubmit={submit}>
      <label htmlFor={inputId} className="sr-only">Search by phenotype, gene, rsID or variant</label>
      <div className={styles.searchField}>
        <Search size={21} strokeWidth={1.6} className={styles.searchIcon} aria-hidden="true" />
        <input
          id={inputId}
          ref={inputRef}
          type="search"
          name="q"
          value={query}
          onChange={(event) => { setQuery(event.target.value); setError(null); }}
          placeholder="Phenotype, gene, rsID or variant…"
          autoComplete="off"
          spellCheck={false}
          maxLength={MAX_QUERY_LENGTH}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          className={styles.searchInput}
        />
        {query ? (
          <button type="button" className={styles.clearButton} aria-label="Clear query" onClick={() => {
            setQuery("");
            setError(null);
            inputRef.current?.focus();
          }}>
            <X size={16} aria-hidden="true" />
          </button>
        ) : null}
        <button
          type="submit"
          className={styles.submitButton}
          disabled={pending}
          aria-label={pending ? "Searching…" : "Search datasets"}
        >
          <span className={styles.submitLabel}>{pending ? "Searching…" : "Search datasets"}</span>
          {pending
            ? <LoaderCircle size={16} className="motion-safe:animate-spin" aria-hidden="true" />
            : <ArrowRight size={16} strokeWidth={1.6} aria-hidden="true" />}
        </button>
      </div>
      {error ? <p id={errorId} className={styles.error} role="alert">{error}</p> : null}
    </form>
  );
}
