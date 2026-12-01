import path from "node:path";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

// Exercise the real flat config as well as the rule: tests are exempt and the
// production rule must survive the more specific src/lib configuration.
const eslint = new ESLint({ cwd: process.cwd() });
const ruleId = "architecture/no-app-entrypoint-imports";

async function violations(code: string, filename = "src/features/boundary-fixture.ts") {
  const [result] = await eslint.lintText(code, { filePath: path.resolve(filename) });
  return result.messages.filter((message) => message.ruleId === ruleId);
}

describe("production imports of Next entrypoints", () => {
  it.each([
    'import page from "@/app/(site)/(local)/page"; export default page;',
    'import page from "../app/(site)/(local)/page.tsx"; export default page;',
    'import page from "../features/../app/(site)/(local)/page"; export default page;',
    'export { GET } from "../app/api/health/route";',
    'export * from "../app/api/health/route.ts";',
    'const route = import("../app/api/health/route"); export default route;',
    'const page = import(`../app/(site)/(local)/page`); export default page;',
    'const route = require("../app/api/health/route"); export default route;',
    'import route = require("../app/api/health/route"); export default route;',
  ])("rejects an entrypoint dependency regardless of its import spelling: %s", async (code) => {
    expect(await violations(code, "src/lib/boundary-fixture.ts")).toHaveLength(1);
  });

  it("resolves a route-relative import from another app page", async () => {
    expect(await violations('export { default } from "../about/page";', "src/app/(site)/(local)/top-hits/page.tsx"))
      .toHaveLength(1);
  });

  it.each([
    'export { default } from "@/features/site-pages/home/page";',
    'export { default } from "./site-pages/home/page.tsx";',
    'export { default } from "@/features/server/route";',
    'export { default } from "../app/shared/Helper";',
    'export { default } from "@/app/shared/Helper";',
  ])("allows shared modules even when a controller is named page or route: %s", async (code) => {
    expect(await violations(code)).toHaveLength(0);
  });

  it("allows tests to import the actual entrypoint they exercise", async () => {
    expect(await violations('export { default } from "./page";', "src/app/(site)/(local)/about/page.test.tsx"))
      .toHaveLength(0);
  });
});
