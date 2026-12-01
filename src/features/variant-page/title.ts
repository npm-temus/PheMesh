import { APP_TITLE } from "@/lib/constants";
import { canonicalVariantId, parseDecodedVariantId } from "@/lib/variants";
/** Takes a decoded identity; only the route adapter decodes URL segments. */
export function variantTitle(id: string): string {
  const parsed = parseDecodedVariantId(id);
  return parsed ? `${canonicalVariantId(parsed)} · ${APP_TITLE}` : APP_TITLE;
}
