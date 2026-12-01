"use client";

import Link from "@/components/DatasetLink";
import { Menu, X } from "lucide-react";
import { Suspense, useEffect, useId, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { globalSearchHref, searchQuery } from "@/features/global-search/query";
import {
  globalVariantCompareHref,
  isComparableVariantQuery,
} from "@/features/global-variant-compare/query";
import {
  ALL_DATASETS_NAV_ITEMS,
  isNavActive,
  siteNavItems,
  type SiteNavItem,
} from "@/lib/site-nav";
import { cn, focusRing } from "@/lib/utils";
import {
  ALL_DATASETS_PATH,
  GLOBAL_VARIANT_COMPARE_PATH,
  isAllDatasetsChromePath,
} from "@/lib/datasets";
import { useDataset, useLocalDatasetAvailable } from "./DatasetProvider";

/** Strip `/datasets/<slug>` by segment so percent-encoded dataset slugs slice cleanly. */
function sectionPathnameFor(pathname: string, datasetId: string, isPublic: boolean): string {
  if (!isPublic) return pathname;
  const match = /^\/datasets\/([^/]+)(\/.*)?$/.exec(pathname);
  if (!match) return pathname;
  try {
    if (decodeURIComponent(match[1]) !== datasetId) return pathname;
  } catch {
    return pathname;
  }
  return match[2] || "/";
}

/** Carry a compatible `?q=` across when switching between All-datasets Search and Compare variant. */
function resolveAllDatasetsItemHref(
  item: SiteNavItem,
  pathname: string,
  activeQuery: string | null,
): string {
  if (!activeQuery) return item.href;
  if (item.href === GLOBAL_VARIANT_COMPARE_PATH && pathname !== GLOBAL_VARIANT_COMPARE_PATH) {
    return isComparableVariantQuery(activeQuery)
      ? globalVariantCompareHref({ q: activeQuery })
      : item.href;
  }
  if (item.href === ALL_DATASETS_PATH && pathname !== ALL_DATASETS_PATH) {
    const parsed = searchQuery(activeQuery);
    return "text" in parsed ? globalSearchHref(parsed.text) : item.href;
  }
  return item.href;
}

/** Reset the mobile disclosure when navigation changes. */
export function SiteNav() {
  const pathname = usePathname();
  const localAvailable = useLocalDatasetAvailable();
  if (isAllDatasetsChromePath(pathname, localAvailable)) {
    return (
      <Suspense
        fallback={
          <SiteNavForPath
            key={pathname}
            pathname={pathname}
            allDatasets
          />
        }
      >
        <AllDatasetsSiteNav key={pathname} pathname={pathname} />
      </Suspense>
    );
  }
  return <SiteNavForPath key={pathname} pathname={pathname} />;
}

function AllDatasetsSiteNav({ pathname }: { pathname: string }) {
  const searchParams = useSearchParams();
  const activeQuery = searchParams.get("q");
  return (
    <SiteNavForPath
      pathname={pathname}
      allDatasets
      activeQuery={activeQuery}
    />
  );
}

/** The mobile menu includes the same section links as desktop. */
function SiteNavForPath({
  pathname,
  allDatasets = false,
  activeQuery = null,
}: {
  pathname: string;
  allDatasets?: boolean;
  activeQuery?: string | null;
}) {
  const dataset = useDataset();
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const menuButton = useRef<HTMLButtonElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const sectionPathname = allDatasets
    ? (pathname === "/" ? ALL_DATASETS_PATH : pathname)
    : sectionPathnameFor(pathname, dataset.id, dataset.source === "public");
  const navItems = allDatasets ? ALL_DATASETS_NAV_ITEMS : siteNavItems(dataset);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      menuButton.current?.focus();
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (menuButton.current?.contains(target) || navRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onFocusIn = (event: FocusEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      if (target === document.body || target === document.documentElement) return;
      if (menuButton.current?.contains(target) || navRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("focusin", onFocusIn);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("focusin", onFocusIn);
    };
  }, [open]);

  return (
    <>
      <button
        ref={menuButton}
        type="button"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen((value) => !value)}
        className={`inline-flex min-h-11 shrink-0 items-center gap-2 rounded-[6px] border border-[#e2e4e8] px-3 text-[13px] font-semibold text-foreground hover:bg-muted md:hidden ${focusRing}`}
      >
        {open ? <X size={18} aria-hidden="true" /> : <Menu size={18} aria-hidden="true" />}
        Menu
      </button>
      <nav
        ref={navRef}
        id={menuId}
        className={cn(
          "w-full flex-col items-stretch gap-1 border-t border-[#e2e4e8] pt-2 md:w-auto md:flex-row md:flex-wrap md:items-center md:justify-end md:gap-1 md:border-0 md:pt-0",
          open ? "flex" : "hidden md:flex",
        )}
        aria-label="Site navigation"
      >
        {navItems.map((item) => {
          const active = isNavActive(sectionPathname, item);
          const href = allDatasets
            ? resolveAllDatasetsItemHref(item, sectionPathname, activeQuery)
            : item.href;
          return (
            <Link
              key={item.href}
              // `DatasetLink` applies the study scope (and leaves all-datasets routes untouched).
              href={href}
              prefetch={allDatasets || dataset.source === "public" ? false : undefined}
              onClick={() => setOpen(false)}
              // "page" only on the page itself. A trait or region page sits inside
              // the Phenotypes section without being the Phenotypes page, which is
              // what "true" (current item in a set) says.
              aria-current={
                active ? (sectionPathname === item.href ? "page" : "true") : undefined
              }
              className={cn(
                // 44px tap target on touch widths, as the old mobile menu had.
                "inline-flex min-h-11 items-center rounded-[6px] px-3 text-[13px] transition-colors md:min-h-8",
                focusRing,
                active
                  ? "bg-[#584199]/10 font-semibold text-[#584199] ring-1 ring-inset ring-[#584199]/20"
                  : "font-medium text-foreground/70 hover:bg-[#584199]/[0.06] hover:text-[#584199]",
              )}
            >
              {item.label}
            </Link>
          );
        })}
      </nav>
    </>
  );
}
