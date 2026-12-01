import type { ReactNode } from "react";
import { AncestryProvider } from "@/components/AncestryProvider";
import { SAMPLE_ANCESTRIES } from "@/lib/ancestry-fixtures";

/**
 * Wraps a tree in the provider the site layout supplies, with the sample release's
 * strata: `render(ui, { wrapper: SampleAncestries })`. A client component that names
 * an ancestry reads it from there, so a test that asserts "Sri Lanka" needs this.
 */
export function SampleAncestries({ children }: { children: ReactNode }) {
  return <AncestryProvider ancestries={SAMPLE_ANCESTRIES}>{children}</AncestryProvider>;
}
