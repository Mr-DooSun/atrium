// Synthetic data, made through Paseo's and Atrium's own APIs, so records have the real shape.
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { existsSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { waitFor } from "./daemon.mjs";

/**
 * few: one person's light day. many: a heavy user after some weeks (the size agreed for this work:
 * 20 projects, 200 sessions, 20 teams, 100 subagents). Team sessions count towards `sessions`.
 */
export const SCALES = {
  few: { projects: 2, sessions: 10, teams: 1, members: 2, subagents: 5, parents: 1 },
  mid: { projects: 5, sessions: 50, teams: 5, members: 4, subagents: 20, parents: 2 },
  many: { projects: 20, sessions: 200, teams: 20, members: 4, subagents: 100, parents: 10 },
};
const ai = { providerId: "perf", modelId: "perf", thinkingOptionId: null, modeId: null };

async function inBatches(items, size, task) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(...await Promise.all(items.slice(i, i + size).map(task)));
  return out;
}

export async function seed(d, scaleName, log = () => {}) {
  const scale = SCALES[scaleName];
  if (!scale) throw new Error("Unknown scale " + scaleName);
  const started = Date.now();
  const projects = [];
  for (let i = 0; i < scale.projects; i++) {
    const repo = join(d.home, "repos", `project-${String(i + 1).padStart(2, "0")}`);
    await mkdir(repo, { recursive: true });
    d.git(repo, "init", "-q", "-b", "main");
    await writeFile(join(repo, "sample.txt"), "Synthetic source\n");
    d.git(repo, "add", "sample.txt");
    d.git(repo, "commit", "-qm", "Synthetic source");
    projects.push(await (await d.sdk.workspaces.create({ source: { kind: "directory", path: repo } })).refresh());
  }
  log(`${projects.length} projects`);

  const settled = agent => agent && ["idle", "closed", "error"].includes(agent.status) && !agent.activeTurn;
  async function session(i, parent) {
    const title = `Session ${String(i + 1).padStart(3, "0")}`;
    const project = projects[i % projects.length];
    const agent = await d.sdk.workspaces.ref(project.id).agents.create({ config: { provider: "perf/perf" }, title, ...(parent ? { parent } : {}) });
    await agent.send("perf:reply", { messageId: randomUUID() });
    await waitFor(title + " idle", async () => (await agent.refresh())?.agent, a => a?.lastUserMessageAt && settled(a));
    return { id: agent.id, title, agent, project };
  }
  // A third of the plain sessions are children, so the tree has depth.
  const plain = scale.sessions - scale.teams * (1 + scale.members);
  const roots = Math.ceil(plain * 2 / 3);
  const sessions = await inBatches([...Array(roots).keys()], 10, i => session(i));
  sessions.push(...await inBatches([...Array(plain - roots).keys()], 10, k => session(roots + k, sessions[k % roots].id)));
  log(`${sessions.length} plain sessions`);

  const parents = sessions.slice(0, scale.parents);
  for (const parent of parents) {
    await parent.agent.send(`perf:children ${scale.subagents / scale.parents}`, { messageId: randomUUID() });
    await waitFor(parent.title + " children", async () => (await parent.agent.refresh())?.agent, settled);
  }
  log(`${scale.subagents} subagents under ${parents.length} sessions`);

  const saved = (result, what) => { if (result?.status !== "saved") throw new Error(`${what}: ${JSON.stringify(result).slice(0, 300)}`); return result.team; };
  // Different teams have their own locks, so a few can start side by side.
  const teams = await inBatches([...Array(scale.teams).keys()], 5, async i => {
    const id = `perf-team-${String(i + 1).padStart(2, "0")}`;
    const draft = saved(await d.team("team.create", { id, projectId: projects[i % projects.length].projectId, composition: {
      name: `Team ${String(i + 1).padStart(2, "0")}`, goal: "Synthetic goal for measurement", plannerAi: ai, leaderAi: ai, leaderAiSource: "user", leaderInstructions: "Coordinate.",
      limits: { concurrentMembers: null, totalMembers: null, delegationDepth: 2 },
      roles: ["builder", "reviewer"].map(role => ({ id: role, name: role, instructions: "Synthetic role", ai, permissions: { canDelegate: false, canCreateWorktree: false } })),
    } }), "team.create");
    saved(await d.team("team.approve", { id, expectedRevision: draft.revision }), "team.approve");
    const idle = s => s?.status === "idle" && s.agentId && !s.pendingMessage;
    const refresh = async () => saved(await d.team("team.refresh", { id }), "team.refresh");
    let team = await waitFor(id + " leader", refresh, t => t.status === "active" && idle(t.leader));
    for (let m = 0; m < scale.members; m++) {
      const command = "perf:tool " + JSON.stringify({ name: "team_request_member", args: { requestId: `member-${m + 1}`, roleId: m % 2 ? "reviewer" : "builder", task: `Synthetic task ${m + 1}`, placement: { kind: "inherit" } } });
      saved(await d.team("team.message.send", { id, sessionId: team.leader.id, message: command, messageId: randomUUID() }), "team.message.send");
      team = await waitFor(`${id} member ${m + 1}`, refresh, t => t.members.length === m + 1 && idle(t.leader) && t.members.every(idle));
    }
    return team;
  });
  log(`${teams.length} teams (${teams.reduce((n, t) => n + 1 + t.members.length, 0)} sessions); seeding took ${Math.round((Date.now() - started) / 1000)} s`);
  return { scale, projects, sessions, parents, teams };
}

/** A ledger like a finished project's: 12 tasks per team, each with criteria and a long note. */
export async function seedTasks(d, teams) {
  const call = async (team, name, args) => { const r = await d.fixture({ title: team.composition.name, kind: "tool", tool: { name, args } }); if (!r.ok) throw new Error(`${name}: ${JSON.stringify(r.result).slice(0, 200)}`); return r; };
  await inBatches(teams, 5, async team => {
    for (let i = 0; i < 12; i++) {
      const { result } = await call(team, "team_task_add", { title: `Synthetic task ${i + 1}`, assigneeId: null, doneCriteria: "Checked as described. ".repeat(10) });
      await call(team, "team_task_update", { taskId: result.result.task.id, note: "What was decided and why. ".repeat(36) });
    }
  });
  return status => call(teams[0], "team_task_update", { taskId: "task-1", status });
}

/** Archived sessions, as copies of one seeded session's record. Only while the daemon is stopped. */
export async function addArchived(d, source, count) {
  const folder = join(d.home, "agents"), name = source.id + ".json";
  const place = (await readdir(folder)).find(dir => existsSync(join(folder, dir, name)));
  const record = JSON.parse(await readFile(join(folder, place, name), "utf8"));
  const start = Date.now() - 200 * 86_400_000;
  await inBatches([...Array(count).keys()], 100, async i => {
    const id = randomUUID(), at = new Date(start + i * 60_000).toISOString();
    await writeFile(join(folder, place, id + ".json"), JSON.stringify({ ...record, id, title: `Archived session ${i + 1}: a title of ordinary length`, createdAt: at, updatedAt: at, lastActivityAt: at, lastUserMessageAt: at,
      requiresAttention: false, attentionReason: null, attentionTimestamp: null, archivedAt: at }, null, 2));
  });
}

/**
 * Finished teams, until the record file is about `megabytes` large: copies of a seeded team with new
 * names, everything ended, and long prompts, tasks and reports. Only while the daemon is stopped.
 */
export async function addEndedTeams(d, count, megabytes) {
  const path = join(d.home, "atrium/team", createHash("sha256").update(d.hostId).digest("hex") + ".json");
  const collection = JSON.parse(await readFile(path, "utf8")), model = collection.teams[0], at = new Date(Date.now() - 86_400_000).toISOString();
  const size = () => Buffer.byteLength(JSON.stringify(collection)), text = n => "Synthetic text of the kind that instructions have. ".repeat(Math.ceil(n / 51)).slice(0, n);
  const each = Math.max(0, (megabytes * 1e6 - size()) / count - Buffer.byteLength(JSON.stringify({ ...model, tasks: [] })) - 12 * 260);
  const people = 1 + model.members.length + (model.planner ? 1 : 0), prompt = Math.round(each * .5 / people), note = Math.round(each * .5 / 12);
  for (let i = 0; i < count; i++) {
    const team = structuredClone(model), agents = new Map();
    const end = s => { if (!s) return s; if (!agents.has(s.agentId)) agents.set(s.agentId, randomUUID()); return { ...s, agentId: agents.get(s.agentId), workspaceId: `wks_ended_${i}`, status: "archived", launchPrompt: text(prompt), ...(s.parentAgentId ? { parentAgentId: agents.get(s.parentAgentId) ?? s.parentAgentId } : {}) }; };
    Object.assign(team, { id: `perf-ended-${i + 1}`, status: "closed", closedAt: at, createdAt: at, updatedAt: at, workspaceId: `wks_ended_${i}`, worktrees: [] });
    team.composition.name = `Ended ${i + 1}`;
    team.planner = end(team.planner); team.leader = end(team.leader); team.members = team.members.map(end);
    team.tasks = Array.from({ length: 12 }, (_, t) => ({ id: `task-${t + 1}`, title: `Synthetic task ${t + 1}`, assigneeId: null, createdBy: team.leader.id, status: "done", doneCriteria: "Checked.", notes: [{ at, by: team.leader.id, text: text(Math.min(note, 3900)) }], artifacts: [], createdAt: at, updatedAt: at }));
    collection.teams.push(team);
  }
  await writeFile(path, JSON.stringify(collection), { mode: 0o600 });
  return { teams: collection.teams.length, megabytes: size() / 1e6, prompts: collection.teams.flatMap(t => [t.planner, t.leader, ...t.members]).reduce((n, s) => n + (s?.launchPrompt?.length ?? 0), 0) / 1e6 };
}
