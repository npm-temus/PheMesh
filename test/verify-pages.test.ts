import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { describe, expect, it } from "vitest";

import { mountPageProviders } from "../scripts/verify-pages.mjs";
import { AncestryProvider, useAncestries } from "@/components/AncestryProvider";
import { pooledNotIndependentSentence } from "@/lib/ancestry";
import { SAMPLE_ANCESTRIES, SECOND_RELEASE_ANCESTRIES } from "@/lib/ancestry-fixtures";

/** Uses the same contexts that a client component in a verified page reads. */
function PageProbe() {
  const ancestries = useAncestries();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const router = useRouter();
  if (!router) throw new Error("Page verification needs an app router");
  const ancestry = searchParams.get("ancestry") ?? "";
  return createElement("main", null,
    createElement("h1", null, pathname),
    createElement("span", { style: { color: ancestries.color(ancestry) } }, ancestries.label(ancestry)),
    createElement("p", null, pooledNotIndependentSentence(ancestries)),
  );
}

describe("the page verification harness", () => {
  it("supplies the layout's actual ancestry provider alongside the Next router contexts", () => {
    const markup = renderToStaticMarkup(mountPageProviders(createElement(PageProbe), "/gene/HBB?ancestry=srilanka", {
      AncestryProvider,
      ancestries: SAMPLE_ANCESTRIES,
    }));

    expect(markup).toContain("<h1>/gene/HBB</h1>");
    expect(markup).toContain('<span style="color:#2ca02c">Sri Lanka</span>');
    expect(markup).toContain("All-mega pools the other three, so it is not an independent replication.");
  });

  it("uses the active release's metadata when its names and pooled stratum differ", () => {
    const markup = renderToStaticMarkup(mountPageProviders(createElement(PageProbe), "/gene/HBB?ancestry=trans", {
      AncestryProvider,
      ancestries: SECOND_RELEASE_ANCESTRIES,
    }));

    expect(markup).toContain('<span style="color:#5b6b7a">Trans-ethnic</span>');
    expect(markup).toContain("Trans-ethnic pools the other three, so it is not an independent replication.");
    expect(markup).not.toContain("All-mega");
  });
});
