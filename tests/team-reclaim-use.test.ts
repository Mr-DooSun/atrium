import "./helpers/isolated-home.ts";
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { inspectDependencies } from "../server/team/temp-inspect.ts";
import { marksUntouched, marksWork, readUnseen, setMarks, takeProcesses, type Target } from "../server/team/temp-reclaim-use.ts";
import { put } from "./helpers/team-temp.ts";

// Real processes and the real process list. The "interpreter" is a program that only waits, shared
// by two environments as uv's are.
let top = "", folder = "", target: Target;
const children: ReturnType<typeof spawn>[] = [];
const quoted = () => `'${folder}/co/.venv/bin/python'`;
before(() => {
  top = realpathSync(mkdtempSync(join(tmpdir(), "atrium-use-")));
  folder = join(top, "team");
  const interpreter = join(top, "pythons/python3.13");
  mkdirSync(join(top, "pythons"));
  copyFileSync("/bin/sleep", interpreter);
  chmodSync(interpreter, 0o755);
  // As Apple's own program it would hide its environment, which uv's interpreters do not.
  if (process.platform === "darwin") execFileSync("codesign", ["-f", "-s", "-", interpreter], { stdio: "ignore" });
  // Another program altogether, whose environment can be read as well.
  copyFileSync(interpreter, join(top, "program"));
  for (const name of ["co", "other"]) {
    mkdirSync(join(folder, name, ".venv/bin"), { recursive: true });
    symlinkSync(interpreter, join(folder, name, ".venv/bin/python"));
    put(join(folder, name, ".venv/bin/activate"), `PATH="${join(folder, name, ".venv/bin")}:$PATH"; export PATH\n`);
  }
  symlinkSync("co/.venv", join(folder, "link"));
  symlinkSync("/bin/sh", join(folder, "co/sh"));
  target = { environment: [join(folder, "co/.venv")], around: [join(folder, "co")], interpreter: realpathSync(join(folder, "co/.venv/bin/python")) };
});
after(() => {
  for (const child of children) try { process.kill(-child.pid!, "SIGKILL"); } catch { /* gone */ }
  rmSync(top, { recursive: true, force: true });
});
async function used(cwd: string, command: string, args: string[], env: NodeJS.ProcessEnv = { PATH: process.env.PATH }): Promise<boolean> {
  const child = spawn(command, args, { cwd, env, detached: true, stdio: "ignore" });
  children.push(child);
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal(child.exitCode, null, "it has to be running");
  try { return await (await takeProcesses(inspectDependencies, folder, [folder]))(target); }
  finally { process.kill(-child.pid!, "SIGKILL"); await new Promise(resolve => child.once("exit", resolve)); }
}
const relative = "co/.venv/bin/python";
const seen: [string, () => Parameters<typeof used>][] = [
  ["by its full path", () => ["/", `${folder}/${relative}`, ["30"]]],
  ["by a relative path from bash", () => [folder, "/bin/bash", ["-c", `${relative} 30 & wait`]]],
  ["by a relative path from sh", () => [folder, "/bin/sh", ["-c", `${relative} 30; :`]]],
  ["by a relative path with nohup", () => [folder, "/usr/bin/nohup", [relative, "30"]]],
  ["by a relative path with an empty environment", () => [folder, "/usr/bin/env", ["-i", relative, "30"]]],
  ["through a link to the environment", () => [folder, "link/bin/python", ["30"]]],
  ["as plain python in an activated shell", () => ["/", "/bin/bash", ["-c", `. ${folder}/co/.venv/bin/activate; python 30 & wait`]]],
  ["as plain python with nothing that places it", () => ["/", "/bin/bash", ["-c", `exec -a python ${quoted()} 30`], {}]],
  ["by a program elsewhere that borrows its packages", () => ["/", join(top, "program"), ["30"], { PYTHONPATH: `${folder}/co/.venv/lib` }]],
  ["by a program that stands in the checkout", () => [join(folder, "co"), "/bin/sleep", ["30"]]],
  ["by a script of the checkout, named in full", () => ["/", `${folder}/co/sh`, ["-c", "sleep 30; :"]]],
  ["by a script of the checkout, named from the folder", () => [folder, "co/sh", ["-c", "sleep 30; :"]]],
];
for (const [name, start] of seen) test("a use is seen: " + name, async () => { assert.equal(await used(...start()), true); });
const elsewhere: [string, () => Parameters<typeof used>][] = [
  ["another environment by its full path", () => ["/", `${folder}/other/.venv/bin/python`, ["30"]]],
  ["another environment by a relative path", () => [folder, "other/.venv/bin/python", ["30"]]],
  ["another environment in an activated shell", () => ["/", "/bin/bash", ["-c", `. ${folder}/other/.venv/bin/activate; python 30 & wait`]]],
];
for (const [name, start] of elsewhere) test("not a use: " + name, async () => { assert.equal(await used(...start()), false); });

test("a mark shows reading, not looking, and leaves the modification time as it was", async () => {
  const uid = process.getuid!();
  assert.equal(await marksWork(inspectDependencies, top, uid), true);
  assert.equal(await marksWork(inspectDependencies, top, uid, async () => {}), false, "a disk where reading leaves no trace");
  const file = put(join(top, "marked")), before = execFileSync("ls", ["-lT".slice(0, process.platform === "darwin" ? 3 : 2), file], { encoding: "utf8" });
  await setMarks(inspectDependencies, [file], uid);
  execFileSync("du", ["-sk", file]);
  assert.equal(execFileSync("ls", ["-lT".slice(0, process.platform === "darwin" ? 3 : 2), file], { encoding: "utf8" }), before);
  assert.equal(await marksUntouched([file]), true);
  execFileSync("cat", [file]);
  assert.equal(await marksUntouched([file]), false);
});
test("marked files can be read without a trace", async () => {
  const uid = process.getuid!(), files = ["a", "b c", "d\ne"].map(name => put(join(top, "unseen", name), "text of " + name));
  await setMarks(inspectDependencies, files, uid);
  const contents = await readUnseen(inspectDependencies, files, top);
  assert.deepEqual(files.map(file => contents.get(file)?.toString()), ["text of a", "text of b c", "text of d\ne"]);
  assert.equal(await marksUntouched(files), true);
  assert.ok(!readdirSync(top).some(name => name.startsWith("read-")));
  await assert.rejects(readUnseen(inspectDependencies, [join(top, "not-there")], top));
  assert.ok(!readdirSync(top).some(name => name.startsWith("read-")));
});
test("a link, a file with a second name and one of another user are never marked", async () => {
  const uid = process.getuid!(), file = put(join(top, "one"));
  symlinkSync(file, join(top, "to-one"));
  await assert.rejects(setMarks(inspectDependencies, [join(top, "to-one")], uid), /cannot be marked/);
  await assert.rejects(setMarks(inspectDependencies, [file], uid + 1), /cannot be marked/);
  execFileSync("ln", [file, join(top, "two")]);
  await assert.rejects(setMarks(inspectDependencies, [file], uid), /cannot be marked/);
});
