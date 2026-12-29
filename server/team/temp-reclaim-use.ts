// Whether anything uses an environment: a trace left by reading it, and the processes running now.
//
// The trace works like a hair across a door. The access time of one file every use reads is set far
// back; the next read of its contents moves it forward, while listing or measuring the folder does
// not. A disk that keeps no access times is found out with a file of our own, and then nothing is
// removed from it.
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdtemp, readdir, readFile, realpath, rm, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { complete, LIST_LIMIT, TempCheckError, tool, type TempInspectDependencies } from "./temp-inspect";
import { eachOf, readFile as readRegular, unproved } from "./temp-proof";
import type { Candidate } from "./temp-reclaim-scan";

const MARK = "197001020000", MARK_NS = 86_400_000_000_000n;

/** Files that show a use of the environment, by absolute path: the interpreter reads pyvenv.cfg when
 * it starts, and Node reads a package's package.json before anything in it. */
export async function markedFiles(folder: string, candidate: Pick<Candidate, "kind" | "path">): Promise<string[]> {
  const root = join(folder, candidate.path);
  if (candidate.kind === "uv-environment") return [join(root, "pyvenv.cfg")];
  const packages: string[] = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name === ".bin") continue;
    if (!entry.name.startsWith("@")) packages.push(join(root, entry.name));
    else for (const scoped of await readdir(join(root, entry.name), { withFileTypes: true })) if (scoped.isDirectory()) packages.push(join(root, entry.name, scoped.name));
  }
  return packages.length ? packages.map(path => join(path, "package.json")) : unproved("nothing installed");
}
/** With touch, not Node's utimes, which would round the modification time it has to put back. A file
 * with other names shares its times with them, so it is refused unless `linked` says they are ours too. */
export async function setMarks(dep: Pick<TempInspectDependencies, "runCommand">, files: readonly string[], uid: number, linked = false): Promise<void> {
  for (let at = 0; at < files.length; at += 200) {
    const batch = files.slice(at, at + 200);
    for (const stat of await Promise.all(batch.map(file => lstat(file))))
      if (!stat.isFile() || (stat.nlink !== 1 && !linked) || stat.uid !== uid) unproved("cannot be marked");
    // -h: never through a link that took the place of a file just looked at.
    complete(await dep.runCommand("touch", ["-c", "-h", "-a", "-t", MARK, ...batch], { env: { TZ: "UTC", LC_ALL: "C" } }));
  }
}
export async function marksUntouched(files: readonly string[]): Promise<boolean> {
  for (let at = 0; at < files.length; at += 200)
    if (!(await Promise.all(files.slice(at, at + 200).map(file => lstat(file, { bigint: true })))).every(stat => stat.atimeNs === MARK_NS)) return false;
  return true;
}
/** The contents of marked files, read so that their marks stay: a use while they are compared still
 * shows. Linux can ask for that. On macOS clones in `place`, a folder of our own on the same disk, are
 * read instead; making one reads nothing. Where that does not work the marks move, and it stays. */
export async function readUnseen(dep: Pick<TempInspectDependencies, "runCommand">, files: readonly string[], place: string): Promise<Map<string, Buffer>> {
  const contents = new Map<string, Buffer>();
  const read = (from: (index: number) => string, flags = 0) => eachOf([...files.keys()], 8, async index => { contents.set(files[index], await readRegular(from(index), undefined, flags)); });
  if (process.platform !== "darwin") { await read(index => files[index], constants.O_NOATIME); return contents; }
  const clones = await mkdtemp(join(place, "read-"));
  try {
    const pairs = files.flatMap((file, index) => [file, join(clones, String(index))]);
    complete(await dep.runCommand("/usr/bin/xargs", ["-0", "-n", "2", "-P", "4", "/bin/cp", "-c"], { stdin: pairs.join("\0") + "\0" }));
    await read(index => join(clones, String(index)));
    return contents;
  } finally { await rm(clones, { recursive: true, force: true }); }
}
/** Whether the disk below `directory` moves the access time forward at the next read. */
export async function marksWork(dep: Pick<TempInspectDependencies, "runCommand">, directory: string, uid: number, read: (file: string) => Promise<unknown> = readFile): Promise<boolean> {
  const file = join(directory, "probe-" + randomUUID());
  await writeFile(file, "probe", { flag: "wx", mode: 0o600 });
  try {
    await setMarks(dep, [file], uid);
    if (!await marksUntouched([file])) return false;
    await read(file);
    return !await marksUntouched([file]);
  } finally { await unlink(file).catch(() => {}); }
}

interface Process { pid: number; cwd: string | null; open: Set<string>; command: string; /** Command line and environment. Compared only; never logged or stored. */ all: string }

/** For paths already absolute and without "..". */
const below = (path: string, name: string) => path === name || path.startsWith(name + "/");
/** `name` in a text, but not as the start of a longer name. */
function mentions(text: string, name: string): boolean {
  for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1))
    if (!/[\w.-]/.test(text[at + name.length] ?? "")) return true;
  return false;
}

async function listProcesses(dep: TempInspectDependencies, folder: string): Promise<Process[]> {
  const probe = await dep.probe(folder);
  let answers;
  try {
    answers = await Promise.all([
      dep.runCommand(tool("lsof"), ["-nP", "-w", "-F", "pftn"], LIST_LIMIT),
      dep.runCommand(tool("ps"), ["-axww", "-o", "pid=,command="], LIST_LIMIT),
      // With the environment, for a process that names the folder nowhere else.
      dep.runCommand(tool("ps"), process.platform === "darwin" ? ["-Eaxww", "-o", "pid=,command="] : ["axeww", "-o", "pid=,command="], LIST_LIMIT),
    ]);
  } finally { await probe.close(); }
  const found = new Map<number, Process>();
  const process_ = (pid: number) => {
    let item = found.get(pid);
    if (!item) found.set(pid, item = { pid, cwd: null, open: new Set(), command: "", all: "" });
    return item;
  };
  let current: Process | null = null, fd = "", proved = false;
  for (const line of complete(answers[0]).split("\n")) {
    const value = line.slice(1);
    if (line[0] === "p") current = process_(Number(value));
    else if (line[0] === "f") fd = value;
    else if (line[0] === "n" && current) {
      if (current.pid === process.pid && fd === String(probe.fd) && value === folder) proved = true;
      if (fd === "cwd") current.cwd = value; else current.open.add(value);
    }
  }
  // The folder was open in this very process; a list without it cannot say who else uses it.
  if (!proved) throw new TempCheckError("check-failed");
  for (const [index, key] of [[1, "command"], [2, "all"]] as const) {
    let own = false;
    for (const line of complete(answers[index]).split("\n")) {
      const match = /^\s*(\d+)\s+(.*)$/.exec(line);
      if (!match) continue;
      own ||= Number(match[1]) === process.pid;
      process_(Number(match[1]))[key] = match[2];
    }
    if (!own) throw new TempCheckError("check-failed");
  }
  found.delete(process.pid);
  return [...found.values()];
}

export interface Target {
  /** All spellings of the environment, also of where it was moved to. Empty for a cache. */
  environment: readonly string[];
  /** All spellings of the checkouts that use it. */
  around: readonly string[];
  /** The program behind its bin/python. */
  interpreter: string | null;
  /** All spellings of the workspaces a Cargo target belongs to: Rust's tools at work there use it, other
   * processes standing there do not. */
  workspaces?: readonly string[];
}
/** Cargo and what it starts, by the program itself: an agent's command line can hold its whole
 * instructions, and those may well speak of cargo. */
const RUST_TOOL = /^(?:\S*\/)?(?:cargo(?:-[\w-]+)?|rustc|rustdoc|rust-analyzer[\w.-]*|clippy-driver)(?=\s|$)/;

/** The processes of this moment, and which of them use a target. */
export async function takeProcesses(dep: TempInspectDependencies, folder: string, spellings: readonly string[]) {
  const list = await listProcesses(dep, folder);
  /** Processes that have to do with the folder. `places`: where each stands, what it was started with
   * and what it has open, resolved, as far as that is in the folder. */
  const near: { places: string[]; command: string; all: string }[] = [];
  /** Rust's tools, and whether it is known where each stands. */
  const rust: { places: string[]; command: string; known: boolean }[] = [];
  const known = new Map<string, Promise<string>>();
  const actual = (path: string) => {
    let answer = known.get(path);
    // The last step may be the link bin/python is, which leads out of the environment.
    if (!answer) known.set(path, answer = realpath(dirname(path)).then(parent => join(parent, basename(path)), () => path));
    return answer;
  };
  // Every target lies in the folder, and few processes have to do with it at all. What the others have
  // open or say is looked at once here and not again for each of hundreds of checkouts.
  const ours = (path: string) => spellings.some(name => below(path, name));
  const names = (text: string) => spellings.some(name => text.includes(name)) ? text : "";
  for (const item of list) {
    const found: string[] = [];
    const add = async (path: string) => { for (const one of [path, await actual(path), await realpath(path).catch(() => path)]) if (ours(one)) found.push(one); };
    if (item.cwd) await add(item.cwd);
    // A relative path means nothing without the folder it starts from.
    for (const word of new Set(item.command.split(/[\s'"`=:;,()|&<>]+/).slice(0, 2000)))
      if (word.includes("/") && word.length < 1024 && (isAbsolute(word) || item.cwd)) await add(resolve(item.cwd ?? "/", word));
    for (const path of item.open) if (ours(path)) found.push(path);
    if (RUST_TOOL.test(item.command)) rust.push({ places: found, command: names(item.command), known: !!item.cwd });
    if (found.length || names(item.command) || names(item.all)) near.push({ places: found, command: names(item.command), all: names(item.all) });
  }
  async function runsElsewhere(item: Process, target: Target): Promise<boolean> {
    const program = item.command.split(" ")[0];
    if (isAbsolute(program)) return true; // Its path was looked at above.
    if (program.includes("/")) return !!item.cwd && await lstat(resolve(item.cwd, program)).then(() => true, () => false);
    const path = /(?:^| )PATH=(\S+)/.exec(item.all)?.[1];
    for (const directory of path?.split(":") ?? []) {
      if (!isAbsolute(directory) || !await lstat(join(directory, program)).then(() => true, () => false)) continue;
      const at = await actual(join(directory, program));
      return !target.environment.some(name => below(at, name));
    }
    return false;
  }
  /** Any doubt counts as a use. */
  return async function used(target: Target): Promise<boolean> {
    const all = [...target.environment, ...target.around];
    for (const item of near) {
      if (item.places.some(path => all.some(name => below(path, name)))) return true;
      if (all.some(name => mentions(item.command, name)) || target.environment.some(name => mentions(item.all, name))) return true;
    }
    const { workspaces } = target;
    if (workspaces && rust.some(item => !item.known || item.places.some(path => workspaces.some(name => below(path, name))) || workspaces.some(name => mentions(item.command, name)))) return true;
    // The same interpreter serves many environments. One started as plain "python" from an activated
    // shell names its own nowhere, so it has to be shown to belong to another.
    if (target.interpreter) for (const item of list) if (item.open.has(target.interpreter) && !await runsElsewhere(item, target)) return true;
    return false;
  };
}
export type ProcessUse = Awaited<ReturnType<typeof takeProcesses>>;
