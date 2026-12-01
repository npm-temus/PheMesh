import type { ExportMetadata } from "@/features/visualizations-next/export-metadata";
import {
  createBrowserProvenanceMeasurementSession,
  portableSvgBlob,
  preflightSvgExportDetail,
  resolveSvgExportLayout,
  waitForExportFonts,
  type ProvenanceTextMeasurer,
} from "@/features/visualizations-next/export/svg-export";

export const MAX_CANVAS_EXPORT_PIXELS = 40_000_000;

export type CanvasExportBrowser = Readonly<{
  createCanvas: () => HTMLCanvasElement;
  createImage: () => HTMLImageElement;
  createObjectURL: (blob: Blob) => string;
  revokeObjectURL: (url: string) => void;
  getComputedStyle: (element: Element) => CSSStyleDeclaration;
  fontsReady?: Promise<unknown>;
  measureProvenanceText?: ProvenanceTextMeasurer;
}>;

export type RenderCanvasPngInput = Readonly<{
  canvas: HTMLCanvasElement;
  svgOverlay: SVGSVGElement;
  metadata: ExportMetadata;
  scale: 1 | 2;
  background?: string;
  browser?: CanvasExportBrowser;
}>;

function defaultBrowser(targetDocument: Document): CanvasExportBrowser {
  const targetWindow = targetDocument.defaultView;
  if (!targetWindow || typeof targetWindow.Image === "undefined") {
    throw new TypeError("Canvas export requires a browser environment");
  }
  return {
    createCanvas: () => targetDocument.createElement("canvas"),
    createImage: () => new targetWindow.Image(),
    createObjectURL: (blob) => targetWindow.URL.createObjectURL(blob),
    revokeObjectURL: (url) => targetWindow.URL.revokeObjectURL(url),
    getComputedStyle: (element) => targetWindow.getComputedStyle(element),
  };
}

function encodePng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("The PNG encoder returned no Blob"));
    }, "image/png");
  });
}

async function loadSvgImage(image: HTMLImageElement, source: string): Promise<void> {
  if (typeof image.decode === "function") {
    image.src = source;
    try {
      await image.decode();
    } catch (error) {
      throw new Error("Could not decode the SVG overlay for PNG export", { cause: error });
    }
    return;
  }

  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error("Could not decode the SVG overlay for PNG export"));
    image.src = source;
  });
}

export async function renderCanvasPng(input: RenderCanvasPngInput): Promise<Blob> {
  if (input.metadata.format !== "png") {
    throw new TypeError("Canvas export requires PNG export metadata");
  }
  if (input.scale !== 1 && input.scale !== 2) {
    throw new TypeError("Canvas export scale must be 1 or 2");
  }
  const render = input.metadata.render;
  if (!render) throw new TypeError("PNG export metadata requires render dimensions");
  if (render.scale !== input.scale) {
    throw new TypeError("PNG export scale must match the declared metadata scale");
  }
  const preflight = preflightSvgExportDetail(input.svgOverlay, input.metadata);
  if (input.canvas.width <= 0 || input.canvas.height <= 0) {
    throw new TypeError("Source Canvas must have positive backing-store dimensions");
  }
  const background = (input.background ?? "#ffffff").trim();
  if (!background || /[\u0000-\u001f\u007f]/u.test(background)) {
    throw new TypeError("PNG export background must be safe non-empty text");
  }

  const ownerDocument = input.svgOverlay.ownerDocument;
  const browser = input.browser ?? defaultBrowser(ownerDocument);
  await (browser.fontsReady ?? waitForExportFonts(ownerDocument));
  const measurementSession = browser.measureProvenanceText
    ? null
    : createBrowserProvenanceMeasurementSession(ownerDocument);
  try {
    const measureProvenanceText = browser.measureProvenanceText ?? measurementSession!.measureProvenanceText;
    const layout = resolveSvgExportLayout(input.svgOverlay, input.metadata, measureProvenanceText, preflight);
    const viewBox = layout.chart;
    const pixelWidth = Math.round(layout.width * input.scale);
    const pixelHeight = Math.round(layout.height * input.scale);
    const pixelCount = pixelWidth * pixelHeight;
    if (
      !Number.isSafeInteger(pixelWidth) || pixelWidth <= 0 ||
      !Number.isSafeInteger(pixelHeight) || pixelHeight <= 0 ||
      !Number.isSafeInteger(pixelCount) || pixelCount > MAX_CANVAS_EXPORT_PIXELS
    ) {
      throw new RangeError(`PNG export exceeds the ${MAX_CANVAS_EXPORT_PIXELS.toLocaleString("en-US")} pixel budget`);
    }

    const destination = browser.createCanvas();
    destination.width = pixelWidth;
    destination.height = pixelHeight;
    try {
      const context = destination.getContext("2d");
      if (!context) throw new Error("A Canvas2D context is required for PNG export");
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.fillStyle = background;
      context.fillRect(0, 0, pixelWidth, pixelHeight);
      context.drawImage(
        input.canvas,
        0,
        0,
        input.canvas.width,
        input.canvas.height,
        0,
        layout.headerHeight * input.scale,
        pixelWidth,
        viewBox.height * input.scale,
      );

      const overlayBlob = portableSvgBlob({
        svg: input.svgOverlay,
        metadata: input.metadata,
        getComputedStyle: browser.getComputedStyle,
        measureProvenanceText,
        provenanceMeasurementMethod: measurementSession?.method ?? "injected",
        resolvedLayout: layout,
      });
      const overlayUrl = browser.createObjectURL(overlayBlob);
      try {
        const image = browser.createImage();
        await loadSvgImage(image, overlayUrl);
        context.drawImage(image, 0, 0, pixelWidth, pixelHeight);
      } finally {
        browser.revokeObjectURL(overlayUrl);
      }
      return await encodePng(destination);
    } finally {
      destination.width = 0;
      destination.height = 0;
    }
  } finally {
    measurementSession?.dispose();
  }
}
