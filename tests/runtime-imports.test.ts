import assert from "node:assert/strict";
import { dirname, relative, resolve, sep } from "node:path";
import { test } from "node:test";
import ts from "typescript";
import { pluginId, pluginRoot } from "./helpers/plugin-root.ts";

// Paseo supplies these modules even when a managed installation has no node_modules.
const hostModules = new Set([
  "@getpaseo/plugin",
  "@getpaseo/plugin/client",
  "@getpaseo/plugin/client/ui",
  "@getpaseo/plugin/server",
  "@getpaseo/plugin/server/acp",
  "@getpaseo/plugin/server/provider",
  "@getpaseo/plugin/server/usage",
  "@tanstack/react-query",
  "react",
  "react/jsx-runtime",
  "react-native",
  "zod",
]);

function moduleSpecifier(node: ts.Node): ts.Node | undefined {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return node.moduleSpecifier;
  if (ts.isExternalModuleReference(node)) return node.expression;
  if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) return node.argument.literal;
  if (ts.isCallExpression(node) &&
    (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(node.expression) && node.expression.text === "require"))) {
    return node.arguments[0];
  }
}

/** Runtime files of the plugin under test (ATRIUM_PLUGIN); nothing under plugins/ when that is Atrium. */
function runtimeFiles(): string[] {
  const files = ts.sys.readDirectory(
    pluginRoot, [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"], undefined,
    ["client/**/*", "server/**/*", "shared/**/*", "index.client.*", "index.server.*"],
  );
  assert.ok(files.length > 0, `${pluginId}: found runtime files under ${pluginRoot}`);
  return files;
}

function eachImport(visitImport: (file: string, name: string | undefined, where: string) => void): void {
  for (const file of runtimeFiles()) {
    const source = ts.createSourceFile(file, ts.sys.readFile(file)!, ts.ScriptTarget.Latest, true);
    const visit = (node: ts.Node): void => {
      const specifier = moduleSpecifier(node);
      if (specifier) {
        const name = ts.isStringLiteralLike(specifier) ? specifier.text : undefined;
        const { line } = source.getLineAndCharacterOfPosition(specifier.getStart(source));
        visitImport(file, name, `${relative(pluginRoot, file)}:${line + 1} ${name ?? specifier.getText(source)}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
}

test(`${pluginId}: runtime files import only Paseo host modules, relative paths and Node built-ins`, () => {
  const violations: string[] = [];
  eachImport((_file, name, where) => {
    if (!name || (!hostModules.has(name) && !/^(?:\.{1,2}\/|node:)/.test(name))) violations.push(where);
  });
  assert.deepEqual(violations, []);
});

// Paseo's compiler (compiler-build.ts directoryTarget) refuses a module outside the plugin root, or
// inside it but outside client/, server/, shared/ and the index.* entries. A plugin under plugins/
// therefore cannot reach Atrium's files; it carries copies (scripts/plugins.ts).
test(`${pluginId}: relative imports stay inside the plugin's client/, server/, shared/ and index files`, () => {
  const violations: string[] = [];
  eachImport((file, name, where) => {
    if (!name || !/^\.{1,2}\//.test(name)) return;
    const target = relative(pluginRoot, resolve(dirname(file), name)).split(sep).join("/");
    if (!/^(?:client|server|shared)\/|^index\.(?:client|server)(?:\.|$)/.test(target)) violations.push(where);
  });
  assert.deepEqual(violations, []);
});
