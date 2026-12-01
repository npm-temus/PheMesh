#!/usr/bin/env node
/** Run against the final, quiescent mounted tree before making it immutable. */
import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";

const root = path.resolve(process.argv[2] || process.env.PHEWEB_DATA_DIR || "./data");
const files = [];

async function add(relative) {
  const file = path.join(root, relative);
  const before = await fs.lstat(file);
  if (before.isSymbolicLink()) throw new Error(`Publication inputs must not be symbolic links: ${relative}`);
  if (before.isDirectory()) {
    for (const name of (await fs.readdir(file)).sort()) await add(path.join(relative, name));
    return;
  }
  if (!before.isFile()) throw new Error(`Publication input is not a regular file: ${relative}`);
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  const after = await fs.stat(file);
  if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) {
    throw new Error(`Publication input changed while hashing: ${relative}`);
  }
  files.push({ path: relative.split(path.sep).join("/"), sha256: hash.digest("hex"), size: after.size, mtimeMs: after.mtimeMs, ctimeMs: after.ctimeMs });
}

async function resolveArtifactsDir() {
  for (const candidate of ["release", "generated-by-pheweb"]) {
    try {
      const stat = await fs.lstat(path.join(root, candidate));
      if (stat.isSymbolicLink() || stat.isDirectory()) return candidate;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }
  throw new Error(`Missing release/ (or legacy generated-by-pheweb/) directory under ${root}`);
}

try {
  const artifactsDir = await resolveArtifactsDir();
  for (const name of ["pheno-list.json", artifactsDir]) await add(name);
  for (const name of ["dataset.json", "ancestries.json", "config.py"]) {
    try { await add(name); } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const manifest = { schemaVersion: 1, algorithm: "sha256", immutable: true, createdAt: new Date().toISOString(), files };
  const text = `${JSON.stringify(manifest, null, 2)}\n`;
  if (Buffer.byteLength(text) > 16 * 1024 * 1024 || files.length > 100_000) throw new Error("Publication manifest exceeds reader limits");
  const temporary = path.join(root, `.release-manifest-${process.pid}.tmp`);
  await fs.writeFile(temporary, text, { flag: "wx" });
  await fs.rename(temporary, path.join(root, "release-manifest.json"));
  process.stdout.write(`Created release-manifest.json for ${files.length} files. Freeze this tree before serving it.\n`);
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
