// The phone app runs plugin code in Hermes, which compiles `let`/`const` like `var`: a loop's
// binding is one variable for the whole function. A callback made inside a loop and called after
// the iteration (a timer, a subscription, a React state updater, a native measure) then sees the
// last iteration's value. On 2026-12-24 that crashed the sidebar on the phone ("WeakMap key must be
// an Object") and, earlier, stored every host's directory under the last host.
//
// This test finds functions created inside a loop that use a loop-scoped binding, in code that
// runs on the client. Callbacks that are called during the same iteration are listed below.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import ts from "typescript";

/** Called synchronously, or awaited before the loop goes on: safe even with one shared binding. */
const SYNC_CALLEES = new Set([
  "some", "every", "filter", "map", "find", "findIndex", "findLast", "forEach", "flatMap", "reduce", "sort", "includes",
  "pick", "setQueryData", "saveProjectGroups", "teamMapItems", "read", "stopConfirmedBackgroundWork",
]);
/** Local helpers declared in a loop and only called inside that iteration. */
const SYNC_LOCALS = new Set(["shared/panes/layout.ts:visit", "shared/team/view.ts:addSession"]);

function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files(path, out);
    else if (/\.tsx?$/.test(name) && !name.endsWith(".d.ts")) out.push(path);
  }
  return out;
}

const isLoop = (n: ts.Node) => ts.isForStatement(n) || ts.isForOfStatement(n) || ts.isForInStatement(n) || ts.isWhileStatement(n) || ts.isDoStatement(n);
const isFunction = (n: ts.Node): n is ts.ArrowFunction | ts.FunctionExpression => ts.isArrowFunction(n) || ts.isFunctionExpression(n);
const scoped = (list: ts.VariableDeclarationList) => (list.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const)) !== 0;

function bindingNames(name: ts.BindingName, into: Set<string>) {
  if (ts.isIdentifier(name)) into.add(name.text);
  else for (const element of name.elements) if (!ts.isOmittedExpression(element)) bindingNames(element.name, into);
}

function loopBindings(loop: ts.IterationStatement): Set<string> {
  const names = new Set<string>();
  const init = (loop as ts.ForStatement | ts.ForOfStatement).initializer;
  if (init && ts.isVariableDeclarationList(init) && scoped(init)) for (const d of init.declarations) bindingNames(d.name, names);
  const visit = (n: ts.Node): void => {
    if (isFunction(n) || ts.isFunctionDeclaration(n) || isLoop(n)) return;
    if (ts.isVariableDeclarationList(n) && scoped(n)) for (const d of n.declarations) bindingNames(d.name, names);
    ts.forEachChild(n, visit);
  };
  ts.forEachChild(loop.statement, visit);
  return names;
}

function calleeName(fn: ts.Node): string | null {
  const parent = fn.parent;
  if (ts.isCallExpression(parent)) {
    const callee = parent.expression;
    if (ts.isIdentifier(callee)) return callee.text;
    if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
  }
  if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) return "local:" + parent.name.text;
  return null;
}

test("no callback made in a client loop keeps using that loop's binding later", () => {
  const found: string[] = [];
  for (const file of [...files("client"), ...files("shared"), "index.client.tsx"]) {
    const text = readFileSync(file, "utf8");
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const check = (loop: ts.IterationStatement) => {
      const names = loopBindings(loop);
      if (!names.size) return;
      const visit = (n: ts.Node): void => {
        if (isFunction(n)) {
          let uses = false;
          const scan = (m: ts.Node): void => {
            if (ts.isIdentifier(m) && names.has(m.text) && !(ts.isPropertyAccessExpression(m.parent) && m.parent.name === m) &&
                !(ts.isPropertyAssignment(m.parent) && m.parent.name === m)) uses = true;
            ts.forEachChild(m, scan);
          };
          ts.forEachChild(n, scan);
          const callee = calleeName(n);
          const allowed = callee !== null && (SYNC_CALLEES.has(callee) || (callee.startsWith("local:") && SYNC_LOCALS.has(`${file}:${callee.slice(6)}`)));
          if (uses && !allowed) found.push(`${file}:${source.getLineAndCharacterOfPosition(n.getStart()).line + 1} (${callee ?? "?"})`);
          return;
        }
        ts.forEachChild(n, visit);
      };
      ts.forEachChild(loop, visit);
    };
    const all = (n: ts.Node): void => { if (isLoop(n)) check(n as ts.IterationStatement); ts.forEachChild(n, all); };
    all(source);
  }
  assert.deepEqual(found, [], "Pass the loop value to a function instead (see this file's header):\n" + found.join("\n"));
});
