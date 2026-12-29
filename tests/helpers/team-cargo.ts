// A team's worktree and temporary folder with Cargo targets, and processes, sessions and time the test
// controls. Git, the sizes and the files are real; Cargo itself never runs.
import "./disposable.ts";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run, type ExecResult } from "../../server/core/exec.ts";
import { createCargoCleaner, readCargoRecord, type CargoDependencies, type CargoOptions, type CargoPlace } from "../../server/team/cargo-cleaner.ts";
import { git, ok, put, repository } from "./team-temp.ts";

export const HALF_HOUR = 30 * 60_000, KB = 1000;
const uid = process.getuid!();
export const TAG = "Signature: 8a477f597d28d172789f06886806bc55\n# This file is a cache directory tag created by cargo.\n# For information about cache directory tags see https://bford.info/cachedir/\n";
export const data = (path: string, size: number) => { put(path, ""); writeFileSync(path, randomBytes(size)); return path; };

/** What `cargo build` leaves, as far as the check looks. */
export function build(target: string, size = 300 * KB): string {
  put(join(target, "CACHEDIR.TAG"), TAG);
  put(join(target, ".rustc_info.json"), "{}");
  for (const name of [".cargo-lock", ".fingerprint/app-1/invoked.timestamp", "build/x/out/gen.rs", "incremental/a", "my-app.d", "libmy_app.d"]) put(join(target, "debug", name), "x");
  data(join(target, "debug/deps/my_app-1"), size); writeFileSync(join(target, "debug/my-app"), "#!/bin/sh\n", { mode: 0o755 }); put(join(target, "debug/libmy_app.rlib"), "library");
  return target;
}

export async function fixture(overrides: Partial<CargoDependencies> = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "atrium-cargo-")));
  const project = repository(join(base, "project")), tree = join(base, "worktrees/one"), temporary = join(base, "temp"), file = join(base, "home/targets.json");
  put(join(project, ".gitignore"), "/server/target\n.cargo-out\n"); put(join(project, "server/Cargo.toml"), "[package]\n");
  git(project, "add", "."); git(project, "commit", "-qm", "server");
  git(project, "worktree", "add", "-q", "-b", "work", tree);
  mkdirSync(temporary);
  const state = {
    places: [{ path: tree, kind: "worktree", teamId: "team" }, { path: temporary, kind: "temporary", teamId: "team" }] as CargoPlace[],
    others: [project], working: [] as string[], still: true, uptime: 1_000_000,
    processes: [] as { pid: number; cwd?: string; open?: string[]; command?: string; environment?: string }[],
    lsof: null as ((complete: string) => ExecResult) | null,
    steps: {} as Partial<Record<string, () => void | Promise<void>>>, seen: [] as string[],
  };
  let probed = "";
  const dep: Partial<CargoDependencies> = {
    limit: 200 * KB, minFreed: 100 * KB, uptime: () => state.uptime,
    probe: async path => { probed = path; return { fd: 99, close: async () => {} }; },
    runCommand: async (command, args, options) => {
      if (command.endsWith("lsof")) {
        const text = `p${process.pid}\nf99\ntDIR\nn${probed}\n` + state.processes.map(item => `p${item.pid}\n` + (item.cwd ? `fcwd\nn${item.cwd}\n` : "") + (item.open ?? []).map(path => `f5\nn${path}\n`).join("")).join("");
        return state.lsof ? state.lsof(text) : ok(text);
      }
      if (command.endsWith("ps") && args[0] !== "-o") {
        const all = args[0] !== "-axww";
        return ok(`${process.pid} node\n` + state.processes.map(item => `${item.pid} ${item.command ?? "x"}${all ? " " + (item.environment ?? "") : ""}\n`).join(""));
      }
      return run(command, args, options);
    },
    step: async name => { state.seen.push(name); await state.steps[name]?.(); },
    ...overrides,
  };
  const options: CargoOptions = { places: async () => state.places, still: async place => state.still && state.places.includes(place), others: async () => state.others, working: async () => state.working };
  const open = (more: Partial<CargoDependencies> = {}) => createCargoCleaner(file, { ...dep, ...more });
  let cleaner = open();
  const check = async (rounds = 1) => { for (let at = 0; at < rounds; at++) { state.uptime += HALF_HOUR; await cleaner.check(options); } };
  return {
    base, project, tree, temporary, file, state, options, dep, open, check, target: join(tree, "server/target"),
    /** Until a target left alone has been so for two hours, and that check done. */
    idle: () => check(5),
    restart: (more: Partial<CargoDependencies> = {}) => { cleaner = open(more); },
    cleaner: () => cleaner,
    kept: (path = "server/target", place = tree) => cleaner.kept(place, path, 300 * KB),
    record: () => readCargoRecord(file, uid),
    status: () => git(tree, "status", "--porcelain", "--ignored"),
    aside: () => readdirSync(join(tree, "server")).filter(name => name.startsWith(".atrium-reclaim-")),
    dispose: () => rmSync(base, { recursive: true, force: true }),
  };
}
export type Fixture = Awaited<ReturnType<typeof fixture>>;
export const withFixture = (work: (f: Fixture) => Promise<void>, overrides: Partial<CargoDependencies> = {}) => async () => {
  const f = await fixture(overrides);
  try { await work(f); } finally { f.dispose(); }
};

