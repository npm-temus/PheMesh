import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const TEST_FILE = /\.test\.(?:[cm]?[jt]sx?)$/;

async function sourceTests(root, directory) {
  const entries = await fs.readdir(path.join(root, directory), { withFileTypes: true });
  const nested = await Promise.all(entries.map(async (entry) => {
    const relative = path.posix.join(directory, entry.name);
    if (entry.isDirectory()) return sourceTests(root, relative);
    return entry.isFile() && TEST_FILE.test(entry.name) ? [relative] : [];
  }));
  return nested.flat();
}

/** Compare Vitest's actual discovered files with the complete source inventory. */
export function validateTestInventory(files, specifications) {
  const expected = new Set(files);
  const discovered = new Map();
  const errors = [];
  for (const { file, project } of specifications) {
    const projects = discovered.get(file) ?? [];
    projects.push(project);
    discovered.set(file, projects);
    if (!expected.has(file)) errors.push(`Unexpected discovered test: ${file}`);
  }
  for (const file of files) {
    const projects = discovered.get(file) ?? [];
    const wanted = file.startsWith("src/") ? "ui" : file.startsWith("test/real-data/") ? "data" : "node";
    if (projects.length !== 1 || projects[0] !== wanted) {
      errors.push(`${file}: expected only ${wanted}, discovered ${projects.join(", ") || "nothing"}`);
    }
  }
  if (errors.length) throw new Error(`Test discovery is incomplete or overlaps:\n${errors.join("\n")}`);
}

export async function verifyTestDiscovery(root = process.cwd()) {
  // Globbing specifications does not import test modules, so collecting the data
  // project's inventory never reads a release or executes its module-level code.
  const { createVitest } = await import("vitest/node");
  const vitest = await createVitest("test", { root, run: true, watch: false });
  try {
    const files = (await Promise.all([sourceTests(root, "src"), sourceTests(root, "test")])).flat().sort();
    const specifications = (await vitest.globTestSpecifications()).map((specification) => ({
      file: path.relative(root, specification.moduleId).split(path.sep).join("/"),
      project: specification.project.name,
    }));
    validateTestInventory(files, specifications);
    const counts = Object.fromEntries(["ui", "node", "data"].map((name) => [
      name, specifications.filter(({ project }) => project === name).length,
    ]));
    console.log(`Every test discovered exactly once: ${JSON.stringify(counts)}`);
    return counts;
  } finally {
    await vitest.close();
  }
}

const isMain = process.argv[1] !== undefined
  && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) await verifyTestDiscovery();
