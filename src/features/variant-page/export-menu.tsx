"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { DownloadIcon, XIcon } from "lucide-react";
import { useExportsEnabled } from "@/components/ExportsEnabledProvider";
import {
  claimVisualizationExportOwner,
  formatInlineExportError,
  isCurrentVisualizationExportOwner,
  releaseVisualizationExportOwner,
  subscribeVisualizationExportEvents,
} from "@/features/visualizations-next/components/visualization-live-region";
import { cn, focusRing } from "@/lib/utils";

export type ExportItem = Readonly<{ label: string; onSelect: () => void }>;

/**
 * A menu button. The design's popover had no keyboard model; this one focuses
 * the first item on open, moves with the arrow keys, closes on Escape or an
 * outside click, and hands focus back to the button -- the behaviour a
 * `role="menu"` promises assistive technology.
 *
 * Renders nothing when exports are switched off (EXPORTS_ENABLED). `className`
 * goes on the root so a caller can place the button without a wrapper of its
 * own, which would otherwise be left behind, empty, when this renders nothing.
 */
export function ExportMenu({
  items,
  note,
  label = "Export",
  className,
}: {
  items: readonly ExportItem[];
  note?: string;
  label?: string;
  className?: string;
}) {
  const exportsEnabled = useExportsEnabled();
  const [open, setOpen] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const hasItems = items.length > 0;
  const isOpen = open && exportsEnabled && hasItems;
  if (open && (!exportsEnabled || !hasItems)) {
    setOpen(false);
  }
  if (exportError && !exportsEnabled) {
    setExportError(null);
  }
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const exportOwnerIdRef = useRef(0);
  const menuId = useId();
  const noteId = useId();

  useEffect(() => {
    if (!isOpen) return;
    menuRef.current?.querySelector<HTMLElement>("[role='menuitem']")?.focus();
    const onPointerDown = (event: globalThis.PointerEvent) => {
      const target = event.target as Node;
      if (!menuRef.current?.contains(target) && !buttonRef.current?.contains(target)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [isOpen]);

  useEffect(() => {
    if (!exportsEnabled) return;
    const ownerDoc = rootRef.current?.ownerDocument ?? (typeof document !== "undefined" ? document : null);
    return subscribeVisualizationExportEvents(ownerDoc, (detail, event) => {
      if (!isCurrentVisualizationExportOwner(exportOwnerIdRef.current)) return;
      if (detail.kind === "export-cancelled") return;
      if (detail.isError) {
        event.preventDefault();
        setExportError(detail.message);
        releaseVisualizationExportOwner(exportOwnerIdRef.current);
      } else if (detail.kind === "export-complete" || detail.kind === "ready") {
        setExportError(null);
        releaseVisualizationExportOwner(exportOwnerIdRef.current);
      }
    });
  }, [exportsEnabled]);

  const close = (restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) buttonRef.current?.focus();
  };

  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const entries = Array.from(menuRef.current?.querySelectorAll<HTMLElement>("[role='menuitem']") ?? []);
    const index = entries.indexOf(document.activeElement as HTMLElement);
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      event.nativeEvent.stopImmediatePropagation?.();
      close(true);
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      if (!entries.length) return;
      const nextIndex = index < 0 ? 0 : (index + 1) % entries.length;
      entries[nextIndex]?.focus();
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (!entries.length) return;
      const nextIndex = index < 0 ? entries.length - 1 : (index - 1 + entries.length) % entries.length;
      entries[nextIndex]?.focus();
    } else if (event.key === "Home") {
      event.preventDefault();
      entries[0]?.focus();
    } else if (event.key === "End") {
      event.preventDefault();
      entries[entries.length - 1]?.focus();
    } else if (event.key === "Tab") {
      setOpen(false);
    }
  };

  if (!exportsEnabled) return null;

  return (
    <div ref={rootRef} className={cn("relative inline-flex flex-col items-end gap-1.5", className)}>
      <button
        ref={buttonRef}
        type="button"
        disabled={!hasItems}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-controls={isOpen ? menuId : undefined}
        onClick={() => { if (hasItems) setOpen((value) => !value); }}
        className={cn(
          "inline-flex min-h-11 items-center gap-2 rounded-[6px] border border-[#e2e4e8] bg-white px-3.5 text-[13px] font-semibold hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-white sm:min-h-[38px]",
          focusRing,
        )}
      >
        <DownloadIcon className="size-[15px]" aria-hidden="true" />
        {label}
      </button>
      {isOpen ? (
        <div
          ref={menuRef}
          className="absolute right-0 top-[calc(100%+6px)] z-[49] min-w-[220px] rounded-md border border-[#e2e4e8] bg-white p-1 shadow-[0_12px_32px_rgba(45,45,45,.14)]"
        >
          <div
            id={menuId}
            role="menu"
            aria-label={label}
            aria-describedby={note ? noteId : undefined}
            onKeyDown={onMenuKeyDown}
          >
            {items.map((item) => (
              <button
                key={item.label}
                type="button"
                role="menuitem"
                onClick={() => {
                  setExportError(null);
                  const ownerId = claimVisualizationExportOwner();
                  exportOwnerIdRef.current = ownerId;
                  close(true);
                  try {
                    const result: unknown = item.onSelect();
                    if (result instanceof Promise) {
                      void result.catch((error: unknown) => {
                        if (isCurrentVisualizationExportOwner(ownerId)) {
                          setExportError(formatInlineExportError(item.label, error));
                          releaseVisualizationExportOwner(ownerId);
                        }
                      });
                    }
                  } catch (error: unknown) {
                    if (isCurrentVisualizationExportOwner(ownerId)) {
                      setExportError(formatInlineExportError(item.label, error));
                      releaseVisualizationExportOwner(ownerId);
                    }
                  }
                }}
                className={cn(
                  "flex min-h-11 w-full items-center rounded px-3 text-left text-[13px] font-medium hover:bg-muted focus-visible:bg-muted",
                  focusRing,
                  "focus-visible:ring-inset focus-visible:ring-offset-0",
                )}
              >
                {item.label}
              </button>
            ))}
          </div>
          {note ? (
            <p id={noteId} className="px-3 pb-2 pt-1 text-[11px] leading-[1.45] text-muted-foreground">
              {note}
            </p>
          ) : null}
        </div>
      ) : null}
      {exportError ? (
        <div
          role="alert"
          data-slot="export-error"
          className="flex max-w-sm items-start justify-between gap-2 rounded-[6px] border border-[#dc2626]/30 bg-[#fef2f2] px-2.5 py-1.5 text-xs leading-snug text-[#991b1b]"
        >
          <span>{exportError}</span>
          <button
            type="button"
            aria-label="Dismiss export error"
            onClick={() => {
              setExportError(null);
              buttonRef.current?.focus();
            }}
            className={cn(
              "inline-flex min-h-11 shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-xs font-semibold text-[#991b1b] hover:bg-[#fee2e2] sm:min-h-7",
              focusRing,
            )}
          >
            <XIcon className="size-3.5" aria-hidden="true" />
            Dismiss
          </button>
        </div>
      ) : null}
    </div>
  );
}
