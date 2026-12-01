import assert from "node:assert/strict";
import { ANCESTRY, TRAIT, VARIANT, REGION, ROWS } from "./fixture.mjs";

/** Exercise the actual built route, proxy, and native readers. */
export async function verifyPheweb2Api(server) {
  const canonical = await fetch(`${server.origin}/phenotypes/?ancestry=${ANCESTRY}`, { redirect: "manual", signal: AbortSignal.timeout(20_000) });
  assert.equal(canonical.status, 308, "existing pages retain their canonical trailing-slash redirect");
  const destination = new URL(canonical.headers.get("location"), server.origin);
  assert.equal(destination.pathname, "/phenotypes");
  assert.equal(destination.searchParams.get("ancestry"), ANCESTRY);
  await canonical.body?.cancel();
  const call = async (path, init = {}) => {
    const response = await fetch(`${server.origin}/api/v1${path}`, {
      ...init, redirect: "manual", signal: AbortSignal.timeout(20_000),
      headers: { ...init.headers },
    });
    assert.equal(response.headers.get("cache-control"), "private, no-store", `private ${path}`);
    assert(response.headers.get("vary")?.toLowerCase().includes("cookie"), `cookie-varying ${path}`);
    return response;
  };
  const json = async (path) => {
    const response = await call(path);
    const body = await response.text();
    assert.equal(response.status, 200, `${path}: ${body}`);
    return JSON.parse(body);
  };
  const catalog = await json("/phenotypes/");
  assert.equal(catalog.length, 1);
  assert.equal(catalog[0].phenocode, TRAIT);
  assert.deepEqual(catalog[0].stratification, { ancestry: ANCESTRY });
  assert.deepEqual(await json("/variant/stratification_list"), [ANCESTRY]);
  const plot = await json(`/phenotypes/${TRAIT}/.${ANCESTRY}/manhattan`);
  assert.equal(plot.unbinned_variants.length, ROWS.length, "native prepared JSON is served");
  const filterResponse = await call(`/phenotypes/${TRAIT}/${ANCESTRY}/filter?min_maf=.1&max_maf=.3&indel=false`);
  assert.equal(filterResponse.status, 200);
  assert.equal(filterResponse.headers.get("x-pheweb2-coverage"), "strongest-100000");
  const filtered = await filterResponse.json();
  assert.deepEqual(filtered.unbinned_variants.map((row) => row.pos).sort((a, b) => a - b), [200, 400], "MAF folds AF .8 while the UI source-AF contract remains independent");
  assert.equal(filtered.weakest_pval, .5, "weakest p-value describes the entire supplied strongest table");
  const region = await json(`/phenotypes/${TRAIT}/${ANCESTRY}/region/${encodeURIComponent(REGION)}`);
  assert.equal(region.data.position.length, ROWS.length);
  assert.equal(region.data.af[region.data.position.indexOf(400)], .8);
  const variant = await json(`/variant/${VARIANT.replaceAll(":", "-")}/${ANCESTRY}`);
  assert.equal(variant.phenos[0].pval, 1e-10);
  const gene = await json("/gene/SMOKE1");
  assert.equal(gene.gene, "SMOKE1");
  assert.deepEqual(await json("/gene/SMOKE1/gene_position"), ["1", 49, 800]);
  const suggestions = await json("/autocomplete?query=1-400");
  assert.equal(suggestions.suggestions[0].variant_id, "1-400-A-G");
  const batch = await call("/phenotypes/variants", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ [`${TRAIT}.${ANCESTRY}`]: [VARIANT] }) });
  assert.equal(batch.status, 200);
  assert.equal((await batch.json()).data[`${TRAIT}.${ANCESTRY}`][0].af, .8);
  const download = await call(`/phenotypes/${TRAIT}/${ANCESTRY}/download`, { headers: { "Accept-Encoding": "gzip" } });
  assert.equal(download.status, 200);
  assert.equal(download.headers.get("content-encoding"), "gzip");
  const tsv = await download.text();
  assert.equal(tsv.trimEnd().split("\n").length, ROWS.length + 1, "HTTP gzip transport preserves every native TSV row");
  assert(tsv.includes("\tNA\t"), "default download retains missing AF");
  const head = await call(`/phenotypes/${TRAIT}/${ANCESTRY}/download`, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), "");
  const invalid = await call(`/phenotypes/${TRAIT}/${ANCESTRY}/manhattan?min_maf=.1`);
  assert.equal(invalid.status, 400, "query options cannot be silently ignored");
}
