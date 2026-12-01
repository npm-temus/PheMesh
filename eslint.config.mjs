import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import noAppEntrypointImports from "./eslint-rules/no-app-entrypoint-imports.mjs";

const NO_SCRIPT_IMPORTS = {
  group: ["**/scripts/**"],
  message:
    "src/ must not import from scripts/. Move shared helpers into src/lib/ and let scripts/ import them from there.",
};

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "site/**",
    ".venv/**",
    "next-env.d.ts",
    ".worktrees/**",
    // Native Rust ingestion tooling and deployment manifests have their own checks.
    "tools/**",
    "deploy/**",
    // Generated preview bundles and local scratch files are also ignored by Git.
    ".tmp/**",
  ]),
  // The app must never import from scripts/. Shared contracts and runtime
  // helpers live under src/lib/; scripts/ imports from src/lib/, not the
  // reverse, so script changes cannot break app builds or introduce cycles.
  {
    files: ["src/**/*.{ts,tsx,mts,mjs,js}"],
    rules: {
      "no-restricted-imports": ["error", { patterns: [NO_SCRIPT_IMPORTS] }],
    },
  },
  {
    files: ["src/**/*.{ts,tsx,mts,mjs,js}"],
    ignores: ["**/*.test.*"],
    plugins: {
      architecture: { rules: { "no-app-entrypoint-imports": noAppEntrypointImports } },
    },
    rules: {
      "architecture/no-app-entrypoint-imports": "error",
    },
  },
  {
    files: ["src/lib/**/*.{ts,tsx,mts,mjs,js}"],
    ignores: ["**/*.test.*"],
    rules: {
      // Replaces, not extends, the setting above, so it repeats the scripts/ pattern.
      "no-restricted-imports": ["error", { patterns: [
        NO_SCRIPT_IMPORTS,
        { group: ["@/features/**", "**/features/**", "@/app/**"], message: "The data and domain layers cannot depend on features or route entrypoints." },
      ] }],
    },
  },
]);

export default eslintConfig;
