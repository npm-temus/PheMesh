"use client";

import { LoaderCircle } from "lucide-react";
import { useDataset } from "./DatasetProvider";

export function DatasetLoading() {
  const dataset = useDataset();
  return (
    <div role="status" className="app-container py-10 sm:py-14">
      <p className="text-sm font-medium text-muted-foreground">{dataset.name}</p>
      <h1 className="mt-3 flex items-center gap-3 text-2xl font-bold">
        <LoaderCircle size={22} aria-hidden="true" className="shrink-0 text-[#584199] motion-safe:animate-spin" />
        Loading study data…
      </h1>
      <p className="mt-3 max-w-xl text-sm leading-relaxed text-muted-foreground">Connecting to this study’s data source. You can choose another dataset above while you wait.</p>
    </div>
  );
}
