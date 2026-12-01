"use client";

import { useCallback, useId, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { useDatasetRouter as useRouter } from "@/lib/dataset-router";
import { Checkbox } from "@/components/ui/Checkbox";
import { cn, focusRing } from "@/lib/utils";

export interface FacetOption {
  value: string;
  label: string;
  count?: number;
}

export type Facet =
  | { kind: "toggle"; param: string; label: string; description?: string }
  | { kind: "multi"; param: string; title: string; options: FacetOption[] };

/**
 * URL-driven faceted filter sidebar (mirrors the phenome browser's taxonomy
 * sidebar). All state lives in the query string so filtered views are
 * shareable and the back button works. Navigation preserves params it doesn't
 * own (search, sort) and always resets pagination.
 */
export default function FilterSidebar({ facets }: { facets: Facet[] }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [open, setOpen] = useState(false);
  const panelId = useId();

  const navigate = useCallback(
    (updates: Record<string, string | readonly string[] | null>) => {
      const params = new URLSearchParams(searchParams.toString());
      for (const [k, v] of Object.entries(updates)) {
        if (v == null || v === "") {
          params.delete(k);
        } else if (typeof v === "string") {
          params.set(k, v);
        } else {
          params.delete(k);
          for (const item of v) {
            if (item !== "") params.append(k, item);
          }
        }
      }
      params.delete("page"); // any filter change returns to page 1
      const qs = params.toString();
      router.push(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [router, pathname, searchParams]
  );

  const paramValue = (p: string) => searchParams.get(p) ?? "";
  const multiValues = (p: string, optionValues: ReadonlySet<string>) => {
    const values = searchParams.getAll(p);
    const seen = new Set<string>();

    for (const value of values) {
      if (optionValues.has(value)) {
        seen.add(value);
        continue;
      }
      const trimmedValue = value.trim();
      if (optionValues.has(trimmedValue)) {
        seen.add(trimmedValue);
        continue;
      }
      for (const part of value.split(",")) {
        const trimmed = part.trim();
        if (trimmed && optionValues.has(trimmed)) seen.add(trimmed);
      }
    }

    return Array.from(seen);
  };

  const activeCount = facets.reduce((n, f) => {
    if (f.kind === "toggle") return n + (paramValue(f.param) === "1" ? 1 : 0);
    return n + multiValues(f.param, new Set(f.options.map((o) => o.value))).length;
  }, 0);

  const clearAll = () => {
    const updates: Record<string, string | null> = {};
    for (const f of facets) updates[f.param] = null;
    navigate(updates);
  };

  return (
    <div>
      {/* Mobile disclosure toggle */}
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className={cn(
          "md:hidden mb-3 flex w-full items-center justify-between rounded-md border border-[#e2e4e8] bg-white px-3.5 py-2.5 text-left font-heading text-sm font-semibold text-foreground shadow-[0_1px_2px_rgba(16,24,40,0.03)] transition-colors hover:border-[#584199]/40",
          focusRing,
        )}
        aria-expanded={open}
        aria-controls={panelId}
      >
        <span>Filters{activeCount > 0 ? ` (${activeCount})` : ""}</span>
        <span aria-hidden="true" className="text-muted-foreground">{open ? "▴" : "▾"}</span>
      </button>

      <div
        id={panelId}
        className={cn(
          open ? "block" : "hidden",
          "md:block rounded-md border border-[#e2e4e8] bg-white shadow-[0_1px_2px_rgba(16,24,40,0.03)]",
        )}
      >
        <div className="flex items-center justify-between border-b border-[#e2e4e8] px-3.5 py-2.5">
          <span className="font-heading text-[11px] font-bold uppercase tracking-[0.06em] text-[#525866]">
            Filters
          </span>
          {activeCount > 0 && (
            <button
              type="button"
              onClick={clearAll}
              className={cn(
                "rounded-[4px] px-1.5 py-0.5 text-[11.5px] font-semibold text-[#b91c1c] transition-colors hover:bg-[#fef2f2] hover:underline",
                focusRing,
              )}
            >
              Clear all ({activeCount})
            </button>
          )}
        </div>

        <div className="divide-y divide-[#eef0f3]">
          {facets.map((f) => {
            if (f.kind === "toggle") {
              const on = paramValue(f.param) === "1";
              return (
                <div key={f.param} className="px-3.5 py-3">
                  <Checkbox
                    label={f.label}
                    description={f.description}
                    checked={on}
                    onChange={(e) => navigate({ [f.param]: e.target.checked ? "1" : null })}
                  />
                </div>
              );
            }

            // multi
            const selected = multiValues(f.param, new Set(f.options.map((o) => o.value)));
            const toggleValue = (value: string) => {
              const toggled = selected.includes(value)
                ? selected.filter((v) => v !== value)
                : [...selected, value];
              const next = f.options
                .map((o) => o.value)
                .filter((option) => toggled.includes(option));
              navigate({ [f.param]: next.length === 0 ? null : next });
            };
            const isolateValue = (value: string) => {
              navigate({ [f.param]: [value] });
            };

            const hasExplicitSelection = selected.length > 0;

            return (
              <div key={f.param} className="relative px-3.5 py-3">
                <div className="absolute right-3.5 top-3 flex h-4 items-center gap-1.5 text-[11px]">
                  {hasExplicitSelection ? (
                    <>
                      <span className="font-medium tabular-nums text-[#584199]">
                        {`${selected.length} selected`}
                      </span>
                      <button
                        type="button"
                        onClick={() => navigate({ [f.param]: null })}
                        aria-label={`Reset ${f.title}`}
                        className={cn(
                          "cursor-pointer rounded-[3px] font-medium text-muted-foreground transition-colors hover:text-[#584199] hover:underline",
                          focusRing,
                        )}
                      >
                        Reset
                      </button>
                    </>
                  ) : (
                    <span className="font-medium text-muted-foreground">All</span>
                  )}
                </div>
                <fieldset className="m-0 min-w-0 border-0 p-0">
                  <legend className="mb-2 block pr-24 font-heading text-[11px] font-bold uppercase leading-4 tracking-[0.06em] text-[#525866]">
                    {f.title}
                  </legend>
                  <div className="flex flex-col gap-0.5">
                    {f.options.map((o) => {
                      const checked = selected.includes(o.value);
                      const showOnly =
                        f.options.length > 1 &&
                        !(selected.length === 1 && selected[0] === o.value);
                      return (
                        <div
                          key={o.value}
                          className="group relative -mx-1.5 flex items-start justify-between gap-2 rounded-[5px] px-1.5 py-1 transition-colors hover:bg-[#f9f8fc]"
                        >
                          <Checkbox
                            label={o.label}
                            checked={checked}
                            onChange={() => toggleValue(o.value)}
                          />
                          {(o.count != null || showOnly) && (
                            <div className="relative flex shrink-0 items-center justify-end pt-[1px]">
                              {o.count != null && (
                                <span
                                  className={cn(
                                    "font-mono text-[11.5px] leading-[18px] tabular-nums text-muted-foreground transition-opacity duration-100",
                                    showOnly &&
                                      "group-hover:opacity-0 group-focus-within:opacity-0",
                                  )}
                                >
                                  {o.count}
                                </span>
                              )}
                              {showOnly && (
                                <button
                                  type="button"
                                  onClick={() => isolateValue(o.value)}
                                  aria-label={`Only ${o.label}`}
                                  className={cn(
                                    "inline-flex min-h-6 cursor-pointer items-center rounded-[4px] bg-[#f1edf8] px-2 py-0.5 text-[11px] font-medium leading-none text-[#584199] transition-opacity duration-100 hover:bg-[#584199] hover:text-white",
                                    "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100",
                                    o.count != null && "absolute right-0 top-1/2 -translate-y-1/2 [@media(hover:none)]:static [@media(hover:none)]:ml-1.5 [@media(hover:none)]:translate-y-0",
                                    focusRing,
                                  )}
                                >
                                  Only
                                </button>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </fieldset>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
