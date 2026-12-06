// Common files (scripts/plugins.ts): Atrium holds the originals, every other plugin a byte-for-byte
// copy at the same path. A copy that drifts, or a common file that pulls in a plugin's own module
// (which the copy could not reach inside the other plugin), fails here.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { test } from "node:test";
import ts from "typescript";
import { COMMON_FILES, COMMON_MARKER, ORIGIN, copyTargets, pluginRootPath, repoRoot, strayCopies } from "../scripts/plugins.ts";

const originRoot = pluginRootPath(ORIGIN);

test("the common file list names existing Atrium files, each once", () => {
  assert.equal(new Set(COMMON_FILES).size, COMMON_FILES.length);
  assert.deepEqual(COMMON_FILES.filter((file) => !existsSync(join(originRoot, file))), []);
  assert.ok(copyTargets().length > 0, "at least one plugin holds copies");
});

test("every plugin's copy of a common file is byte-for-byte the original", () => {
  const problems: string[] = [];
  for (const file of COMMON_FILES) {
    const original = readFileSync(join(originRoot, file));
    for (const target of copyTargets()) {
      const path = join(pluginRootPath(target), file);
      const where = relative(repoRoot, path);
      if (!existsSync(path)) problems.push(`${where}: missing`);
      else if (!readFileSync(path).equals(original)) problems.push(`${where}: differs from ${file}`);
    }
  }
  assert.deepEqual(problems, [], "edit the Atrium original, then run npm run sync:common");
});

test("every common file starts with the common-file marker, so a leftover copy can be found", () => {
  assert.deepEqual(COMMON_FILES.filter((file) => !readFileSync(join(originRoot, file), "utf8").startsWith(COMMON_MARKER)), []);
});

test("no plugin keeps a common-file copy that COMMON_FILES no longer lists", () => {
  assert.deepEqual(strayCopies(), [], "delete the copy, or add its file back to COMMON_FILES");
});

/** Module specifiers a file imports or re-exports, type-only ones included. */
function importsOf(path: string): string[] {
  const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      found.push(node.moduleSpecifier.text);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      found.push(node.argument.literal.text);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) {
      found.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

test("common files import only host modules, Node built-ins and other common files", () => {
  const common = new Set(COMMON_FILES.map((file) => file.replace(/\.tsx?$/, "")));
  const problems: string[] = [];
  for (const file of COMMON_FILES) {
    for (const name of importsOf(join(originRoot, file))) {
      if (!/^\.{1,2}\//.test(name)) continue; // host modules and node:* are checked by runtime-imports
      const target = relative(originRoot, resolve(dirname(join(originRoot, file)), name)).split(sep).join("/").replace(/\.tsx?$/, "");
      if (!common.has(target)) problems.push(`${file}: ${name}`);
    }
  }
  assert.deepEqual(problems, [], "add the imported file to COMMON_FILES or keep it out of the common file");
});
