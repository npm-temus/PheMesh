import { APP_TITLE } from "@/lib/constants";
/** Takes a decoded identity; only the route adapter decodes URL segments. */
export function phenotypeTitle(trait: string, labelFor: (trait: string) => string | null | undefined): string {
  const label = labelFor(trait)?.trim();
  return label ? `${label} · ${APP_TITLE}` : APP_TITLE;
}
