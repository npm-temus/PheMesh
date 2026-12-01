import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

// Every test belongs to one environment. Only test/real-data/ needs a mounted
// release; all other suites run automatically in CI without a per-file list.
const aliases = {
  "@": fileURLToPath(new URL("./src", import.meta.url)),
  "server-only": fileURLToPath(new URL("./test/stubs/server-only.ts", import.meta.url)),
};

// Keep hermetic ui/node unit tests isolated from any developer-mounted ./data release.
// Individual tests that mount a fixture override process.env.PHEWEB_DATA_DIR explicitly,
// while the `data` project continues reading the real mounted release.
const ISOLATED_UNIT_DATA_DIR = fileURLToPath(
  new URL("./test/fixtures/__isolated_no_local_release__", import.meta.url),
);

export default defineConfig({
  plugins: [react()],
  resolve: { alias: aliases },
  test: {
    clearMocks: true,
    restoreMocks: true,
    projects: [
      {
        plugins: [
          react(),
          {
            // Node 22 omits this prefix-only builtin from builtinModules,
            // which Vitest 4 uses to externalize native imports in jsdom.
            // Keep the real SQLite implementation available to server helpers.
            name: "native-node-sqlite",
            enforce: "pre",
            resolveId(id) {
              if (id === "node:sqlite") return { id, external: true };
            },
          },
        ],
        resolve: { alias: aliases },
        test: {
          name: "ui",
          environment: "jsdom",
          env: { PHEWEB_DATA_DIR: ISOLATED_UNIT_DATA_DIR },
          setupFiles: ["./test/setup-vitest.ts"],
          include: ["src/**/*.test.{ts,tsx}"],
          clearMocks: true,
          restoreMocks: true,
        },
      },
      {
        resolve: { alias: aliases },
        test: {
          name: "node",
          environment: "node",
          env: { PHEWEB_DATA_DIR: ISOLATED_UNIT_DATA_DIR },
          include: ["test/**/*.test.{ts,tsx}"],
          exclude: ["test/real-data/**"],
          clearMocks: true,
          restoreMocks: true,
        },
      },
      {
        resolve: { alias: aliases },
        test: {
          name: "data",
          environment: "node",
          include: ["test/real-data/**/*.test.{ts,tsx}"],
          clearMocks: true,
          restoreMocks: true,
        },
      },
    ],
  },
});
