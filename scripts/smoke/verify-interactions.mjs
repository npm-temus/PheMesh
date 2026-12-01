import assert from "node:assert/strict";
import { TRAIT, LABEL } from "./fixture.mjs";
import { request } from "./http.mjs";

export async function verifyInteractions(server) {
  const get = (pathname) => request(server, pathname);
  const directory = await get("/datasets/clsa/interactions");
  assert.equal(directory.response.status, 200, directory.text);
  assert(directory.markup.includes("Interactions"));
  assert(directory.markup.includes(LABEL));
  const view = await get(`/datasets/clsa/interactions/${TRAIT}?term=sex&group=all-combined`);
  assert.equal(view.response.status, 200, view.text);
  assert(!view.markup.includes('id="__next_error__"'), "interaction page has no framework boundary");
  for (const expected of [LABEL, "ADD-INT_SNPxsex", "Interaction", "Source AF"]) {
    assert(view.markup.includes(expected), `interaction page lacks ${expected}`);
  }
  assert(view.markup.includes("Export"), "the interaction page exposes the shared export control");
  const snapshot = view.text.match(/snapshot-v1-[a-f0-9]{64}/)?.[0];
  assert(snapshot, "the interaction explorer receives its resolved result snapshot");
  const href = `/api/datasets/clsa/interactions/${TRAIT}/export?${new URLSearchParams({ term: "sex", group: "all-combined", snapshot })}`;
  const result = await get(href);
  assert.equal(result.response.status, 200, result.text);
  const exported = JSON.parse(result.text);
  assert.equal(exported.analysis.effectKind, "interaction");
  assert.equal(exported.analysis.sourceTest, "ADD-INT_SNPxsex");
  assert.equal(exported.analysis.interaction, "sex");
  assert.equal(exported.rows[0].beta, -1.5, "interaction export cannot reuse additive coefficients");
  assert.equal(exported.rows[0].samples, 977, "interaction per-row N preserved");
  assert.equal(exported.coverage.completeGwas, false);
  assert.equal(exported.coverage.rangeVariantCounts, null);
  assert.equal(exported.ranges.length, 1);
  assert.match(exported.provenance.snapshotId, /^snapshot-v1-[a-f0-9]{64}$/);
  const stale = new URL(href, server.origin);
  stale.searchParams.set("snapshot", `snapshot-v1-${"0".repeat(64)}`);
  assert.equal((await get(stale.pathname + stale.search)).response.status, 409);
  const invalidGroup = await get(`/datasets/clsa/interactions/${TRAIT}?term=sex&group=all-female`);
  assert.equal(invalidGroup.response.status, 200);
  assert(invalidGroup.markup.includes("not supplied"), "undeclared interaction group has an explicit unavailable state");
  assert(!invalidGroup.markup.includes("Interaction Manhattan plot"), "undeclared group cannot substitute an additive plot");
}
