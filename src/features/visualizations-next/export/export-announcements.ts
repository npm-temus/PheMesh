export const VISUALIZATION_EXPORT_EVENT = "pheweb:visualization-export";

export type ExportAnnouncementKind =
  | "ready"
  | "export-preparing"
  | "export-downloading"
  | "export-complete"
  | "export-cancelled"
  | "export-failure";

export type ExportAnnouncementOptions = Readonly<{
  politeness?: "polite" | "assertive";
  isError?: boolean;
}>;

export type ExportAnnouncementEvent = Readonly<{
  message: string;
  kind: ExportAnnouncementKind;
  politeness: "polite" | "assertive";
  isError: boolean;
  busy: boolean;
  root: ParentNode;
}>;

export type ExportAnnouncementListener = (event: ExportAnnouncementEvent) => void;

const announcementSequences = new WeakMap<HTMLElement, number>();
const exportAnnouncementListeners = new Set<ExportAnnouncementListener>();

export function subscribeVisualizationExport(listener: ExportAnnouncementListener): () => void {
  exportAnnouncementListeners.add(listener);
  return () => {
    exportAnnouncementListeners.delete(listener);
  };
}

function scheduleLiveRegionText(target: HTMLElement, text: string, sequence: number): void {
  const apply = () => {
    if (announcementSequences.get(target) === sequence) {
      target.textContent = text;
    }
  };
  const view = target.ownerDocument.defaultView;
  if (view && typeof view.requestAnimationFrame === "function") {
    view.requestAnimationFrame(apply);
  } else if (typeof globalThis.requestAnimationFrame === "function") {
    globalThis.requestAnimationFrame(apply);
  } else {
    globalThis.setTimeout(apply, 0);
  }
}

function documentFor(root: ParentNode): Document {
  if ("createElement" in root) return root as Document;
  const owner = (root as Node).ownerDocument;
  if (owner) return owner;
  throw new TypeError("A document is required for export announcements");
}

function dispatchExportAnnouncement(owner: Document, detail: ExportAnnouncementEvent): boolean {
  for (const listener of [...exportAnnouncementListeners]) {
    try {
      listener(detail);
    } catch {
      // Subscriber errors must never break export announcement delivery.
    }
  }
  const CustomEventCtor = owner.defaultView?.CustomEvent ?? globalThis.CustomEvent;
  if (typeof CustomEventCtor !== "function") return false;
  const event = new CustomEventCtor<ExportAnnouncementEvent>(VISUALIZATION_EXPORT_EVENT, {
    detail,
    bubbles: true,
    cancelable: true,
  });
  let handled = false;
  if ("dispatchEvent" in detail.root && typeof detail.root.dispatchEvent === "function") {
    detail.root.dispatchEvent(event);
    handled = event.defaultPrevented;
  } else {
    owner.dispatchEvent(event);
    handled = event.defaultPrevented;
  }
  if (!handled && detail.root !== owner && "isConnected" in detail.root && !(detail.root as Node).isConnected) {
    const fallbackEvent = new CustomEventCtor<ExportAnnouncementEvent>(VISUALIZATION_EXPORT_EVENT, {
      detail,
      bubbles: true,
      cancelable: true,
    });
    owner.dispatchEvent(fallbackEvent);
    handled = fallbackEvent.defaultPrevented;
  }
  return handled;
}

export function announceVisualizationExport(
  message: string,
  root: ParentNode = document,
  options?: ExportAnnouncementOptions,
): HTMLElement {
  const normalized = message.trim();
  if (!normalized) throw new TypeError("Export announcement must not be empty");
  const owner = documentFor(root);
  const documentRoot = "createElement" in root;
  let region = root.querySelector<HTMLElement>(
    "[data-visualization-export-live-region]:not([data-visualization-live-region])",
  );
  if (!region) {
    region = owner.createElement("div");
    region.dataset.visualizationExportLiveRegion = "true";
    region.dataset.visualizationExportOwned = "true";
    region.setAttribute("role", "status");
    region.setAttribute("aria-live", "polite");
    region.setAttribute("aria-atomic", "true");
    Object.assign(region.style, {
      position: "absolute",
      width: "1px",
      height: "1px",
      padding: "0",
      margin: "-1px",
      overflow: "hidden",
      clip: "rect(0, 0, 0, 0)",
      whiteSpace: "nowrap",
      border: "0",
    });
    if (documentRoot) owner.body.append(region);
    else root.appendChild(region);
  }
  const failed =
    options?.isError === true ||
    options?.politeness === "assertive" ||
    (options?.isError !== false && (/^Export failed:/u.test(normalized) || / failed\.$/u.test(normalized)));
  const busy = !failed && (/^Preparing /u.test(normalized) || /^Downloading /u.test(normalized));
  const kind: ExportAnnouncementKind = failed
    ? "export-failure"
    : /^Preparing /u.test(normalized)
      ? "export-preparing"
      : /^Downloading /u.test(normalized)
        ? "export-downloading"
        : /^Export (?:complete|ready):/u.test(normalized)
          ? "export-complete"
          : /^Export cancelled:/u.test(normalized)
            ? "export-cancelled"
            : "ready";
  const politeness: "polite" | "assertive" = failed ? "assertive" : (options?.politeness ?? "polite");
  const detail: ExportAnnouncementEvent = Object.freeze({
    message: normalized,
    kind,
    politeness,
    isError: failed,
    busy,
    root,
  });
  const handledVisibly = dispatchExportAnnouncement(owner, detail);
  const suppressDuplicateAlert = failed && handledVisibly;
  if (region.dataset.visualizationExportOwned === "true") {
    region.setAttribute("role", failed && !suppressDuplicateAlert ? "alert" : "status");
  }
  region.setAttribute("aria-live", suppressDuplicateAlert ? "polite" : politeness);
  region.setAttribute("aria-atomic", "true");
  region.setAttribute("aria-busy", String(busy));
  region.dataset.visualizationExportLiveRegion = "true";
  region.dataset.liveKind = kind;
  region.dataset.exportPending = String(busy);
  region.dataset.exportMessage = normalized;
  region.dataset.exportKind = kind;
  region.dataset.exportPriority = politeness;
  const workspace = region.closest<HTMLElement>("[data-visualization-workspace]");
  const workspaceStateBusy = workspace
    ?.querySelector<HTMLElement>("[data-visualization-live-region]")
    ?.getAttribute("aria-busy") === "true";
  workspace?.setAttribute("aria-busy", String(busy || workspaceStateBusy));
  const nextSequence = (announcementSequences.get(region) ?? 0) + 1;
  announcementSequences.set(region, nextSequence);
  region.textContent = "";
  if (!suppressDuplicateAlert) {
    scheduleLiveRegionText(region, normalized, nextSequence);
  }
  return region;
}

/** Why an export failed, for "Export failed: …": the error's own message, or `fallback`, without trailing full stops. */
export function exportFailureMessage(error: unknown, fallback = "Unable to complete export"): string {
  const raw = error instanceof Error && error.message.trim() ? error.message.trim() : fallback;
  return raw.replace(/\.+$/u, "") || fallback;
}

/** Announce a failed export, assertively, as "Export failed: <reason>." */
export function announceExportFailure(error: unknown, root: ParentNode = document): void {
  announceVisualizationExport(`Export failed: ${exportFailureMessage(error)}.`, root, {
    politeness: "assertive",
    isError: true,
  });
}
