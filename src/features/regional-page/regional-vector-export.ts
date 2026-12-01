"use client";

import { blobExportAction, type ToolbarExportAction } from "@/features/visualizations-next/export/toolbar-actions";
import type { ExportMetadata } from "@/features/visualizations-next/export-metadata";

/**
 * What the plot publishes for the vector download: a function that writes the
 * scatter and the recombination curve as SVG markup from the plot's current
 * positions, or null when the window holds too many dots for a vector file.
 */
export type VectorLayers = () => string | null;

/**
 * A copy of the plot's drawing with the scatter and the curve in it, under everything
 * else, which is where the canvas sits on screen. The drawing is cloned, not changed:
 * the live plot never holds ten thousand extra nodes for the sake of a download.
 */
export function vectorCopyOf(source: SVGSVGElement, markup: string): SVGSVGElement {
  const copy = source.cloneNode(true) as SVGSVGElement;
  const layers = new DOMParser().parseFromString(`<svg xmlns="http://www.w3.org/2000/svg">${markup}</svg>`, "image/svg+xml");
  if (layers.getElementsByTagName("parsererror").length > 0) throw new TypeError("The plot's vector layers could not be read");
  const group = layers.documentElement.firstElementChild;
  if (!group || group.localName === "parsererror") throw new TypeError("The plot's vector layers could not be read");
  // Adopted, not imported: the parsed document is thrown away, so there is no reason to copy up to 50,000 nodes out of it.
  const adopted = copy.ownerDocument.adoptNode(group);
  const anchor = copy.querySelector("defs");
  if (anchor) anchor.after(adopted);
  else copy.prepend(adopted);
  return copy;
}

const SCATTER_LAYER = '[data-layer="regional-scatter"]';

/**
 * The shared exporter writes every element's computed style into the file as an inline `style`: seventeen
 * property reads and some 400 bytes per element. The scatter layer needs none of it. Each mark's paint is a
 * presentation attribute on its group (`vector-layers.ts`), so the computed style would only repeat it once per
 * dot, up to `VECTOR_POINT_LIMIT` times, which is most of the file and most of the time it takes to make. Anything
 * inside the layer reads as unstyled (`none`, an empty declaration); the axes and the text keep their real styles.
 */
export function withoutScatterStyles(
  compute: (element: Element) => CSSStyleDeclaration,
  none: CSSStyleDeclaration,
): (element: Element) => CSSStyleDeclaration {
  return (element) => (element.closest(SCATTER_LAYER) ? none : compute(element));
}

/**
 * "Plot · SVG": the plot as a vector file, with the same provenance header the PNG
 * has. It rides the shared export skeleton (generation, cancellation and the
 * announcements), and differs only in what it renders: the copy above, put in the
 * document off-screen for the length of the render so the exporter can read its
 * computed styles, and taken out again. Not hidden (`visibility`, `display`): the
 * exporter copies computed visibility into the file, and a hidden stage would write
 * a hidden drawing.
 */
export function regionalVectorExportAction(input: Readonly<{
  label: string;
  rootId: string;
  metadata: ExportMetadata;
  filename: string;
  /** Reads the plot's layers as they are when the action runs; see `VectorLayers`. */
  readLayers: VectorLayers;
}>): ToolbarExportAction {
  return blobExportAction(input, async (root, isCurrent) => {
    const source = root?.querySelector("svg");
    if (!(source instanceof SVGSVGElement)) throw new TypeError("Vector export stage is unavailable");
    const markup = input.readLayers();
    if (markup === null) throw new TypeError("This window holds too many variants for a vector file; use the PNG");
    const { renderVectorSvg } = await import("@/features/visualizations-next/export/svg-export");
    if (!isCurrent()) return null;
    const stage = document.createElement("div");
    stage.setAttribute("aria-hidden", "true");
    stage.style.cssText = "position:fixed;left:-100000px;top:0;pointer-events:none";
    stage.appendChild(vectorCopyOf(source, markup));
    document.body.appendChild(stage);
    try {
      return await renderVectorSvg({
        svg: stage.firstElementChild as SVGSVGElement,
        metadata: input.metadata,
        browser: { getComputedStyle: withoutScatterStyles((element) => window.getComputedStyle(element), document.createElement("div").style) },
      });
    } finally {
      stage.remove();
    }
  });
}
