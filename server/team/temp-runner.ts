// Who is working on a team's temporary folder right now, across processes and plugin reloads.
// Shared by the cleanup of ended teams and the one of running teams.
import { randomUUID } from "node:crypto";
import type { run } from "../core/exec";
import type { TempRunner } from "./temp-folder";
import { TempCheckError } from "./temp-inspect";

// Runs of this process, by nonce. A reloaded plugin can share the process with its old copy, whose
// deletion may still be going on, so the set outlives the module.
const registry = globalThis as { [key: symbol]: unknown };
const RUNS = Symbol.for("atrium.team-temp.runs");
export const runs = (registry[RUNS] ??= new Set<string>()) as Set<string>;

export function createRunners(runCommand: typeof run) {
  let startedAt = "";
  async function processStart(pid: number): Promise<string> {
    const result = await runCommand(process.platform === "darwin" ? "/bin/ps" : "ps", ["-o", "lstart=", "-p", String(pid)], { timeoutMs: 10_000, env: { LC_ALL: "C" } });
    return result.code === 0 ? result.stdout.trim() : "";
  }
  /** Always with a start time: without one, a later process with the same number would look like
   * this run and the folder would seem to be in cleanup for good. */
  async function newRunner(): Promise<TempRunner> {
    startedAt ||= await processStart(process.pid);
    if (!startedAt) throw new TempCheckError("check-failed");
    return { pid: process.pid, startedAt, nonce: randomUUID() };
  }
  /** Another plugin process, or this one's earlier copy, is in the middle of a cleanup. */
  async function running(runner: TempRunner | null): Promise<boolean> {
    if (!runner) return false;
    if (runner.pid === process.pid) return runs.has(runner.nonce);
    try { process.kill(runner.pid, 0); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ESRCH") return false; }
    const now = await processStart(runner.pid).catch(() => "");
    // Not being able to ask just now is not proof that the number was reused.
    return !now || now === runner.startedAt;
  }
  return { newRunner, running };
}
