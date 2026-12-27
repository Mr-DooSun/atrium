// Connects the cleanup of running teams (temp-reclaim.ts) to the daemon: which teams, when, and how a
// session hears about it.
import type { AgentToolDefinition, PluginHandlerContext } from "@getpaseo/plugin/server";
import { agentFamily } from "../../shared/agent-family";
import type { TeamRecord } from "../../shared/team/model";
import { ownHostId } from "../core/host-id";
import { allAgents } from "./cleanup";
import { teamPlaces } from "./disk-usage";
import { sessionEntries } from "./operations";
import { plannedAgentId } from "./sessions";
import type { TeamStore } from "./store";
import { REMOVED_NOTE } from "./temp-folder";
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

/** Checks this daemon's working teams from the first turn of a session on: before that, no team can
 * have put anything in its folder. */
export function createReclaimWatch(open: () => Promise<{ reclaimer: TempReclaimer } | null>, storeFor: (hostId: string) => Pick<TeamStore, "get" | "list">) {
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

/** Adds one line to what team_tasks and team_roster answer while a removed environment has not been
 * made again: the only news of it a session gets, and it wakes nobody. */
export function withRemovedEnvironments(tools: AgentToolDefinition[], missing: () => Promise<number>): AgentToolDefinition[] {
  return tools.map(tool => tool.name !== "team_tasks" && tool.name !== "team_roster" ? tool : { ...tool,
    execute: async (...input: Parameters<AgentToolDefinition["execute"]>) => {
      const answer = await tool.execute(...input);
      const count = answer.isError ? 0 : await missing().catch(() => 0);
      return count ? { ...answer, structuredContent: { ...answer.structuredContent as object, removedEnvironments: `${count} unused .venv or node_modules folder${count === 1 ? " was" : "s were"} removed from TMPDIR. $TMPDIR/${REMOVED_NOTE} says which and how to install again.` } } : answer;
    } });
}
