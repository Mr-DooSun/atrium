// Connects the cleanup of running teams (temp-reclaim.ts) to the daemon: which teams, when, and how a
// session hears about it.
import type { AgentToolDefinition, PluginHandlerContext } from "@getpaseo/plugin/server";
import { agentFamily } from "../../shared/agent-family";
import type { TeamRecord } from "../../shared/team/model";
import { ownHostId } from "../core/host-id";
import { allAgents, ownedWorktrees, type TeamClosureOptions } from "./cleanup";
import type { CargoOptions, CargoPlace } from "./cargo-cleaner";
import { teamPlaces } from "./disk-usage";
import { sessionEntries } from "./operations";
import { plannedAgentId } from "./sessions";
import type { TeamStore } from "./store";
import { REMOVED_NOTE, type TempFolders } from "./temp-folder";
import { CHECK_INTERVAL_MS, type ReclaimPlaces, type TempReclaimer } from "./temp-reclaim";

type Paseo = PluginHandlerContext["paseo"];
const working = (team: TeamRecord | null | undefined) => !!team && ["active", "paused", "completion-pending"].includes(team.status);

/** Every open session and terminal of this daemon, and the folders this team works in. Anything that
 * cannot be read is an error: then nothing is removed. */
export async function reclaimPlaces(paseo: Paseo, team: TeamRecord): Promise<ReclaimPlaces> {
  const [agents, terminals] = await Promise.all([allAgents(paseo), paseo.terminals.list()]);
  if (!Array.isArray(terminals.entries) || terminals.entries.some(entry => typeof entry.cwd !== "string")) throw new Error("terminals unreadable");
  const open = agents.filter(agent => !agent.archivedAt);
  if (open.some(agent => typeof agent.cwd !== "string")) throw new Error("sessions unreadable");
  const family = agentFamily(sessionEntries(team).map(({ session }) => plannedAgentId(team.hostId, team.id, session.id)), agents, team.hostId);
  const own = new Set(family.members.map(agent => agent.id));
  // A worktree can be in use with no session standing in it.
  const trees = await teamPlaces([team], async () => null);
  return {
    used: [...open.map(agent => agent.cwd), ...terminals.entries.map(entry => entry.cwd)],
    team: [...new Set([...open.filter(agent => own.has(agent.id)).map(agent => agent.cwd), ...trees.map(tree => tree.path)])],
  };
}

/** Where unused Cargo targets are looked for: worktrees Atrium made, also those an ended team left, and
 * the temporary folders of teams at work. Anything Paseo cannot tell is an error, and nothing goes. */
export function cargoOptions(options: Omit<TeamClosureOptions, "teamId">, folders: Pick<TempFolders, "live">): CargoOptions {
  const { paseo, store, hostId } = options;
  const temporary = (team: TeamRecord) => working(team) ? folders.live(hostId, team.id) : null;
  const worktrees = (team: TeamRecord) => ownedWorktrees({ ...options, teamId: team.id }, team);
  return {
    async places() {
      const places: CargoPlace[] = [];
      for (const team of (await store.list()).teams) {
        for (const path of await worktrees(team)) places.push({ path, kind: "worktree", teamId: team.id });
        const path = await temporary(team);
        if (path) places.push({ path, kind: "temporary", teamId: team.id });
      }
      return places;
    },
    async still({ path, kind, teamId }) {
      const team = await store.get(teamId);
      return !!team && (kind === "temporary" ? await temporary(team) === path : (await worktrees(team)).includes(path));
    },
    async others() {
      const [{ projects }, teams] = await Promise.all([paseo.projects.list(), store.list()]);
      const paths = new Set(projects.flatMap(project => project.projectRootPath ? [project.projectRootPath] : []));
      for (const team of teams.teams) {
        const path = team.workspaceId && !team.workspaceOwnership ? (await paseo.workspaces.ref(team.workspaceId).refresh())?.workspaceDirectory : null;
        if (path) paths.add(path);
      }
      return [...paths];
    },
    async working() {
      const busy = (await allAgents(paseo)).filter(agent => !agent.archivedAt && (agent.activeTurn || agent.status === "running" || agent.status === "initializing" || agent.pendingPermissions.length));
      if (busy.some(agent => typeof agent.cwd !== "string")) throw new Error("sessions unreadable");
      return busy.map(agent => agent.cwd);
    },
  };
}

/** Checks this daemon's working teams from the first turn of a session on: before that, no team can
 * have put anything in its folder. */
export function createReclaimWatch(open: () => Promise<{ reclaimer: TempReclaimer } | null>, storeFor: (hostId: string) => Pick<TeamStore, "get" | "list">, targets: (paseo: Paseo, hostId: string) => Promise<void> = async () => {}) {
  let timer: ReturnType<typeof setInterval> | null = null, busy = false;
  async function round(paseo: Paseo): Promise<void> {
    const hostId = await ownHostId(paseo), temp = await open();
    if (!hostId || !temp) return;
    const store = storeFor(hostId);
    for (const { id } of (await store.list()).teams.filter(working)) {
      if (!timer) return;
      await temp.reclaimer.check({ hostId, teamId: id, active: async () => working(await store.get(id)), places: async () => {
        const team = await store.get(id);
        if (!team) throw new Error("team missing");
        return reclaimPlaces(paseo, team);
      } });
    }
    if (timer) await targets(paseo, hostId);
  }
  return {
    start({ paseo }: { paseo: Paseo }): void {
      if (timer) return;
      const run = async () => { if (busy) return; busy = true; try { await round(paseo); } catch { /* The next round looks again. */ } finally { busy = false; } };
      timer = setInterval(() => { void run(); }, CHECK_INTERVAL_MS);
      timer.unref();
      void run();
    },
    stop(): void { if (timer) clearInterval(timer); timer = null; },
  };
}

const listed = (items: string[]) => items.slice(0, 5).join(", ") + (items.length > 5 ? ` and ${items.length - 5} more` : "");
/** Adds one line to what team_tasks and team_roster answer while a removed environment has not been
 * made again: the only news of it a session gets, and it wakes nobody. */
export function withRemovedEnvironments(tools: AgentToolDefinition[], missing: () => Promise<number>, targets: () => Promise<string[]> = async () => []): AgentToolDefinition[] {
  return tools.map(tool => tool.name !== "team_tasks" && tool.name !== "team_roster" ? tool : { ...tool,
    execute: async (...input: Parameters<AgentToolDefinition["execute"]>) => {
      const answer = await tool.execute(...input);
      if (answer.isError) return answer;
      const [count, built] = await Promise.all([missing().catch(() => 0), targets().catch(() => [])]);
      if (!count && !built.length) return answer;
      return { ...answer, structuredContent: { ...answer.structuredContent as object,
        ...count && { removedEnvironments: `${count} unused .venv or node_modules folder${count === 1 ? " was" : "s were"} removed from TMPDIR. $TMPDIR/${REMOVED_NOTE} says which and how to install again.` },
        ...built.length && { removedTargets: `Atrium removed Cargo build output over the size limit that nothing had used for two hours: ${listed(built)}. Build again when you need it.` } } };
    } });
}
