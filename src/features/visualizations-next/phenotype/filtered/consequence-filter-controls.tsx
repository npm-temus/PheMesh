"use client";

import { useId } from "react";
import { CONSEQUENCE_CATEGORY_LABELS, type ConsequenceCategory } from "@/lib/consequences";

export function ConsequenceFilterControls({ category, available, apply, pending = false }: {
  category: ConsequenceCategory;
  available: boolean;
  apply: (category: ConsequenceCategory) => void;
  pending?: boolean;
}) {
  const id = useId();
  const description = `${id}-help${available ? "" : ` ${id}-unavailable`}`;
  return (
    <fieldset disabled={pending} aria-busy={pending} aria-describedby={description} className="min-w-0">
      <legend className="sr-only">Consequence</legend>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span aria-hidden="true" className="text-xs font-medium">Consequence</span>
        <div className="flex max-w-full flex-wrap rounded-md border border-input">
          {(["all", "lof", "nonsyn"] as const).map((value) => (
            <label key={value} className="min-w-0 [&+label]:border-l [&+label]:border-input">
              <input type="radio" name={id} value={value} checked={category === value}
                disabled={!available && value !== "all"} className="peer sr-only"
                onChange={() => apply(value)} />
              <span className="flex h-9 cursor-pointer items-center justify-center whitespace-nowrap px-3 text-xs peer-checked:bg-primary peer-checked:text-primary-foreground peer-focus-visible:outline-2 peer-focus-visible:outline-transparent peer-focus-visible:ring-2 peer-focus-visible:ring-inset peer-focus-visible:ring-ring peer-disabled:cursor-not-allowed peer-disabled:opacity-50 max-md:h-11">
                {CONSEQUENCE_CATEGORY_LABELS[value]}
              </span>
            </label>
          ))}
        </div>
      </div>
      <p id={`${id}-help`} className="sr-only">Non-synonymous includes high-impact / pLoF and protein-altering consequences. All includes variants without annotations.</p>
      {!available ? <p id={id + "-unavailable"} className="mt-1 text-xs text-muted-foreground">Consequence annotations unavailable</p> : null}
    </fieldset>
  );
}
