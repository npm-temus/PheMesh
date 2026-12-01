import assert from "node:assert/strict";
import { LABEL, REGION, ROWS, TRAIT, VARIANT } from "./fixture.mjs";
import { request } from "./http.mjs";

export async function verifyComparisons(server, scenario = "absent") {
  const get = (pathname) => request(server, pathname);
  for (const mode of ["region", "miami"]) {
    const params = new URLSearchParams({ mode, trait: TRAIT, left: "all-combined", right: "european-female", ...(mode === "region" ? { region: REGION } : {}) });
    const api = "/api/datasets/clsa/comparison";
    const loaded = await get(`${api}?${params}`);
    assert.equal(loaded.response.status, 200, loaded.text);
    const result = JSON.parse(loaded.text);
    assert.equal(result.datasetId, "clsa");
    assert.equal(result.genomeBuild, "GRCh38");
    assert.equal(result.rows.length, ROWS.length);
    assert(result.panels.every((panel) => panel.status === "ready"), "both explicitly requested groups are ready");
    assert(result.panels.every((panel) => panel.identity.effectKind === "additive"));
    assert(result.rows.find((row) => row.id === VARIANT).stats.every((stat) => stat.af === 0.8));
    const page = await get(`/datasets/clsa/compare/${TRAIT}${mode === "region" ? `/${encodeURIComponent(REGION)}` : ""}?left=all-combined&right=european-female`);
    assert.equal(page.response.status, 200, page.text.slice(0, 1000));
    assert(!page.text.includes('id="__next_error__"'), "comparison page avoids the framework boundary");
    assert(page.text.includes(LABEL));
    params.set("snapshot", result.snapshot.snapshotId);
    params.set("format", "json");
    const exported = await get(`${api}/export?${params}`);
    assert.equal(exported.response.status, 200, exported.text);
    const payload = JSON.parse(exported.text);
    assert.equal(payload.rows.length, ROWS.length);
    assert.equal(payload.rows[0].left_test, "ADD");
    assert.equal(payload.rows[0].right_test, "ADD");
    assert.equal(payload.metadata.snapshot.snapshotId, result.snapshot.snapshotId);
    params.set("snapshot", `snapshot-v1-${"0".repeat(64)}`);
    assert.equal((await get(`${api}/export?${params}`)).response.status, 409);
  }
  const partial = await get(`/api/datasets/clsa/comparison?${new URLSearchParams({ mode: "region", trait: TRAIT, left: "all-combined", right: "not-declared", region: REGION })}`);
  assert.equal(partial.response.status, 200, partial.text);
  const result = JSON.parse(partial.text);
  assert.equal(result.panels[0].status, "ready");
  assert.equal(result.panels[1].status, "unavailable");
  assert(result.rows.every((row) => row.stats[1] === null), "missing evidence remains missing");
  const localComparison = await get(`/api/comparison?${new URLSearchParams({ mode: "miami", trait: TRAIT, left: "one", right: "two" })}`);
  const expectedLocalStatus = scenario === "valid" ? 200 : scenario === "invalid" ? 400 : 503;
  assert.equal(localComparison.response.status, expectedLocalStatus, `local comparison reports ${expectedLocalStatus} for ${scenario} local data`);
}
