"use client";

import { useEffect, useLayoutEffect, useRef } from "react";

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

export type VisualizationLiveKind =
  | "ready"
  | "selection"
  | "loading"
  | "refresh"
  | "empty"
  | "unavailable"
  | "retryable-error"
  | "export-preparing"
  | "export-downloading"
  | "export-complete"
  | "export-cancelled"
  | "export-failure";

export type VisualizationLiveState = Readonly<{
  kind: VisualizationLiveKind;
  message: string;
  busy: boolean;
  priority: "polite" | "assertive";
}>;

export const VISUALIZATION_EXPORT_EVENT = "pheweb:visualization-export";

export type VisualizationExportEventDetail = Readonly<{
  message: string;
  kind: VisualizationLiveKind;
  politeness: "polite" | "assertive";
  isError: boolean;
  busy: boolean;
  root: ParentNode;
}>;

let currentExportOwnerId = 0;
let nextExportOwnerId = 0;

export function claimVisualizationExportOwner(): number {
  currentExportOwnerId = ++nextExportOwnerId;
  return currentExportOwnerId;
}

export function isCurrentVisualizationExportOwner(ownerId: number): boolean {
  return ownerId !== 0 && ownerId === currentExportOwnerId;
}

export function releaseVisualizationExportOwner(ownerId: number): void {
  if (ownerId !== 0 && currentExportOwnerId === ownerId) {
    currentExportOwnerId = 0;
  }
}

export function formatInlineExportError(label: string, error: unknown): string {
  const detail = error instanceof Error ? error.message.trim().replace(/\.+$/u, "") : "";
  if (detail) {
    return /^Export failed:/u.test(detail) ? `${detail}.` : `Export failed: ${detail}.`;
  }
  return `${label} failed.`;
}

export function subscribeVisualizationExportEvents(
  target: EventTarget | null | undefined,
  listener: (detail: VisualizationExportEventDetail, event: CustomEvent<VisualizationExportEventDetail>) => void,
): () => void {
  if (!target || typeof target.addEventListener !== "function") return () => {};
  const handler: EventListener = (rawEvent) => {
    const customEvent = rawEvent as CustomEvent<VisualizationExportEventDetail>;
    const detail = customEvent.detail;
    if (!detail || typeof detail.message !== "string") return;
    listener(detail, customEvent);
  };
  target.addEventListener(VISUALIZATION_EXPORT_EVENT, handler);
  return () => target.removeEventListener(VISUALIZATION_EXPORT_EVENT, handler);
}

const BUSY_KINDS = new Set<VisualizationLiveKind>([
  "loading",
  "refresh",
  "export-preparing",
  "export-downloading",
]);

const ASSERTIVE_KINDS = new Set<VisualizationLiveKind>([
  "retryable-error",
  "export-failure",
]);

export function visualizationLiveState(
  kind: VisualizationLiveKind,
  message: string,
): VisualizationLiveState {
  const normalized = message.trim();
  if (!normalized) throw new TypeError("Visualization live-state messages must not be empty");
  return Object.freeze({
    kind,
    message: normalized,
    busy: BUSY_KINDS.has(kind),
    priority: ASSERTIVE_KINDS.has(kind) ? "assertive" : "polite",
  });
}

export function VisualizationLiveRegion({ state }: { state: VisualizationLiveState }) {
  const regionRef = useRef<HTMLDivElement>(null);
  useIsomorphicLayoutEffect(() => {
    const region = regionRef.current;
    if (!region) return;
    const workspace = region.closest<HTMLElement>("[data-visualization-workspace]");
    const exportBusy = workspace
      ?.querySelector<HTMLElement>("[data-visualization-export-live-region]")
      ?.dataset.exportPending === "true";
    workspace?.setAttribute("aria-busy", String(state.busy || exportBusy));
  }, [state.busy, state.kind, state.message, state.priority]);
  return (
    <div
      ref={regionRef}
      role={state.priority === "assertive" ? "alert" : "status"}
      aria-live={state.priority}
      aria-atomic="true"
      aria-busy={state.busy}
      data-visualization-live-region="true"
      data-live-kind={state.kind}
      className="sr-only"
    >
      {state.message}
    </div>
  );
}
