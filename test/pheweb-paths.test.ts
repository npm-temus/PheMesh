import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLocalFixture, TRAIT, ANCESTRY } from "../scripts/smoke/fixture.mjs";
import {
  getPhewebPaths,
  hasLocalRelease,
  isNoValidRelease,
  LEGACY_GENERATED_DIR_NAME,
  localReleaseIdentity,
  RELEASE_DIR_NAME,
} from "@/lib/pheweb/paths";
import { openFullSeries } from "@/lib/pheweb/full-series";
import { getLocalDataset } from "@/lib/pheweb/local-dataset";

const directories: string[] = [];
const previousRoot = process.env.PHEWEB_DATA_DIR;

function clearPins() {
  for (const key of Object.getOwnPropertySymbols(globalThis)) {
    if (key.description?.startsWith("pheweb.")) Reflect.deleteProperty(globalThis, key);
  }
}

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  directories.push(dir);
  return dir;
}

function writeMinimalRelease(root: string, subdir: string): void {
  const dir = path.join(root, subdir);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(root, "pheno-list.json"), "[]");
  fs.writeFileSync(path.join(dir, "phenotypes.json"), "[]");
  fs.writeFileSync(path.join(dir, "top_hits.json"), "[]");
  fs.writeFileSync(path.join(dir, "matrix.tsv.gz"), "");
  fs.writeFileSync(path.join(dir, "matrix.tsv.gz.tbi"), "");
}

beforeEach(() => {
  clearPins();
});

afterEach(() => {
  clearPins();
  if (previousRoot === undefined) delete process.env.PHEWEB_DATA_DIR;
  else process.env.PHEWEB_DATA_DIR = previousRoot;
  for (const dir of directories.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("local release directory resolution", () => {
  it("resolves canonical release/ trees and records release/ paths in full-series manifests", async () => {
    const root = makeTempDir("pheweb-paths-release-");
    await createLocalFixture(root, { artifactsDir: RELEASE_DIR_NAME });
    process.env.PHEWEB_DATA_DIR = root;

    const paths = getPhewebPaths();
    expect(paths.generated).toBe(path.join(root, RELEASE_DIR_NAME));
    expect(paths.phenotypes).toBe(path.join(root, RELEASE_DIR_NAME, "phenotypes.json"));

    const opened = await openFullSeries(TRAIT, ANCESTRY, getLocalDataset());
    expect(opened).not.toBeNull();
    try {
      expect(opened!.manifest.source).toBe(`${RELEASE_DIR_NAME}/pheno_gz/${TRAIT}.gz`);
    } finally {
      await opened!.handle.close();
    }
  });

  it("falls back automatically to legacy generated-by-pheweb/ trees", async () => {
    const root = makeTempDir("pheweb-paths-legacy-");
    await createLocalFixture(root, { artifactsDir: LEGACY_GENERATED_DIR_NAME });
    process.env.PHEWEB_DATA_DIR = root;

    const paths = getPhewebPaths();
    expect(paths.generated).toBe(path.join(root, LEGACY_GENERATED_DIR_NAME));
    expect(paths.phenotypes).toBe(path.join(root, LEGACY_GENERATED_DIR_NAME, "phenotypes.json"));

    const opened = await openFullSeries(TRAIT, ANCESTRY, getLocalDataset());
    expect(opened).not.toBeNull();
    try {
      expect(opened!.manifest.source).toBe(`${LEGACY_GENERATED_DIR_NAME}/pheno_gz/${TRAIT}.gz`);
    } finally {
      await opened!.handle.close();
    }
  });

  it("prefers release/ when both release/ and generated-by-pheweb/ exist", () => {
    const root = makeTempDir("pheweb-paths-precedence-");
    writeMinimalRelease(root, RELEASE_DIR_NAME);
    writeMinimalRelease(root, LEGACY_GENERATED_DIR_NAME);
    process.env.PHEWEB_DATA_DIR = root;

    expect(getPhewebPaths().generated).toBe(path.join(root, RELEASE_DIR_NAME));
  });

  it("ignores a non-directory release file and falls back to legacy generated-by-pheweb/", () => {
    const root = makeTempDir("pheweb-paths-file-conflict-");
    writeMinimalRelease(root, LEGACY_GENERATED_DIR_NAME);
    fs.writeFileSync(path.join(root, RELEASE_DIR_NAME), "not-a-directory");
    process.env.PHEWEB_DATA_DIR = root;

    expect(getPhewebPaths().generated).toBe(path.join(root, LEGACY_GENERATED_DIR_NAME));

    const result = spawnSync(
      process.execPath,
      [path.resolve("scripts/create-release-manifest.mjs"), root],
      { encoding: "utf8" },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(localReleaseIdentity().releaseKind).toBe("manifest");
  });

  it("raises NO_VALID_RELEASE mentioning release/ and legacy generated-by-pheweb/ when unreadable", () => {
    const root = makeTempDir("pheweb-paths-empty-");
    process.env.PHEWEB_DATA_DIR = root;

    let caught: unknown;
    try {
      getPhewebPaths();
    } catch (error) {
      caught = error;
    }
    expect(isNoValidRelease(caught)).toBe(true);
    expect(String(caught)).toContain(`${RELEASE_DIR_NAME}/`);
    expect(String(caught)).toContain(`${LEGACY_GENERATED_DIR_NAME}/`);
  });

  it.each([RELEASE_DIR_NAME, LEGACY_GENERATED_DIR_NAME])(
    "publishes and verifies a SHA-256 release-manifest.json for %s/",
    (subdir) => {
      const root = makeTempDir(`pheweb-manifest-${subdir}-`);
      writeMinimalRelease(root, subdir);
      process.env.PHEWEB_DATA_DIR = root;

      const result = spawnSync(
        process.execPath,
        [path.resolve("scripts/create-release-manifest.mjs"), root],
        { encoding: "utf8" },
      );
      expect(result.status, result.stderr).toBe(0);
      expect(localReleaseIdentity().releaseKind).toBe("manifest");

      const manifest = JSON.parse(fs.readFileSync(path.join(root, "release-manifest.json"), "utf8")) as {
        files: Array<{ path: string }>;
      };
      expect(manifest.files.some((entry) => entry.path === `${subdir}/phenotypes.json`)).toBe(true);
    },
  );

  it("probes local release availability without pinning global state across PHEWEB_DATA_DIR changes", () => {
    const empty = makeTempDir("pheweb-paths-probe-empty-");
    process.env.PHEWEB_DATA_DIR = empty;
    expect(hasLocalRelease()).toBe(false);

    // A bare dataset.json without PheWeb release artifacts is not a mountable local dataset.
    fs.writeFileSync(path.join(empty, "dataset.json"), "{");
    expect(hasLocalRelease()).toBe(false);

    const canonical = makeTempDir("pheweb-paths-probe-release-");
    writeMinimalRelease(canonical, RELEASE_DIR_NAME);
    process.env.PHEWEB_DATA_DIR = canonical;
    expect(hasLocalRelease()).toBe(true);

    const legacy = makeTempDir("pheweb-paths-probe-legacy-");
    writeMinimalRelease(legacy, LEGACY_GENERATED_DIR_NAME);
    process.env.PHEWEB_DATA_DIR = legacy;
    expect(hasLocalRelease()).toBe(true);

    // Switching back to an unmounted directory immediately reports false without stale pinning.
    process.env.PHEWEB_DATA_DIR = empty;
    expect(hasLocalRelease()).toBe(false);
  });
});
