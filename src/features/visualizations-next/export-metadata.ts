import {
  createVisualizationMetadata,
  type VisualizationMetadata,
} from "@/features/visualizations-next/contracts";

export type ExportFormat = "png" | "svg" | "csv" | "tsv" | "json";
export type ExportContentScope =
  | "source_rows"
  | "exact_eligible_rows"
  | "aggregate_bins"
  | "displayed_subset";

export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export type ExportContentMetadata = {
  scope: ExportContentScope;
  rowCount: number | null;
  truncated: boolean;
  rowLimit?: number;
  byteLimit?: number;
  parts?: readonly ExportContentPartMetadata[];
};

export type ExportContentPartMetadata = {
  name: string;
  scope: ExportContentScope;
  rowCount: number;
};

export type ExportRenderMetadata = {
  width: number;
  height: number;
  scale: number;
  devicePixelRatio: number;
};

export type ExportMetadata = {
  schemaVersion: "visualization-export-v1" | "visualization-export-v2";
  format: ExportFormat;
  releaseId: string;
  normalizedState: Readonly<Record<string, JsonValue>>;
  visualization: VisualizationMetadata;
  content: ExportContentMetadata;
  scientificParameters: Readonly<Record<string, JsonValue>>;
  render: ExportRenderMetadata | null;
};

export type CreateExportMetadataInput = Omit<ExportMetadata, "schemaVersion" | "render" | "scientificParameters"> & {
  scientificParameters?: Readonly<Record<string, JsonValue>>;
  render?: ExportRenderMetadata | null;
};

function assertPositiveFinite(value: number, field: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new TypeError(`${field} must be a positive finite number`);
  }
}

function assertOptionalLimit(value: number | undefined, field: string): void {
  if (value !== undefined && (!Number.isSafeInteger(value) || value <= 0)) {
    throw new TypeError(`${field} must be a positive finite safe integer`);
  }
}

function assertFiniteJson(value: JsonValue, path: string): void {
  if (typeof value === "number" && !Number.isFinite(value)) {
    throw new TypeError(`${path} must contain only finite numeric values`);
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertFiniteJson(item, `${path}[${index}]`));
  } else if (value !== null && typeof value === "object") {
    Object.entries(value).forEach(([key, item]) => assertFiniteJson(item, `${path}.${key}`));
  }
}

function sortJson(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return value.map(sortJson);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
        .map(([key, item]) => [key, sortJson(item)]),
    );
  }
  return value;
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

export function createExportMetadata(input: CreateExportMetadataInput): ExportMetadata {
  const releaseId = input.releaseId.trim();
  if (!releaseId) throw new TypeError("releaseId must not be empty");
  const visualization = createVisualizationMetadata(input.visualization);
  if (releaseId !== visualization.provenance.releaseId) {
    throw new TypeError("export releaseId must match visualization provenance releaseId");
  }

  const state = input.normalizedState as { [key: string]: JsonValue };
  assertFiniteJson(state, "normalizedState");

  if (input.content.rowCount !== null && (!Number.isSafeInteger(input.content.rowCount) || input.content.rowCount < 0)) {
    throw new TypeError("content.rowCount must be null or a nonnegative safe integer");
  }
  assertOptionalLimit(input.content.rowLimit, "content.rowLimit");
  assertOptionalLimit(input.content.byteLimit, "content.byteLimit");
  if (input.content.truncated && input.content.rowLimit === undefined && input.content.byteLimit === undefined) {
    throw new TypeError("truncated exports must declare a finite row or byte limit");
  }
  const parts = input.content.parts?.map((part, index) => {
    const name = part.name.trim();
    if (!name || /[\u0000-\u001f\u007f]/u.test(name)) {
      throw new TypeError(`content.parts[${index}].name must be non-empty safe text`);
    }
    if (!Number.isSafeInteger(part.rowCount) || part.rowCount < 0) {
      throw new TypeError(`content.parts[${index}].rowCount must be a nonnegative safe integer`);
    }
    return { name, scope: part.scope, rowCount: part.rowCount };
  });
  if (parts?.length === 1 && input.content.rowCount !== null && parts[0].rowCount !== input.content.rowCount) {
    throw new TypeError("content part row counts must reconcile with content.rowCount");
  }

  const scientificParameters = input.scientificParameters ?? {};
  assertFiniteJson(scientificParameters as { [key: string]: JsonValue }, "scientificParameters");

  const render = input.render ?? null;
  if ((input.format === "png" || input.format === "svg") && render === null) {
    throw new TypeError(`${input.format.toUpperCase()} export metadata requires render dimensions`);
  }
  if (render) {
    assertPositiveFinite(render.width, "render.width");
    assertPositiveFinite(render.height, "render.height");
    assertPositiveFinite(render.scale, "render.scale");
    assertPositiveFinite(render.devicePixelRatio, "render.devicePixelRatio");
  }

  return deepFreeze({
    schemaVersion: visualization.provenance.snapshotId ? "visualization-export-v2" : "visualization-export-v1",
    format: input.format,
    releaseId,
    normalizedState: sortJson(state) as Record<string, JsonValue>,
    visualization,
    content: { ...input.content, ...(parts ? { parts } : {}) },
    scientificParameters: sortJson(scientificParameters as { [key: string]: JsonValue }) as Record<string, JsonValue>,
    render: render ? { ...render } : null,
  });
}

export function serializeExportMetadata(metadata: ExportMetadata): string {
  return `${JSON.stringify(sortJson(metadata as unknown as JsonValue), null, 2)}\n`;
}
