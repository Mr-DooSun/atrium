// A team's temporary folder under a directory the test made, with a daemon and a process list the
// test controls. Git is the real one.
import { execFileSync } from "node:child_process";
import "./disposable.ts";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { run, type ExecResult } from "../../server/core/exec.ts";
import { createTempCleaner, type TempCleanerDependencies, type TempCleanOptions, type TempConfirmation } from "../../server/team/temp-cleaner.ts";
import { createTempFolders, type TempOwner } from "../../server/team/temp-folder.ts";
import { plannedAgentId } from "../../server/team/sessions.ts";
import { createTeamDraft } from "../../shared/team/lifecycle.ts";
import { TeamRecordSchema, type TeamRecord, type TeamSession } from "../../shared/team/model.ts";

export const hostId = "host-a", teamId = "team-a";
const now = "2026-12-26T00:00:00.000Z";
const ai = { providerId: "codex", modelId: "model", thinkingOptionId: null, modeId: null };

export function git(cwd: string, ...args: string[]): string {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  // No maintenance left running behind a commit: its lock file comes and goes while a test copies or compares.
  return execFileSync("git", ["-c", "maintenance.auto=false", "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "protocol.file.allow=always", ...args], {
    cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_TERMINAL_PROMPT: "0" },
  });
}
export function put(path: string, content = "content\n"): string {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
  return path;
}
/** A repository with one commit and no remote. */
export function repository(path: string): string {
  mkdirSync(path, { recursive: true });
  git(path, "init", "-q", "-b", "main");
  put(join(path, "file.txt"));
  git(path, "add", ".");
  git(path, "commit", "-qm", "first");
  return path;
}
/** A clone whose one commit is on a remote. */
export function clone(remote: string, path: string): string {
  if (!existsSync(remote)) { repository(remote + "-source"); git(dirname(remote), "clone", "-q", "--bare", remote + "-source", remote); }
  mkdirSync(dirname(path), { recursive: true });
  git(dirname(path), "clone", "-q", remote, path);
  return path;
}

const session = (id: string, status: TeamSession["status"] = "archived"): TeamSession =>
  ({ id, agentId: plannedAgentId(hostId, teamId, id), workspaceId: "workspace", status, createdAt: now, ai });
export function endedTeam(change: Partial<TeamRecord> = {}): TeamRecord {
  return TeamRecordSchema.parse({
    ...createTeamDraft({ id: teamId, hostId, projectId: "project", workspaceId: "workspace", createdAt: now, composition: {
      name: "Demo", goal: "Build", plannerAi: ai, leaderAi: ai, leaderInstructions: "", limits: { concurrentMembers: 5, totalMembers: 20, delegationDepth: 3 },
      roles: [{ id: "role", name: "Developer", ai, instructions: "", permissions: { canDelegate: true, canCreateWorktree: true } }],
    } }),
    status: "closed", planner: session("planner"), leader: session("lead"), previousLeaders: [session("old-lead")],
    members: [{ ...session("worker"), roleId: "role", parentMemberId: null, task: "Work" }], ...change,
  });
}

type Agent = { id: string; title: string; cwd: string; status: string; archivedAt: string | null; activeTurn: null; pendingPermissions: never[]; labels: Record<string, string> };
export const ok = (stdout: string): ExecResult => ({ code: 0, stdout, stderr: "", timedOut: false, spawnError: null, truncated: false });

export async function tempFixture(overrides: Partial<TempCleanerDependencies> = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "atrium-team-temp-")));
  const folders = createTempFolders({ path: base, aliases: [], uid: process.getuid!() }, "/paseo-home");
  const folder = (await folders.ensure(hostId, teamId, true))!;
  const state = {
    team: endedTeam() as TeamRecord | null,
    agents: [] as Agent[],
    terminals: [] as { id: string; name: string; cwd: string }[],
    /** Extra lsof lines and ps lines. */
    open: "", commands: "",
    lsof: null as ((complete: string) => ExecResult) | null,
    failAgents: false, steps: {} as Partial<Record<string, () => void>>, clock: 0,
    ran: [] as string[][],
  };
  for (const id of ["planner", "lead", "old-lead", "worker"])
    state.agents.push({ id: plannedAgentId(hostId, teamId, id), title: id, cwd: "/project", status: "idle", archivedAt: now, activeTurn: null, pendingPermissions: [], labels: {} });
  let probed = "";
  const dep: Partial<TempCleanerDependencies> = {
    runCommand: async (command, args, options) => {
      state.ran.push([command, ...args]);
      if (command.endsWith("lsof")) {
        const text = `p${process.pid}\ncnode\nf99\ntDIR\nn${probed}\n${state.open}`;
        return state.lsof ? state.lsof(text) : ok(text);
      }
      if (command.endsWith("ps") && args[0] === "-axww") return ok(state.commands);
      return run(command, args, options);
    },
    probe: async path => { probed = path; return { fd: 99, close: async () => {} }; },
    now: () => Date.now() + state.clock,
    retryDelaysMs: [],
    step: async name => { state.steps[name]?.(); },
    ...overrides,
  };
  const paseo = {
    agents: { list: async () => {
      if (state.failAgents) return { entries: [], pageInfo: { hasMore: true, nextCursor: null } };
      return { entries: state.agents.map(agent => ({ agent })), pageInfo: { hasMore: false, nextCursor: null } };
    } },
    terminals: { list: async () => ({ entries: state.terminals }) },
  } as unknown as TempCleanOptions["paseo"];
  const options: TempCleanOptions = {
    hostId, teamId, paseo,
    store: { get: async () => structuredClone(state.team), list: async () => ({ version: 2, hostId, teams: state.team ? [state.team] : [] }), mutate: async () => { throw new Error("read only"); } },
    adapter: { reconcileSession: async (target: { sessionId: string }) => {
      const agent = state.agents.find(item => item.id === plannedAgentId(hostId, teamId, target.sessionId));
      return agent ? { agentId: agent.id, workspaceId: "workspace", status: agent.archivedAt ? "archived" : "idle" } : null;
    } } as unknown as TempCleanOptions["adapter"],
  };
  const open = (more: Partial<TempCleanerDependencies> = {}) => createTempCleaner(folders, { ...dep, ...more });
  const cleaner = open();
  const at = folders.paths(hostId, teamId);
  const describe = async (from = cleaner) => (await from.describe(state.team ?? endedTeam()))!;
  return {
    base, folders, folder, at, state, options, cleaner, open, describe,
    owner: async (): Promise<TempOwner> => { const found = await folders.read(hostId, teamId); if (found.status !== "ours") throw new Error(found.status); return found.owner; },
    /** One cleanup to its end, and what the directory then shows. */
    clean: async (confirmation: TempConfirmation = {}) => { await cleaner.clean(options, confirmation); return describe(); },
    codes: async () => (await describe()).reasons.map(reason => reason.code).sort(),
    dispose: () => { cleaner.stop(); rmSync(base, { recursive: true, force: true }); },
  };
}
export type TempFixture = Awaited<ReturnType<typeof tempFixture>>;
