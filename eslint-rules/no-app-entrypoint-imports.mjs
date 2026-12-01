import path from "node:path";
import { fileURLToPath } from "node:url";

const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src");
const appRoot = path.join(sourceRoot, "app");
const entrypoint = /^(?:page|route)(?:\.[cm]?[jt]sx?)?$/;

function staticText(node) {
  if (typeof node?.value === "string") return node.value;
  if (node?.type === "TemplateLiteral" && node.expressions.length === 0) {
    return node.quasis[0].value.cooked;
  }
  return null;
}

/** Resolve source paths, rather than matching an import's spelling. */
function importsAppEntrypoint(specifier, importer) {
  const target = specifier.startsWith("@/")
    ? path.resolve(sourceRoot, specifier.slice(2))
    : specifier.startsWith(".")
      ? path.resolve(path.dirname(importer), specifier)
      : null;
  if (target === null) return false;
  const relative = path.relative(appRoot, target);
  return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`)
    && !path.isAbsolute(relative) && entrypoint.test(path.basename(target));
}

const noAppEntrypointImports = {
  meta: {
    type: "problem",
    schema: [],
    messages: {
      entrypoint: "Import shared feature controllers or server handlers, not Next page/route entrypoints in src/app.",
    },
  },
  create(context) {
    const importer = context.filename;
    function check(source) {
      const specifier = staticText(source);
      if (specifier !== null && importsAppEntrypoint(specifier, importer)) {
        context.report({ node: source, messageId: "entrypoint" });
      }
    }
    return {
      ImportDeclaration: (node) => check(node.source),
      ExportNamedDeclaration: (node) => check(node.source),
      ExportAllDeclaration: (node) => check(node.source),
      ImportExpression: (node) => check(node.source),
      CallExpression(node) {
        if (node.callee.type === "Identifier" && node.callee.name === "require") check(node.arguments[0]);
      },
      TSImportEqualsDeclaration(node) {
        if (node.moduleReference.type === "TSExternalModuleReference") check(node.moduleReference.expression);
      },
    };
  },
};

export default noAppEntrypointImports;
