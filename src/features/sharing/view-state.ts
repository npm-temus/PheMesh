import type { SearchParamRecord } from "@/features/visualizations-next/contracts";
import { canonicalVariantId, parseDecodedVariantId } from "@/lib/variants";
import { toSearchParams } from "@/lib/search-params";

export type ViewSearchParams = SearchParamRecord | URLSearchParams;
export const SHARED_VIEW_VERSION = "1";
export const INVALID_VIEW_NOTICE = "Some settings in this shared link were invalid and were reset. The valid settings are shown.";
export const UNSUPPORTED_VIEW_NOTICE = "This link uses an unsupported view version. It opened with the default view settings.";

/** Only an explicit, supported version restores client settings. Old links keep their existing meaning. */
export function readViewFields(input: ViewSearchParams, fields: readonly string[]) {
  const params = toSearchParams(input);
  const values = new URLSearchParams();
  let invalid = false;
  for (const key of ["view", ...fields]) {
    const cells = params.getAll(key);
    if (cells.length > 1) invalid = true;
    if (cells.length === 1) values.set(key, cells[0]);
  }
  const requested = params.has("view");
  const supported = requested && values.get("view") === SHARED_VIEW_VERSION;
  return { values, requested, supported, invalid };
}

const MAX_SHARED_VARIANT_LENGTH = 2048;

export function sharedVariant(value: string | null, chrom?: string): string | null {
  if (!value || value.length > MAX_SHARED_VARIANT_LENGTH) return null;
  const parsed = parseDecodedVariantId(value);
  return parsed && (chrom === undefined || parsed.chrom === chrom) ? canonicalVariantId(parsed) : null;
}

export function sharedPage(value: string | null): number | null {
  if (value === null || !/^[1-9][0-9]{0,5}$/.test(value)) return null;
  return Number(value);
}

export function sharedSnapshot(value: string | null): string | null {
  return value !== null && /^[a-z0-9._:-]{1,160}$/i.test(value) ? value : null;
}

export function sourceChangedNotice(expected: string | null | undefined, actual: string | null | undefined): string | null {
  return expected && actual && expected !== actual
    ? "The source results have changed since this link was copied. This view shows the currently available results."
    : null;
}
