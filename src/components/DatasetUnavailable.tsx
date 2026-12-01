"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { ArrowUpRight, LoaderCircle, RefreshCw, Unplug } from "lucide-react";
import { datasetHref, type Dataset } from "@/lib/datasets";
import { focusRing } from "@/lib/utils";
import { DatasetLoadStatus } from "./DatasetLoadStatus";
import { DatasetSelector } from "./DatasetSelector";

export function DatasetUnavailable({ dataset, message, invalid, checkedAt }: {
  dataset: Dataset;
  message: string;
  invalid: boolean;
  checkedAt: number;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [attempted, setAttempted] = useState(false);
  return (
    <div className="app-container py-10 sm:py-14">
      <DatasetLoadStatus datasetId={dataset.id} failed checkedAt={checkedAt} />
      <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">{dataset.name}</h1>
      <p className="mt-3 max-w-3xl text-sm leading-relaxed text-muted-foreground">{dataset.description}</p>

      <section aria-label="Dataset recovery" className="mt-8 overflow-hidden rounded-md border border-border bg-white">
        <div className="grid md:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
          <div className="p-6 sm:p-8">
            <div role="alert">
              <span className="inline-flex items-center gap-1.5 rounded-md bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-800">
                <Unplug size={13} aria-hidden="true" /> {invalid ? "Source data issue" : "Source unavailable"}
              </span>
              <h2 className="mt-4 text-xl font-semibold">{invalid ? "We couldn’t read this study’s results" : "We couldn’t load this study’s results"}</h2>
              <p className="mt-3 max-w-xl text-sm leading-relaxed text-muted-foreground">
                {invalid
                  ? "The study’s data source returned a format we couldn’t read. Try again, or choose another dataset to keep exploring."
                  : "The study’s data source may be offline or unreachable. Try again, or choose another dataset to keep exploring."}
              </p>
              <p className="mt-2 text-sm text-muted-foreground">Study details are still available.</p>
            </div>
            <div className="mt-6 flex flex-wrap items-center gap-x-5 gap-y-3">
              <button
                type="button"
                disabled={pending}
                onClick={() => {
                  setAttempted(true);
                  startTransition(() => router.refresh());
                }}
                className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-md bg-[#584199] px-4 text-sm font-semibold text-white hover:bg-[#463479] disabled:cursor-wait disabled:opacity-70 ${focusRing}`}
              >
                {pending ? <LoaderCircle size={15} aria-hidden="true" className="motion-safe:animate-spin" /> : <RefreshCw size={15} aria-hidden="true" />}
                {pending ? "Trying again…" : "Try again"}
              </button>
              <Link href={datasetHref(dataset, "about")} prefetch={false} className={`inline-flex min-h-11 items-center text-sm font-semibold text-[#584199] hover:underline ${focusRing}`}>View study details</Link>
            </div>
            <p role="status" className="mt-3 text-sm text-muted-foreground">
              {pending ? "Reconnecting to the study’s data source…" : attempted ? "Still unable to load this view. You can retry or choose another dataset." : null}
            </p>
          </div>

          <div className="border-t border-border bg-muted/30 p-6 sm:p-8 md:border-l md:border-t-0">
            <h2 className="text-base font-semibold">Continue with another dataset</h2>
            <p className="mb-4 mt-2 text-sm leading-relaxed text-muted-foreground">Each study uses its own data source. Switching opens the selected study’s home page.</p>
            <DatasetSelector recovery />
            <p className="mt-3 text-xs leading-relaxed text-muted-foreground">Availability is checked live when you open a study.</p>
          </div>
        </div>

        <details className="border-t border-border px-6 py-4 text-xs text-muted-foreground sm:px-8">
          <summary className={`w-fit cursor-pointer rounded py-1 font-medium ${focusRing}`}>Connection details</summary>
          <p className="mt-3 leading-relaxed">{message}</p>
          <a href={dataset.url} target="_blank" rel="noopener noreferrer" className={`mt-2 inline-flex min-h-11 items-center gap-1 break-all text-[#584199] hover:underline ${focusRing}`}>
            Open study website <ArrowUpRight size={13} aria-hidden="true" /><span className="sr-only"> (opens in a new tab)</span>
          </a>
        </details>
      </section>
    </div>
  );
}
