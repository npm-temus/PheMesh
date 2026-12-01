import fs from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LOCAL_DATASET } from "@/lib/datasets";
import { getLocalDataset, localDatasetFile, parseLocalDatasetMetadata } from "./local-dataset";
import { getCatalog } from "./catalog";
import { loadDatasetReleaseNotes } from "@/lib/release-notes-source";
import { inlineText } from "@/lib/release-notes";

const metadata = {
  schemaVersion: 1,
  name: "Example cohort release 4",
  shortName: "Example R4",
  identityStatus: "confirmed",
  genomeBuild: "GRCh38",
  description: "A subset of traits from the documented Example cohort.",
  provenance: "Confirmed against the release 4 source manifest by the data custodian.",
  methods: [{ title: "Model", text: "Methods supplied by this dataset." }],
  releaseNotesFile: "notes/release-notes.md",
};
const scratch: string[] = [];
async function mount() {
  const root = await mkdtemp(path.join(tmpdir(), "pheweb-metadata-"));
  scratch.push(root);
  vi.stubEnv("PHEWEB_DATA_DIR", root);
  return root;
}
afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(scratch.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("local dataset provenance", () => {
  it("defaults to unverified local dataset metadata without asserting confirmed provenance", async () => {
    await mount();
    expect(getLocalDataset()).toEqual(LOCAL_DATASET);
    expect(getLocalDataset().identityStatus).toBe("unverified");
    expect(getLocalDataset()).toMatchObject({ name: "Local dataset", source: "local" });
  });

  it("reads branding, provenance, methods and notes configuration from the selected mount", async () => {
    const root = await mount();
    await writeFile(path.join(root, "dataset.json"), JSON.stringify(metadata));
    expect(getLocalDataset()).toMatchObject({ name: metadata.name, shortName: metadata.shortName, provenance: metadata.provenance, methods: metadata.methods, releaseNotesFile: metadata.releaseNotesFile, source: "local", id: "local" });
    expect(localDatasetFile(metadata.releaseNotesFile)).toBe(path.join(root, "notes/release-notes.md"));
  });

  it("does not retain branding from a previously mounted dataset", async () => {
    const root = await mount();
    await writeFile(path.join(root, "dataset.json"), JSON.stringify(metadata));
    expect(getLocalDataset().name).toBe(metadata.name);
    await mount();
    expect(getLocalDataset()).toEqual(LOCAL_DATASET);
  });

  it.each(["{", JSON.stringify({ ...metadata, genomeBuild: "GRCh37" }), JSON.stringify({ ...metadata, provenance: "" })])("blocks association reads for present invalid or incompatible metadata: %s", async (source) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const root = await mount();
    await writeFile(path.join(root, "dataset.json"), source);
    expect(getLocalDataset()).toMatchObject({ identityStatus: "unverified", genomeBuild: null });
    expect(() => getCatalog()).toThrow(/metadata is invalid or incompatible/);
  });

  it.each(["../release-notes.md", "/tmp/release-notes.md", "notes/../../release-notes.md", "notes/./release-notes.md", "notes\\release-notes.md"])("rejects notes outside the dataset: %s", (file) => {
    expect(() => parseLocalDatasetMetadata({ ...metadata, releaseNotesFile: file })).toThrow(/relative Markdown path/);
  });

  it("never presents repository sample release notes as the mounted dataset's notes", async () => {
    await mount();
    await expect(loadDatasetReleaseNotes(getLocalDataset())).resolves.toEqual({ releases: [], notices: [] });
  });

  it("loads only the notes explicitly bound to dataset metadata", async () => {
    const root = await mount();
    await writeFile(path.join(root, "release-notes.md"), "## v4 - 2026-10-20\n- Example cohort release 4: two supplied traits.\n");
    const dataset = parseLocalDatasetMetadata({ ...metadata, releaseNotesFile: "release-notes.md" });
    const loaded = await loadDatasetReleaseNotes(dataset);
    expect(loaded.releases).toHaveLength(1);
    expect(loaded.releases[0].version).toBe("v4");
    expect(loaded.releases[0].notes.map(inlineText)).toEqual(["Example cohort release 4: two supplied traits."]);
  });

  it("caches parsed dataset.json by stat identity and reflects edits or removal immediately", async () => {
    const root = await mount();
    const file = path.join(root, "dataset.json");
    await writeFile(file, JSON.stringify(metadata));
    const readSpy = vi.spyOn(fs, "readFileSync");
    try {
      const first = getLocalDataset();
      const second = getLocalDataset();
      expect(second).toBe(first);
      expect(readSpy.mock.calls.filter(([target]) => target === file)).toHaveLength(1);

      await writeFile(file, JSON.stringify({ ...metadata, name: "Updated Cohort Release 5" }));
      expect(getLocalDataset().name).toBe("Updated Cohort Release 5");
      expect(readSpy.mock.calls.filter(([target]) => target === file)).toHaveLength(2);

      await rm(file);
      expect(getLocalDataset()).toEqual(LOCAL_DATASET);
    } finally {
      readSpy.mockRestore();
    }
  });

  it("parses optional verified ancestryGroup, binaryEffectScale, defaultLdPopulation, modality, and examples/dataset.sample.json", () => {
    const sample = JSON.parse(fs.readFileSync(path.resolve("examples/dataset.sample.json"), "utf8"));
    expect(parseLocalDatasetMetadata(sample)).toMatchObject({
      name: "Local dataset",
      identityStatus: "unverified",
      ancestryGroup: "Unverified",
      overlapGroups: [],
      declaredDisjointPublic: false,
    });

    const configured = parseLocalDatasetMetadata({
      ...metadata,
      ancestryGroup: "Multi-ancestry",
      binaryEffectScale: "log_odds",
      defaultLdPopulation: "EAS",
      modality: "EHR & Disease",
      overlapGroups: [" ukb ", "finngen", "UKB"],
      declaredDisjointPublic: false,
    });
    expect(configured).toMatchObject({
      ancestryGroup: "Multi-ancestry",
      binaryEffectScale: "log_odds",
      defaultLdPopulation: "EAS",
      modality: "EHR & Disease",
      overlapGroups: ["ukb", "finngen"],
      declaredDisjointPublic: false,
    });

    const disjoint = parseLocalDatasetMetadata({
      ...metadata,
      declaredDisjointPublic: true,
    });
    expect(disjoint.declaredDisjointPublic).toBe(true);

    expect(() =>
      parseLocalDatasetMetadata({ ...metadata, ancestryGroup: "Martian" }),
    ).toThrow(/ancestryGroup/);
    expect(() =>
      parseLocalDatasetMetadata({ ...metadata, binaryEffectScale: "linear" }),
    ).toThrow(/binaryEffectScale/);
    expect(() =>
      parseLocalDatasetMetadata({ ...metadata, defaultLdPopulation: "XYZ" }),
    ).toThrow(/defaultLdPopulation/);
    expect(() =>
      parseLocalDatasetMetadata({ ...metadata, modality: "Other" }),
    ).toThrow(/modality/);
    expect(() =>
      parseLocalDatasetMetadata({ ...metadata, overlapGroups: "ukb" }),
    ).toThrow(/overlapGroups/);
    expect(() =>
      parseLocalDatasetMetadata({ ...metadata, overlapGroups: [""] }),
    ).toThrow(/overlapGroups/);
    expect(() =>
      parseLocalDatasetMetadata({ ...metadata, declaredDisjointPublic: "yes" }),
    ).toThrow(/declaredDisjointPublic/);
    expect(() =>
      parseLocalDatasetMetadata({
        ...metadata,
        overlapGroups: ["ukb"],
        declaredDisjointPublic: true,
      }),
    ).toThrow(/declaredDisjointPublic/);

    // Unknown or typo overlap group IDs must fail fast at metadata load time; custom:* is allowed.
    expect(() =>
      parseLocalDatasetMetadata({ ...metadata, overlapGroups: ["ukbb"] }),
    ).toThrow(/not a registered overlap group/i);
    expect(() =>
      parseLocalDatasetMetadata({ ...metadata, overlapGroups: ["finngen_r13"] }),
    ).toThrow(/not a registered overlap group/i);
    const customParsed = parseLocalDatasetMetadata({
      ...metadata,
      overlapGroups: ["Custom:Internal_Study-1"],
    });
    expect(customParsed.overlapGroups).toEqual(["custom:internal_study-1"]);
  });
});
