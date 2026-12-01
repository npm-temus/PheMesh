"use client";

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import type { FamilyView } from "@/features/variant-page/family";
import { effectGlyph, formatCount, formatPClause, plural } from "@/features/variant-page/format";
import { allCategoryNamesFit, drawBase, drawOverlay, type OverlayMark } from "@/features/variant-page/landscape-draw";
import { buildGeometry, hitTest, plotDims, type Geometry, type Hit } from "@/features/variant-page/landscape-geometry";
import type { LandscapeGroupPreset, LandscapeGroupPresetId } from "@/features/variant-page/landscape-groups";
import { createAncestryLookup } from "@/lib/ancestry";
import { useDataset } from "@/components/DatasetProvider";
import { datasetGroupNoun } from "@/lib/datasets";
import { cn, focusRing, formatCategoryLabel } from "@/lib/utils";

const TOOLTIP_WIDTH = 236;
const TOOLTIP_MARGIN = 4;
const COMPACT_BELOW = 600;
const MIN_DRAW_WIDTH = 120;
/** Show all category legend chips inline up to this count; beyond it collapse to key categories with an expand toggle. */
const CATEGORY_LEGEND_INLINE_MAX = 8;
const CATEGORY_LEGEND_PREVIEW_COUNT = 6;

function estimateTooltipHeight(panelCount: number, plotHeight: number): number {
  return Math.min(Math.max(0, plotHeight - TOOLTIP_MARGIN * 2), Math.max(96, 64 + panelCount * 24));
}

/**
 * Which phenotype a key moves the selection to, or null when the key is not one the plot owns (or there is nothing to
 * step through). `steps` is the significant phenotypes in plot order. From a selection that is itself significant the
 * arrows move to the neighbouring one; from one that is not (the table can select any row), to the nearest significant
 * result on that side. At either end they stay at the end rather than wrapping.
 */
export function stepTarget(steps: ArrayLike<number>, selected: number | null, key: string): number | null {
  if (steps.length === 0) return null;
  const last = steps.length - 1;
  if (key === "Home") return steps[0];
  if (key === "End") return steps[last];
  if (key !== "ArrowRight" && key !== "ArrowLeft") return null;
  if (selected === null) return steps[0];
  if (key === "ArrowRight") {
    for (let i = 0; i <= last; i += 1) if (steps[i] > selected) return steps[i];
    return steps[last];
  }
  for (let i = last; i >= 0; i -= 1) if (steps[i] < selected) return steps[i];
  return steps[0];
}

/**
 * The association landscape: one lane per ancestry, every phenotype along x, -log10(p)
 * up, one shared scale so equal p-values line up across lanes. A significant result
 * is a signed glyph; the rest are quiet dots. The plot is a single focusable image:
 * pointer picks, arrow keys step through the significant results.
 */
export function LandscapePlot({
  view,
  selected,
  onSelect,
  onActivate,
  activeCategory = "",
  onCategorySelect,
  groupPresets,
  activeGroupPreset = "all",
  onGroupPresetChange,
}: {
  view: FamilyView;
  /** Phenotype position of the inspected result, or null. */
  selected: number | null;
  /**
   * `openDetails` is true for a pointer click, false when stepping with the keyboard. `opener` is what a
   * pointer click was on, so the details sheet can hand focus back to it: a click on a plot that never took focus
   * (Safari does not focus on click) would otherwise leave nothing to return to.
   */
  onSelect: (t: number, openDetails: boolean, opener?: HTMLElement) => void;
  /** Enter on the plot: opens the details sheet on narrow screens. */
  onActivate: () => void;
  /** Currently filtered category name, or `""` when unfiltered. */
  activeCategory?: string;
  /** When provided, clicking a category legend chip filters or clears that category. */
  onCategorySelect?: (categoryName: string) => void;
  /** Optional 2D ancestry × sex view presets when the release has compound analysis groups. */
  groupPresets?: readonly LandscapeGroupPreset[];
  activeGroupPreset?: LandscapeGroupPresetId;
  onGroupPresetChange?: (preset: LandscapeGroupPresetId) => void;
}) {
  const ancestries = createAncestryLookup(view.ancestries);
  const group = datasetGroupNoun(useDataset());
  const singleCohort = view.ancestries.length === 1;
  const wrapRef = useRef<HTMLDivElement>(null);
  const baseRef = useRef<HTMLCanvasElement>(null);
  const overRef = useRef<HTMLCanvasElement>(null);
  const basePaintedRef = useRef(false);
  const overPaintedRef = useRef(false);
  const touchRef = useRef(false);
  const [width, setWidth] = useState(0);
  const [fontEpoch, setFontEpoch] = useState(0);
  const [hover, setHover] = useState<{ hit: Hit; geometry: Geometry } | null>(null);
  const [stripFit, setStripFit] = useState<{ geometry: Geometry; fontEpoch: number; fits: boolean } | null>(null);
  const [categoriesExpanded, setCategoriesExpanded] = useState(false);

  // Layout effect: measure before the first client paint, so a narrow screen
  // does not flash the wide plot's height and then shrink it.
  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const measure = () => setWidth(Math.floor(wrap.clientWidth));
    measure();
    // The observer sees the container change for any reason (a sidebar, the sheet); the window
    // listener is the fallback for where observers do not run, such as a tab that is not being painted.
    window.addEventListener("resize", measure);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(wrap);
    return () => {
      window.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, []);

  // Canvas text needs the real font; repaint once web fonts finish loading.
  useEffect(() => {
    let live = true;
    void document.fonts?.ready.then(() => { if (live) setFontEpoch((epoch) => epoch + 1); });
    return () => { live = false; };
  }, []);

  const compact = width > 0 && width < COMPACT_BELOW;
  const geometry = useMemo(
    () => (width >= MIN_DRAW_WIDTH && view.n > 0 ? buildGeometry(view, width, compact) : null),
    [view, width, compact],
  );

  useEffect(() => {
    const canvas = baseRef.current;
    if (!canvas) return;
    if (!geometry) {
      if (basePaintedRef.current) {
        const ctx = canvas.getContext("2d");
        ctx?.setTransform(1, 0, 0, 1, 0, 0);
        ctx?.clearRect(0, 0, canvas.width, canvas.height);
        canvas.width = 0;
        canvas.height = 0;
        basePaintedRef.current = false;
      }
      return;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(geometry.width * dpr);
    canvas.height = Math.round(geometry.dims.height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const style = { fontFamily: getComputedStyle(canvas).fontFamily || "system-ui, sans-serif", compact };
    drawBase(ctx, geometry, view, style);
    ctx.font = `600 11px ${style.fontFamily}`;
    const fits = allCategoryNamesFit(geometry, view, (text) => ctx.measureText(text).width);
    setStripFit((current) => {
      const effective = current && current.geometry === geometry && current.fontEpoch === fontEpoch
        ? current.fits
        : allCategoryNamesFit(geometry, view, (text) => text.length * 6);
      return effective === fits ? current : { geometry, fontEpoch, fits };
    });
    basePaintedRef.current = true;
  }, [geometry, view, compact, fontEpoch]);

  // A hover is a pixel position on ONE layout of ONE view. Once either changes (a resize, a different variant) it
  // names something else, so it is dropped until the pointer moves again, rather than shown against the new data.
  const hovered = hover && hover.geometry === geometry ? hover.hit : null;

  useEffect(() => {
    if (!hovered) return;
    const onEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") setHover(null);
    };
    document.addEventListener("keydown", onEscape);
    return () => document.removeEventListener("keydown", onEscape);
  }, [hovered]);
  const marks = useMemo<OverlayMark[]>(() => {
    const list: OverlayMark[] = [];
    if (hovered && hovered.t !== selected) list.push({ t: hovered.t, hover: true });
    if (selected !== null) list.push({ t: selected, hover: false });
    return list;
  }, [hovered, selected]);

  useEffect(() => {
    const canvas = overRef.current;
    if (!canvas) return;
    if (!geometry) {
      if (overPaintedRef.current) {
        const ctx = canvas.getContext("2d");
        ctx?.setTransform(1, 0, 0, 1, 0, 0);
        ctx?.clearRect(0, 0, canvas.width, canvas.height);
        canvas.width = 0;
        canvas.height = 0;
        overPaintedRef.current = false;
      }
      return;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.round(geometry.width * dpr);
    const h = Math.round(geometry.dims.height * dpr);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawOverlay(ctx, geometry, view, marks);
    overPaintedRef.current = true;
  }, [geometry, view, marks]);

  const locate = (event: { clientX: number; clientY: number; currentTarget: HTMLElement }): Hit | null => {
    if (!geometry) return null;
    const box = event.currentTarget.getBoundingClientRect();
    return hitTest(geometry, event.clientX - box.left, event.clientY - box.top, touchRef.current);
  };

  const onMove = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "touch" || !geometry) return;
    touchRef.current = false;
    const hit = locate(event);
    setHover((current) => {
      if (!hit) return current === null ? current : null;
      return current && current.geometry === geometry && current.hit.t === hit.t && current.hit.panel === hit.panel
        ? current
        : { hit, geometry };
    });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "Enter") {
      // Handled here, so the browser must not also deliver the keystroke to whatever `onActivate` moves focus to:
      // below 1100px that is the sheet's Close button, which would take the Enter as a press and shut the sheet again.
      event.preventDefault();
      onActivate();
      return;
    }
    const target = stepTarget(view.sigByX, selected, event.key);
    if (target === null) return;
    event.preventDefault();
    onSelect(target, false);
  };

  const tooltipHeight = geometry ? estimateTooltipHeight(view.panels.length, geometry.dims.height) : 0;
  const tooltip = hovered && geometry ? (
    <div
      className="pointer-events-none absolute z-[7] overflow-hidden rounded-md bg-[#34303c] px-3 py-2.5 text-xs leading-[1.45] text-white shadow-[0_8px_24px_rgba(20,16,40,.3)]"
      style={{
        width: TOOLTIP_WIDTH,
        maxHeight: Math.max(0, geometry.dims.height - TOOLTIP_MARGIN * 2),
        left: Math.max(TOOLTIP_MARGIN, hovered.x + 14 + TOOLTIP_WIDTH > geometry.width - TOOLTIP_MARGIN ? hovered.x - TOOLTIP_WIDTH - 14 : hovered.x + 14),
        top: Math.max(TOOLTIP_MARGIN, Math.min(geometry.dims.height - tooltipHeight - TOOLTIP_MARGIN, hovered.y - 14)),
      }}
    >
      <div className="break-words font-semibold">{view.label[hovered.t]}</div>
      <div className="text-[11px] text-white/70">{formatCategoryLabel(view.categories[view.categoryOf[hovered.t]].name)}</div>
      {view.panels.map((panel, j) => {
        const columns = view.cols[j];
        const supplied = !Number.isNaN(columns.p[hovered.t]);
        return (
          <div key={panel.ancestry} className="mt-[5px] flex items-center gap-1.5">
            <span aria-hidden="true" className="size-[7px] flex-none rounded-full" style={{ background: ancestries.color(panel.ancestry) }} />
            <span className="font-semibold">{ancestries.label(panel.ancestry)}</span>
            <span className="ml-auto whitespace-nowrap font-mono text-[11px]">
              {supplied
                ? `${effectGlyph(columns.beta[hovered.t])} ${formatPClause(columns.p[hovered.t], columns.atFloor[hovered.t] === 1)}`
                : "No result supplied"}
            </span>
          </div>
        );
      })}
    </div>
  ) : null;

  const estimatedNamesFit = useMemo(() => {
    if (view.categories.length <= 1) return true;
    if (geometry) return allCategoryNamesFit(geometry, view, (text) => text.length * 6);
    return view.categories.length <= 4 && !(compact && view.categories.length > 2);
  }, [geometry, view, compact]);
  const stripNamesFit = geometry && stripFit?.geometry === geometry && stripFit.fontEpoch === fontEpoch
    ? stripFit.fits
    : estimatedNamesFit;
  const showCategoryLegend = view.categories.length > 1 && !stripNamesFit;
  const selectedCategory = selected !== null && selected >= 0 && selected < view.n
    ? view.categoryOf[selected]
    : -1;
  const collapsibleLegend = view.categories.length > CATEGORY_LEGEND_INLINE_MAX;
  const visibleCategories = useMemo(() => {
    if (!collapsibleLegend || categoriesExpanded) return view.categories;
    const chosen = new Set<number>();
    if (selectedCategory >= 0) chosen.add(selectedCategory);
    if (activeCategory !== "") {
      const activeIndex = view.categories.findIndex((cat) => cat.name === activeCategory);
      if (activeIndex >= 0) chosen.add(activeIndex);
    }
    let hasSignificant = false;
    for (let i = 0; i < view.sigByX.length; i += 1) {
      hasSignificant = true;
      if (chosen.size >= CATEGORY_LEGEND_INLINE_MAX) break;
      chosen.add(view.categoryOf[view.sigByX[i]]);
    }
    // When no category is significant, show a small preview slice alongside the selected category.
    if (!hasSignificant) {
      for (let i = 0; i < view.categories.length && chosen.size < CATEGORY_LEGEND_PREVIEW_COUNT; i += 1) {
        chosen.add(i);
      }
    }
    return view.categories.filter((cat) => chosen.has(cat.index));
  }, [collapsibleLegend, categoriesExpanded, view.categories, view.sigByX, view.categoryOf, selectedCategory, activeCategory]);
  const hiddenCategoryCount = view.categories.length - visibleCategories.length;

  return (
    <div className="border-t border-[#e2e4e8]">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-5 pt-2.5 text-xs leading-normal text-muted-foreground">
        <span>
          {singleCohort
            ? `Landscape · −log₁₀(p) across ${formatCount(view.n)} ${plural(view.n, "phenotype", "phenotypes")}`
            : `Landscape · −log₁₀(p), one lane per ${group}, shared scale`}
        </span>
        <span>
          {singleCohort
            ? "▲\u00A0+β\u2002▼\u00A0−β · Dashed line: Bonferroni threshold"
            : `▲\u00A0+β\u2002▼\u00A0−β · Dashed line: that ${group}’s threshold`}
        </span>
      </div>
      {groupPresets && groupPresets.length > 1 && onGroupPresetChange ? (
        <div
          role="group"
          aria-label="Analysis group view"
          className="flex flex-wrap items-center gap-1.5 px-5 pt-2"
        >
          <span className="mr-0.5 text-[11px] font-semibold uppercase tracking-[0.06em] text-muted-foreground">
            Compare
          </span>
          {groupPresets.map((preset) => {
            const active = preset.id === activeGroupPreset;
            return (
              <button
                key={preset.id}
                type="button"
                aria-pressed={active}
                title={preset.title}
                onClick={() => onGroupPresetChange(preset.id)}
                className={cn(
                  "inline-flex min-h-[26px] items-center gap-1.5 rounded-md border px-2 py-0.5 text-xs font-medium transition-colors",
                  active
                    ? "border-[#584199] bg-[#584199] text-white"
                    : "border-[#e2e4e8] bg-white text-[#374151] hover:border-[#584199]/40 hover:bg-[#f9f8fc]",
                  focusRing,
                )}
              >
                <span>{preset.label}</span>
                <span className={cn("font-mono text-[11px] tabular-nums", active ? "text-white/85" : "text-muted-foreground")}>
                  {preset.panelIndexes.length}
                </span>
              </button>
            );
          })}
        </div>
      ) : null}
      <div ref={wrapRef}>
        <div
          role="region"
          aria-roledescription="interactive association landscape plot"
          tabIndex={0}
          aria-label={`Association landscape: ${formatCount(view.n)} ${plural(view.n, "phenotype", "phenotypes")}, ${formatCount(view.sigByX.length)} significant. ${view.sigByX.length > 0 ? "Use the arrow keys to step through significant results; the table lists" : "The table lists"} every phenotype.`}
          className={cn("relative cursor-pointer touch-pan-y rounded", focusRing)}
          // Reserve the plot's height before it is measured (server render, first
          // paint), so the table below does not jump when the canvas appears.
          style={{ height: geometry?.dims.height ?? plotDims(false, view.panels.length).height }}
          onKeyDown={onKeyDown}
          onPointerDown={(event) => { touchRef.current = event.pointerType === "touch"; }}
          onPointerMove={onMove}
          onPointerLeave={() => setHover(null)}
          onClick={(event) => {
            const hit = locate(event);
            if (hit) onSelect(hit.t, true, event.currentTarget);
          }}
        >
          <canvas ref={baseRef} aria-hidden="true" className="absolute left-0 top-0 h-full w-full" />
          <canvas ref={overRef} aria-hidden="true" className="pointer-events-none absolute left-0 top-0 h-full w-full" />
          {tooltip}
        </div>
      </div>
      {showCategoryLegend ? (
        <div
          role="group"
          aria-label="Phenotype categories"
          className="flex flex-wrap items-center gap-1.5 px-5 pb-3 pt-1 text-[11.5px] leading-tight"
        >
          {visibleCategories.map((category) => {
            const label = formatCategoryLabel(category.name);
            const isSelected = selectedCategory === category.index;
            const isFiltered = activeCategory !== "" && activeCategory === category.name;
            const chipClass = cn(
              "inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 transition-colors",
              isFiltered
                ? "border-[#584199] bg-[#584199] text-white"
                : isSelected
                  ? "border-[#584199]/60 bg-[#faf9fd] text-[#374151] ring-1 ring-[#584199]/35"
                  : "border-[#e2e4e8] bg-white text-[#374151]",
              onCategorySelect && !isFiltered && "cursor-pointer hover:border-[#584199]/40 hover:bg-[#f9f8fc]",
              onCategorySelect && isFiltered && "cursor-pointer hover:bg-[#4c3787]",
              onCategorySelect && focusRing,
            );
            const content = (
              <>
                <span
                  aria-hidden="true"
                  className={cn(
                    "size-2.5 flex-none rounded-[2px] border",
                    isFiltered ? "border-white/60" : "border-black/15",
                  )}
                  style={{ backgroundColor: category.tint }}
                />
                <span className="font-semibold tabular-nums">{category.index + 1}</span>
                <span>{label}</span>
              </>
            );
            return onCategorySelect ? (
              <button
                key={category.name}
                type="button"
                aria-pressed={isFiltered}
                data-selected-category={isSelected ? "true" : undefined}
                onClick={() => onCategorySelect(isFiltered ? "" : category.name)}
                className={chipClass}
              >
                {content}
              </button>
            ) : (
              <span
                key={category.name}
                data-selected-category={isSelected ? "true" : undefined}
                data-active-category={isFiltered ? "true" : undefined}
                className={chipClass}
              >
                {content}
              </span>
            );
          })}
          {collapsibleLegend && (hiddenCategoryCount > 0 || categoriesExpanded) ? (
            <button
              type="button"
              aria-expanded={categoriesExpanded}
              onClick={() => setCategoriesExpanded((current) => !current)}
              className={cn(
                "inline-flex items-center rounded-md border border-dashed border-[#c9c3d8] bg-white px-2 py-0.5 font-semibold text-[#584199] transition-colors hover:border-[#584199]/60 hover:bg-[#f9f8fc]",
                focusRing,
              )}
            >
              {categoriesExpanded
                ? "Show fewer categories"
                : `Show all ${formatCount(view.categories.length)} categories`}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
