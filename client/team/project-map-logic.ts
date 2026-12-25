// One map per project in the Agent Teams list: every current team of the project, each as its own
// tree (its lead, then its members), stacked in the project's one node graph. Pure, so it can be
// unit tested; the list draws it with `NodeGraph`.
import type { TeamMember, TeamRecord, TeamSession } from "../../shared/team/model";
import type { AutoAgent, AutoTeam } from "./auto-team-logic";
import { teamGraph, teamMapItems, teamRoleColorSlots } from "./dashboard-logic";
import { roleColorSlots } from "./team-map-logic";
import type { NodeGraphItem } from "./team-map-view";
import { providerMark } from "../provider-icons";
import { moreRunning, runningSubagentCount, subagentRowShown } from "../subagent-rows-logic";
import type { SubagentSummary } from "../../shared/subagents/rpc";

/** Which team a node belongs to, so pressing it opens that team. */
export type ProjectMapTeam = { kind: "team"; id: string } | { kind: "auto"; id: string } | { kind: "session"; id: string };

export type ProjectMapItem = NodeGraphItem & { team: ProjectMapTeam };

/** The words a node needs; the list passes its translations. */
export interface ProjectMapWords {
  /** A lead's line: the team's name. */
  teamName(team: { name: string }): string;
  /** A member's line when its role has no name. */
  role: string;
  /** A state in words, for the accessibility label. */
  status(status: string): string;
  waiting: string;
  chat?: string;
  /** What a subagent is, for its accessibility label. */
  subagent?: string;
  /** The running subagents without a node of their own. */
  moreSubagents?(n: number): string;
}

/** Node ids are kept apart per team: two teams can hold sessions with the same id. */
const scoped = (teamId: string, id: string) => JSON.stringify([teamId, id]);

/**
 * The project's map: each team's tree, in the order given. A lead (or the root of an automatic
 * team) is labeled with its team's name, since several leads share the map. Roles keep the color
 * they have on the team's own map. Ended ancestors stay only where a live session hangs from them,
 * as on the team's own map.
 */
export function projectMapItems(
  teams: readonly { team: TeamRecord; name: string }[],
  autos: readonly { auto: AutoTeam; name: string }[],
  colors: readonly string[],
  words: ProjectMapWords,
  sessions: readonly { session: AutoAgent; name: string }[] = [],
  /** Running built-in subagents of a team's live session (its lead or a member), like the team's own map. */
  subagentsOf: (session: { hostId: string; id: string }) => SubagentSummary | null = () => null,
): ProjectMapItem[] {
  const items: ProjectMapItem[] = [];
  /** A session's running subagents as nodes under it, the ones the server left out as one more node. */
  const addSubagents = ([parent, summary]: [ProjectMapItem, SubagentSummary]) => {
    const node = (key: string, label: string) => items.push({
      id: JSON.stringify(["subagent", parent.id, key]), parentId: parent.id, groupKey: null, subagent: true, roleColor: null,
      status: "running", statusLabel: [words.subagent, words.status("running")].filter(Boolean).join(" · "), label, team: parent.team,
    });
    for (const row of summary.running) node("row:" + row.id, subagentRowShown(row) || words.subagent || "");
    const more = moreRunning(summary);
    if (more > 0) node("more", words.moreSubagents?.(more) ?? "+" + more);
  };
  for (const { team, name } of teams) {
    const slots = teamRoleColorSlots(team);
    const owner: ProjectMapTeam = { kind: "team", id: team.id };
    const model = teamGraph(team);
    // After the team's sessions, so they never push members down.
    const running: [ProjectMapItem, SubagentSummary][] = [];
    const live = new Map(model.nodes.flatMap(node => node.kind === "session" && !node.historical ? [[node.id, node.entry.session] as const] : []));
    for (const item of teamMapItems(team, model)) {
      const slot = item.kind === "leader" ? undefined : item.role ? slots.get(item.role.id) : undefined;
      items.push({
        ...item,
        id: scoped(team.id, item.id),
        parentId: item.parentId === null ? null : scoped(team.id, item.parentId),
        groupKey: item.groupKey === null ? null : scoped(team.id, item.groupKey),
        label: item.kind === "leader" ? words.teamName({ name }) : item.role?.name ?? words.role,
        statusLabel: item.kind === "waiting" ? words.waiting : words.status(item.status),
        roleColor: slot === undefined ? null : colors[slot % colors.length] ?? null,
        provider: item.entry?.session.ai.providerId ?? item.role?.ai.providerId ?? null,
        team: owner,
      });
      const session = live.get(item.id);
      const summary = session?.agentId ? subagentsOf({ hostId: team.hostId, id: session.agentId }) : null;
      if (summary) running.push([items.at(-1)!, summary]);
    }
    running.forEach(addSubagents);
  }
  for (const { auto, name } of autos) {
    const running: [ProjectMapItem, SubagentSummary][] = [];
    const slots = roleColorSlots(auto.members.map(member => member.role));
    const owner: ProjectMapTeam = { kind: "auto", id: auto.id };
    for (const session of [auto.leader, ...auto.members]) {
      const role = session.depth ? session.role || null : null;
      const slot = role ? slots.get(role) : undefined;
      const summary = subagentsOf(session);
      items.push({
        id: scoped(auto.id, session.id),
        parentId: session === auto.leader || session.parentId === null ? null : scoped(auto.id, session.parentId),
        groupKey: role === null ? null : scoped(auto.id, role),
        status: session.status,
        // Its nodes say it; the count stands in while they are not known.
        subagents: runningSubagentCount(summary) ? 0 : session.subagentCount,
        label: session === auto.leader ? words.teamName({ name }) : role ?? words.role,
        statusLabel: words.status(session.status),
        roleColor: slot === undefined ? null : colors[slot % colors.length] ?? null,
        provider: session.provider,
        team: owner,
      });
      if (summary) running.push([items.at(-1)!, summary]);
    }
    running.forEach(addSubagents);
  }
  for (const { session, name } of sessions) {
    items.push({
      id: JSON.stringify(["session", session.hostId, session.id]),
      parentId: null, groupKey: null, roleColor: null, standalone: true,
      label: name, status: session.status, statusLabel: [words.chat, words.status(session.status)].filter(Boolean).join(" · "),
      provider: session.provider, team: { kind: "session", id: session.id },
    });
  }
  return items;
}

/** The team a pressed node (or a "role ×N" group of one team's members) belongs to. */
export function projectMapTeamOf(node: { kind: "item"; item: ProjectMapItem } | { kind: "group"; members: readonly ProjectMapItem[] }): ProjectMapTeam | null {
  return node.kind === "item" ? node.item.team : node.members[0]?.team ?? null;
}

/** The short name of a provider profile for counts: "claude-pb1" reads "claude". */
export function providerFamily(provider: string): string {
  const id = provider.toLowerCase();
  return providerMark(id) ? id.split(/[-_/.:\s]/)[0] : id;
}

/** How many live sessions run on each provider family, most first. */
export function providerCounts(items: readonly { provider?: string | null; waiting?: boolean; historical?: boolean }[]): { provider: string; n: number }[] {
  const counts = new Map<string, number>();
  for (const item of items) {
    if (!item.provider || item.waiting || item.historical) continue;
    const family = providerFamily(item.provider);
    counts.set(family, (counts.get(family) ?? 0) + 1);
  }
  return [...counts].map(([provider, n]) => ({ provider, n })).sort((a, b) => b.n - a.n || a.provider.localeCompare(b.provider));
}
