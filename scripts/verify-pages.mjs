/**
 * Render every local page against the ACTIVE release and print what a reader
 * would see.
 *
 * It calls shared feature controllers directly, exercising the PheWeb read
 * layer, tabix, SQLite, and the JSX. Actual Next route parsing, proxy rules,
 * and metadata are checked separately by the production HTTP smoke test.
 *
 * Requires a readable PheWeb tree. There is no build step and no activation:
 * point PHEWEB_DATA_DIR at a directory containing pheno-list.json and
 * release/ (or legacy generated-by-pheweb/), or leave it unset to use ./data.
 * CI does not run this — the tree is gitignored and 3.5 GB.
 *
 *   npm run verify:pages
 *
 * Pages needing an identifier resolve a real one from the active catalog, so
 * this works against any release rather than hardcoding dev-fixture values.
 *
 * The phenotype routes are held to more than "it rendered": the markup must carry
 * the trait's own <h1>, the plot card's "Manhattan plot" heading and the "Top
 * loci" heading. A page whose plot fell back to a typed `unavailable` notice, or
 * whose hero lost its title, still renders without throwing, so the render check
 * alone passes it. The other routes are only checked for rendering (or, where
 * noted, for the redirect they issue).
 */
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createJiti } from "jiti";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime.js";
// Next's own reader for the redirect the App Router raises as a thrown error;
// it answers null for anything that is not one, so a real crash still fails.
import { getURLFromRedirectError } from "next/dist/client/components/redirect.js";
import {
  PathnameContext,
  ReadonlyURLSearchParams,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime.js";

const REGION_FLANK_BP = 200_000;

/* The two sections a phenotype page is for, as `{ tag, text, id? }`. The plot
   heading is pinned to its id because its text alone is no proof: a page that
   fell back to a typed `unavailable` outcome can title that notice "Manhattan
   plot" too. `plot-heading` is the id only the plot card's own heading carries,
   as the target of its `aria-labelledby`. */
const PHENOTYPE_SECTIONS = [
  { tag: "h2", text: "Manhattan plot", id: "plot-heading" },
  { tag: "h2", text: "Top loci" },
];

function visibleText(markup) {
  return markup
    .replace(/<[^>]*>/g, " ")
    .replace(/&(lt|gt|amp|nbsp|#39|quot);/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// What React writes for text content, and the numeric form of the apostrophe.
const HTML_ENTITIES = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#x27;": "'", "&#39;": "'" };

const normalizeText = (text) => text.replace(/\s+/g, " ").trim();

/** Every `<tag>` element in the markup as `{ id, text }`: nested tags stripped, entities decoded. */
function elementsOf(markup, tag) {
  return [...markup.matchAll(new RegExp(`<${tag}\\b([^>]*)>([\\s\\S]*?)</${tag}>`, "g"))].map(([, attributes, inner]) => ({
    id: /\sid="([^"]*)"/.exec(attributes)?.[1] ?? null,
    text: normalizeText(inner.replace(/<[^>]*>/g, "").replace(/&(?:amp|lt|gt|quot|#x27|#39);/g, (entity) => HTML_ENTITIES[entity])),
  }));
}

/**
 * The wanted `{ tag, text, id? }` elements the markup does not carry, as readable
 * strings. Matched against the element itself, not anywhere in the markup:
 * "Manhattan plot" is also in the plot's aria-label.
 */
export function missingHeadings(markup, wanted = []) {
  return wanted.flatMap(({ tag, text, id }) => {
    const found = elementsOf(markup, tag);
    if (found.some((el) => el.text === normalizeText(text) && (id === undefined || el.id === id))) return [];
    const seen = found.map((el) => `"${el.text}"${el.id ? ` #${el.id}` : ""}`).join(", ") || "none";
    return [`<${tag}${id ? ` id="${id}"` : ""}> "${text}" (found <${tag}>: ${seen})`];
  });
}

export function verificationTargetFromTopHit(hit) {
  if (!Number.isSafeInteger(hit.pos) || hit.pos < 1) {
    throw new TypeError("the selected top hit must have a positive safe position");
  }
  /* PheWeb's `nearest_genes` is a LIST, and the plan below used to drop
     /gene/[name] when it was empty -- silently, since the "N/N pages rendered"
     tally then counted a smaller N. Two of the nine local pages are
     addressed only by a gene name, so an empty list means the run cannot verify
     what it claims to; fail loudly, the same way the pos guard above does. */
  const gene = hit.nearestGenes?.[0];
  if (typeof gene !== "string" || gene.trim() === "") {
    throw new TypeError(
      "the selected top hit must name a gene; /gene/[name] and " +
        "/region/[trait]/gene/[name] cannot be addressed without one",
    );
  }
  const variant = `${hit.chrom}:${hit.pos}:${hit.ref}:${hit.alt}`;
  const start = Math.max(1, hit.pos - REGION_FLANK_BP);
  const end = hit.pos + REGION_FLANK_BP;
  return {
    trait: hit.trait,
    // The label of THIS stratum's series, which is what the phenotype page's
    // <h1> shows when `?ancestry=` names it.
    traitLabel: hit.traitLabel,
    ancestry: hit.ancestry,
    gene,
    variant,
    region: `${hit.chrom}:${start}-${end}`,
  };
}

export async function resolveVerificationTarget(queries) {
  const [hit] = queries.getTopHits(1).rows;
  if (!hit) {
    throw new Error(
      "the data directory has no top hits, so the variant/gene/pheno/region pages " +
        "cannot be addressed; point PHEWEB_DATA_DIR at a tree with signal",
    );
  }
  const target = verificationTargetFromTopHit(hit);
  /* Without `?ancestry=` the phenotype page shows the first analysed stratum that
     returned an association (`pickAncestry`; the first analysed one when none did),
     which need not be the top hit's, and each stratum is its own pheno-list entry
     with its own label -- so the label to expect there is that series'. */
  const series = queries.getTraitSeries(hit.trait);
  const shown = series.find((row) => row.best !== null) ?? series[0];
  return { ...target, defaultTraitLabel: shown?.traitLabel ?? target.traitLabel };
}

export function buildVerificationPagePlan(target) {
  const traitSegment = encodeURIComponent(target.trait);
  const variantSegment = encodeURIComponent(target.variant);
  const regionSegment = encodeURIComponent(target.region);
  const geneSegment = encodeURIComponent(target.gene);
  // Feature controllers take decoded domain inputs. Actual Next route parsing,
  // proxy routing, and metadata are checked by test:smoke instead.
  return [
    { route: "/local", modulePath: "src/features/site-pages/home.tsx", exportName: "renderHomePage", props: {},
      expectHeadings: target.hasReleaseNotes ? [{ tag: "h2", text: "Release notes" }] : [] },
    { route: "/phenotypes", modulePath: "src/features/site-pages/phenotypes.tsx", exportName: "renderPhenotypesPage", props: { searchParams: {} } },
    { route: "/top-hits", modulePath: "src/features/site-pages/top-hits.tsx", exportName: "renderTopHitsPage", props: {} },
    { route: "/about", modulePath: "src/features/site-pages/about.tsx", exportName: "renderAboutPage", props: {} },
    { route: `/pheno/${traitSegment}`, modulePath: "src/features/phenotype-page/page.tsx", exportName: "renderTraitPage", props: { trait: target.trait },
      expectHeadings: [{ tag: "h1", text: target.defaultTraitLabel ?? target.traitLabel }, ...PHENOTYPE_SECTIONS] },
    { route: `/pheno/${traitSegment}?ancestry=${encodeURIComponent(target.ancestry)}`, modulePath: "src/features/phenotype-page/page.tsx", exportName: "renderTraitPage",
      props: { trait: target.trait, searchParams: { ancestry: target.ancestry } },
      expectHeadings: [{ tag: "h1", text: target.traitLabel }, ...PHENOTYPE_SECTIONS] },
    { route: `/gene/${geneSegment}`, modulePath: "src/features/gene-page/page.tsx", exportName: "renderGenePage", props: { name: target.gene, searchParams: {} } },
    // This legacy adapter only redirects; retaining its check catches encoding
    // mistakes in the redirect while all result views use their shared feature.
    { route: `/region/${traitSegment}/gene/${geneSegment}`, modulePath: "src/app/(site)/(local)/region/[trait]/gene/[name]/page.tsx", exportName: "default",
      props: { params: Promise.resolve({ trait: traitSegment, name: geneSegment }) }, expectRedirectTo: `/gene/${geneSegment}` },
    { route: `/variant/${variantSegment}`, modulePath: "src/features/variant-page/page.tsx", exportName: "renderVariantPage", props: { id: target.variant, searchParams: {} } },
    { route: `/region/${traitSegment}/${regionSegment}`, modulePath: "src/features/regional-page/page.tsx", exportName: "renderRegionPage",
      props: { trait: target.trait, region: target.region, searchParams: { ancestry: target.ancestry, focus: target.variant, sort: "position" } } },
  ];
}

/**
 * Mount the app-router contexts around a rendered page.
 *
 * The workspace pages (phenotype, gene, variant, region) embed client
 * components that call useRouter/usePathname/useSearchParams to keep chart state
 * in the URL. Under renderToStaticMarkup there is no router, so those hooks throw
 * "invariant expected app router to be mounted" and the four most important pages
 * in the browser could never be verified here. Providing the real contexts -- as
 * opposed to aliasing next/navigation to a stub -- keeps redirect() and
 * notFound() genuine, which this script depends on to classify pages.
 */
function mountRouter(element, route) {
  const [pathname, search = ""] = route.split("?");
  const router = {
    push: () => undefined,
    replace: () => undefined,
    back: () => undefined,
    forward: () => undefined,
    refresh: () => undefined,
    prefetch: async () => undefined,
  };
  return createElement(
    AppRouterContext.Provider,
    { value: router },
    createElement(
      PathnameContext.Provider,
      { value: pathname },
      createElement(
        SearchParamsContext.Provider,
        { value: new ReadonlyURLSearchParams(new URLSearchParams(search)) },
        element,
      ),
    ),
  );
}

/**
 * Calling a page directly skips its layout, including the ancestry context its
 * client components read. Use the real provider from the same module loader as
 * the page so they share a context, and supply the active release's metadata.
 */
export function mountPageProviders(element, route, { AncestryProvider, ancestries, DatasetProvider = null, localDataset = null }) {
  const body = createElement(AncestryProvider, { ancestries }, element);
  return mountRouter(DatasetProvider ? createElement(DatasetProvider, { localDataset }, body) : body, route);
}

export async function runPageVerification(projectRoot = process.cwd()) {
  const jiti = createJiti(import.meta.url, {
    alias: {
      "server-only": path.join(projectRoot, "node_modules/server-only/empty.js"),
      "@": path.join(projectRoot, "src"),
    },
    fsCache: false,
    jsx: { runtime: "automatic" },
  });
  const queries = jiti(path.join(projectRoot, "src/lib/pheweb/queries.ts"));
  const { AncestryProvider } = jiti(path.join(projectRoot, "src/components/AncestryProvider.tsx"));
  const { DatasetProvider } = jiti(path.join(projectRoot, "src/components/DatasetProvider.tsx"));
  const { getLocalDataset } = jiti(path.join(projectRoot, "src/lib/pheweb/local-dataset.ts"));
  const localDataset = getLocalDataset();
  const ancestryContext = { AncestryProvider, ancestries: queries.getAncestryInfos(), DatasetProvider, localDataset };
  const target = await resolveVerificationTarget(queries);
  const pages = buildVerificationPagePlan({ ...target, hasReleaseNotes: Boolean(localDataset.releaseNotesFile) });
  let failures = 0;
  for (const { route, modulePath, exportName, props, expectRedirectTo, expectHeadings } of pages) {
    try {
      const Page = jiti(path.join(projectRoot, modulePath))[exportName];
      let element;
      try {
        element = await Page({ ...props, dataset: localDataset });
      } catch (error) {
        const location = getURLFromRedirectError(error);
        if (location === null) throw error;
        if (expectRedirectTo === undefined) {
          throw new Error(`unexpectedly redirected to ${location}`);
        }
        // The page appends its own query string; the path is the assertion.
        const [pathname] = location.split("?");
        if (pathname !== expectRedirectTo) {
          throw new Error(
            `redirected to ${location}, expected the path ${expectRedirectTo}`,
          );
        }
        console.log(`\nok   ${route}  [redirect -> ${location}]`);
        continue;
      }
      if (expectRedirectTo !== undefined) {
        throw new Error(`expected a redirect to ${expectRedirectTo}, but the page rendered`);
      }
      const markup = renderToStaticMarkup(mountPageProviders(element, route, ancestryContext));
      if (markup.length === 0) throw new Error("rendered empty markup");
      const missing = missingHeadings(markup, expectHeadings);
      if (missing.length > 0) throw new Error(`markup lacks ${missing.join("; ")}`);
      console.log(`\nok   ${route}  [${markup.length} bytes]`);
      console.log(`     ${visibleText(markup).slice(0, 200)}`);
    } catch (error) {
      failures += 1;
      console.log(`\nFAIL ${route}\n     ${error?.message ?? error}`);
    }
  }
  console.log(`\n${pages.length - failures}/${pages.length} pages rendered`);
  return failures;
}

const isMain = process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain && await runPageVerification() > 0) process.exitCode = 1;
