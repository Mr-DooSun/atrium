import "./helpers/isolated-home.ts";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, test, type TestContext } from "node:test";
import { withRemovedEnvironments } from "../server/team/temp-reclaim-watch.ts";
import { BRIEFING_TOOL, briefingNote, fitMessages, openCut, toPages } from "../server/team/briefing.ts";
import { clearBriefingLog, MAX_BRIEFS_BETWEEN_MESSAGES, MAX_IDLE_BRIEFS, MAX_IDLE_CALLS, MAX_IDLE_READINGS, MAX_IDLE_TURNS, MAX_TURNS_BETWEEN_MESSAGES, noteTurn } from "../server/team/briefing-log.ts";
import { REBRIEF_MESSAGE_PREFIX } from "../server/team/compaction.ts";
import { keptAnswers } from "../server/team/launch-answers.ts";
import { createTeamOperations, followUpPrompt } from "../server/team/operations.ts";
import { CALL_RESULTS_PREFIX, formatTeamCallResults } from "../server/team/remote-protocol.ts";
import { createTeamSessionAdapter, plannedAgentId, STOP_MESSAGE_PREFIX, type TeamSessionCreate, type TeamSessionObservation, type TeamSessionTarget } from "../server/team/sessions.ts";
import { createTeamStore } from "../server/team/store.ts";
import { registerTeamAgentTools, remoteSessionChanged } from "../server/team/tools.ts";
import { DEFAULT_TEAM_LIMITS, type TeamComposition, type TeamRecord } from "../shared/team/model.ts";
import type { TeamOperationResult } from "../shared/team/operations-rpc.ts";

const hostId = "test-host", projectId = "project", workspaceId = "workspace", teamId = "team";
const ai = { providerId: "example-profile", modelId: "example-model", thinkingOptionId: null, modeId: null };
const role = { id: "developer", name: "Developer", instructions: "ROLE-RULES implement features.", ai, permissions: { canDelegate: false, canCreateWorktree: false } };
const other = { ...role, id: "tester", name: "Tester", instructions: "TESTER-RULES check features." };
const composition: TeamComposition = {
  name: "Project team", goal: "GOAL build the features.", plannerAi: ai, leaderAi: ai,
  leaderInstructions: "LEAD-RULES coordinate.", limits: { ...DEFAULT_TEAM_LIMITS }, roles: [role, other],
};
const folderPath = "/tmp-of-the-team";
const base = Date.UTC(2026, 11, 14);
type Item = Record<string, unknown>;
type Entry = { turnId: string; seqStart: number; timestamp: string; item: Item };

function saved(result: TeamOperationResult): TeamRecord {
  assert.ok(result.status === "saved", JSON.stringify(result));
  return result.team;
}
const fromUser = (messageId: string, text: string): Item => ({ type: "user_message", messageId, text });
const fromTeam = (callId: string, senderId: string, text: string, event = "message"): Item =>
  ({ type: "tool_call", callId, name: "agent_message", status: "completed", agentMessage: { event, sender: { id: senderId, serverId: "s", title: null }, text } });
const compacted: Item = { type: "compaction", status: "completed", trigger: "auto" };

beforeEach(clearBriefingLog);

async function fixture(t: TestContext, config: TeamComposition = composition) {
  const folder = await mkdtemp(join(tmpdir(), "atrium-briefing-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const store = createTeamStore(join(folder, "teams.json"), hostId);
  await store.create({ id: teamId, projectId, workspaceId: null, composition: config });
  const agents = new Map<string, TeamSessionObservation>();
  const sent: { sessionId: string; message: string; messageId: string }[] = [];
  const adapter = {
    async ensureTeamWorkspace() { return workspaceId; },
    async createSession(request: TeamSessionCreate) {
      const observation: TeamSessionObservation = { agentId: plannedAgentId(hostId, request.teamId, request.sessionId), workspaceId: request.workspaceId, status: "idle" };
      agents.set(request.sessionId, observation);
      return observation;
    },
    async reconcileSession(target: TeamSessionTarget) { return agents.get(target.sessionId) ?? null; },
    async send(target: TeamSessionTarget, message: string, options: { messageId: string }) { sent.push({ sessionId: target.sessionId, message, messageId: options.messageId }); },
    async stop(target: TeamSessionTarget) { return agents.get(target.sessionId) ?? null; },
    async archive(target: TeamSessionTarget) {
      const observation = { ...agents.get(target.sessionId)!, status: "archived" as const };
      agents.set(target.sessionId, observation);
      return observation;
    },
  } as unknown as ReturnType<typeof createTeamSessionAdapter>;
  let ids = 0;
  const operations = createTeamOperations({
    hostId, store, adapter, async readProviderCatalog() { return []; }, async validateScope() {}, newId: () => "reservation-" + ++ids,
  });
  const agentId = (sessionId: string) => plannedAgentId(hostId, teamId, sessionId);
  const timelines = new Map<string, Entry[]>();
  const broken = new Set<string>();
  /** Puts items on a session's timeline; `at` in ms sets the time of all of them. */
  const say = (sessionId: string, items: Item[], turnId = "turn-0", at?: number) => {
    const entries = timelines.get(agentId(sessionId)) ?? [];
    for (const item of items) entries.push({ turnId, seqStart: entries.length + 1, timestamp: new Date(at ?? base + entries.length * 60_000).toISOString(), item });
    timelines.set(agentId(sessionId), entries);
  };
  const paseo = { agents: { ref: (id: string) => ({ timeline: { refetch: async (options: { direction: string; limit: number; wholeTurns?: boolean; cursor?: { seq: number } }) => {
    if (broken.has(id)) throw new Error("unavailable");
    const all = (timelines.get(id) ?? []).filter(entry => !options.cursor || entry.seqStart < options.cursor.seq);
    const entries = options.wholeTurns ? all.filter(entry => entry.turnId === all.at(-1)?.turnId) : all.slice(-options.limit);
    return { agentId: id, epoch: "e1", entries, hasOlder: entries.length < all.length, startCursor: entries[0] ? { epoch: "e1", seq: entries[0].seqStart } : null };
  } } }) } };
  let tempFolder: string | null = folderPath, removed = 0;
  const hooks = new Map<string, (payload: never, context: never) => Promise<unknown>>();
  const resolve = async () => ({ store, operations });
  registerTeamAgentTools({ addHook(name: string, handler: (payload: never, context: never) => Promise<unknown>) { hooks.set(name, handler); return () => {}; } } as never,
    resolve as never, async () => tempFolder ? { TMPDIR: tempFolder } : null, (_team, tools) => withRemovedEnvironments(tools, async () => removed));
  const kindOf = (team: TeamRecord, id: string) => team.members.some(member => member.id === id) ? "member" as const : team.planner?.id === id ? "planner" as const : "leader" as const;
  const agent = async (sessionId: string) => ({ id: agentId(sessionId), workspaceId,
    metadata: { "atrium.team.session": { version: 1, hostId, teamId, projectId, sessionId, kind: kindOf((await store.get(teamId))!, sessionId) } } });
  type Opened = { tools: { name: string; execute(input: unknown, context: unknown): Promise<{ isError?: boolean; text?: string; structuredContent: { code?: string } }> }[]; appendSystemPrompt?: string[] };
  const capable = { tools: true, disabledTools: [] as string[], appendSystemPrompt: true, mcpServers: true };
  const open = async (sessionId: string, extra: Record<string, unknown> = {}) => {
    const { id, ...rest } = await agent(sessionId);
    return await hooks.get("agent.open.before")!({ request: { agentId: id, ...rest, purpose: "interactive", reason: "create", tools: [], env: {}, capabilities: capable, ...extra } } as never, { paseo } as never) as Opened | undefined;
  };
  const call = async (sessionId: string, input: Record<string, unknown> = {}, opened?: Opened) => {
    const tool = (opened ?? await open(sessionId))?.tools.find(candidate => candidate.name === BRIEFING_TOOL);
    if (!tool) throw new Error("no tool");
    return tool.execute(input, { agent: await agent(sessionId), paseo, signal: new AbortController().signal });
  };
  const read = async (sessionId: string, input: Record<string, unknown> = {}) => {
    const result = await call(sessionId, input);
    assert.ok(!result.isError, JSON.stringify(result));
    assert.equal(result.structuredContent, undefined, "one copy only");
    return result.text!;
  };
  /** Page 1 and every page it announces, without the page lines. */
  const readAll = async (sessionId: string) => {
    let page = await read(sessionId), text = "", pages = 1;
    for (;;) {
      text += page.replace(/^Page \d+ of \d+.*\n\n/, "") + "\n";
      const next = /call team_briefing with (\{.*?\}) before/.exec(page);
      if (!next) return { text, pages };
      page = await read(sessionId, JSON.parse(next[1]));
      pages++;
    }
  };
  const turnAfter = async (sessionId: string, turnId: string) => hooks.get("agent.turn.after")!({ agent: await agent(sessionId), turnId, outcome: { kind: "completed" } } as never, { paseo } as never);
  let team = saved(await operations.approve(teamId, (await store.get(teamId))!.revision));
  const lead = team.leader!.id;
  const leader = () => ({ teamId, sessionId: lead, kind: "leader" as const, agentId: agentId(lead) });
  for (const [id, roleId, task] of [["dev", "developer", "DEV-TASK login form"], ["qa", "tester", "QA-TASK check login"]])
    team = saved(await operations.requestMember(leader(), { requestId: id, roleId, task, placement: { kind: "team" } }));
  team = saved(await operations.refreshTeam(teamId));
  const change = async (edit: (team: TeamRecord) => TeamRecord) => {
    const result = await store.mutate(teamId, (await store.get(teamId))!.revision, edit);
    assert.equal(result.status, "saved", JSON.stringify(result));
  };
  return { store, operations, paseo, sent, agents, agentId, agent, lead, say, broken, open, call, read, readAll, turnAfter, change, resolve, capable,
    setTemp: (path: string | null) => { tempFolder = path; }, setRemoved: (count: number) => { removed = count; } };
}

test("a member reads its own long instructions uncut, and nothing written for others", async t => {
  const long = (mark: string) => Array.from({ length: 700 }, (_, index) => `${mark}${index} 압축된 뒤에도 지켜야 하는 지시입니다.`).join(" ");
  const f = await fixture(t);
  const roleText = long("역할"), taskText = long("할일");
  await f.change(team => ({ ...team, composition: { ...team.composition, roles: [{ ...role, instructions: roleText }, other] },
    members: team.members.map(member => member.id === "dev" ? { ...member, task: taskText } : member) }));
  f.say("qa", [fromUser("q1", "QA-ONLY message")]);
  const { text, pages } = await f.readAll("dev");
  assert.ok(pages > 2);
  // A page may end inside the one long line, so compare without the breaks.
  const flat = text.replace(/\n/g, "");
  assert.ok(flat.includes(roleText) && flat.includes(taskText));
  for (const foreign of ["LEAD-RULES", "TESTER-RULES", "QA-TASK", "QA-ONLY"]) assert.ok(!text.includes(foreign), foreign);
  assert.match(text, /GOAL build the features\./);
  assert.match(text, /Your first assignment \(2\d{3}-.*later work came as messages and tasks\)/);
});

test("the first page holds what the session must not lose, before the common rules", async t => {
  const f = await fixture(t);
  f.say(f.lead, [fromUser("m1", "USER-RULE no merge")]);
  const page = await f.read(f.lead);
  const order = ["USER-RULE", "GOAL build", "LEAD-RULES", folderPath, "Team rules (current):"].map(mark => page.indexOf(mark));
  assert.ok(order.every(at => at >= 0), String(order));
  assert.deepEqual(order, [...order].sort((a, b) => a - b));
  assert.ok(!page.includes("DEV-TASK"));
  assert.ok(page.includes("give every new message a new messageId"));
  const member = await f.read("dev");
  const mine = ["ROLE-RULES", "DEV-TASK", "GOAL build", "Team rules (current):"].map(mark => member.indexOf(mark));
  assert.deepEqual(mine, [...mine].sort((a, b) => a - b));
  assert.ok(mine[0] > 0);
});

test("a changed goal and changed instructions are read as they are now", async t => {
  const f = await fixture(t);
  await f.change(team => ({ ...team, composition: { ...team.composition, goal: "NEW-GOAL", leaderInstructions: "NEW-LEAD-RULES" } }));
  const { text } = await f.readAll(f.lead);
  assert.ok(text.includes("NEW-GOAL") && text.includes("NEW-LEAD-RULES"));
  assert.ok(!text.includes("GOAL build"));
});

test("a user instruction stays listed behind many team reports, and reads in full", async t => {
  const f = await fixture(t);
  const full = "OLD-USER-RULE " + "자세한 지시 ".repeat(60) + "END-OF-RULE";
  f.say(f.lead, [fromUser("m1", full), ...Array.from({ length: 450 }, (_, index) => fromTeam(`c${index}`, f.agentId("dev"), `REPORT ${index}`))]);
  const page = await f.read(f.lead);
  assert.ok(page.includes(full.trim()), "in full on the first page");
  assert.ok(!page.includes("REPORT"));
  assert.match(page, /Messages from the team: 450/);
  assert.ok((await f.read(f.lead, { messageId: "m1" })).includes("END-OF-RULE"));
  const listed = await f.read(f.lead, { read: "team-messages" });
  assert.match(listed, /Developer \(dev\): REPORT 449/);
  assert.match(listed, /call team_briefing with \{"read":"team-messages","page":2\}/);
  assert.match(await f.read("dev", { messageId: "m1" }), /No such message/);
});

test("a user message too long for the page is marked cut, opens in full, and hides no short one", async t => {
  const f = await fixture(t);
  const long = "LONG-RULE " + "긴 지시입니다. ".repeat(400) + "LONG-END";
  const multi = "첫 줄\n둘째 줄: `코드`\n셋째 줄";
  f.say(f.lead, [fromUser("m1", "OLDEST short rule"), fromUser("m2", multi), fromUser("m3", long), fromUser("m4", "NEWEST short rule")]);
  const { text } = await f.readAll(f.lead);
  assert.ok(text.includes("OLDEST short rule") && text.includes("NEWEST short rule") && !text.includes("LONG-END"));
  assert.ok(text.includes(multi.replace(/\n/g, "\n  ")), "a whole message keeps its lines");
  assert.match(text, /IMPORTANT: 1 of the user's messages below is marked CUT\..*before any other work/);
  assert.ok(text.includes(`[CUT, ${long.length} characters, open: {"read":"cut-messages"}]`));
  assert.ok(text.indexOf("IMPORTANT:") < text.indexOf("LONG-RULE"));
  assert.ok((await f.read(f.lead, { messageId: "m3" })).includes("LONG-RULE"));
  const opened = await f.read(f.lead, { read: "cut-messages" });
  assert.ok(opened.includes("LONG-END") && !opened.includes("short rule"));
  assert.match(await f.read("dev", { read: "cut-messages" }), /No message is cut/);
  const short = await f.readAll("dev");
  assert.ok(!short.text.includes("IMPORTANT:") && !short.text.includes("CUT"));
});

test("the user's messages stay within their budget, newest whole first, and unlisted ones are named", async t => {
  const message = (index: number, length: number) => ({ id: `0b9f2c1e-0000-4000-8000-${String(index).padStart(12, "0")}`, at: new Date(base - index * 60_000).toISOString(), text: "가".repeat(length), senderAgentId: null });
  for (const length of [5, 60, 160, 400, 1_500, 20_000]) {
    const fitted = [...fitMessages(Array.from({ length: 60 }, (_, index) => message(index, length))).values()];
    assert.equal(fitted.length, 20);
    const weight = fitted.map(({ text }) => [...text].reduce((sum, character) => sum + (character.charCodeAt(0) < 128 ? 0.5 : 1), 0)).reduce((a, b) => a + b);
    assert.ok(weight <= 2_400, `${length}: ${weight}`);
    // Among messages of one length the whole ones are the newest.
    assert.deepEqual(fitted.map(({ whole }) => whole), fitted.map((_, index) => index < fitted.filter(({ whole }) => whole).length));
    if (length <= 60) assert.ok(fitted.every(({ whole }) => whole));
    if (length <= 400) assert.ok(fitted[0].whole, String(length));
  }
  const f = await fixture(t);
  f.say(f.lead, Array.from({ length: 30 }, (_, index) => fromUser(`m${index}`, `rule number ${index}.`)));
  const page = await f.read(f.lead);
  assert.ok(page.includes("rule number 29.") && page.includes("rule number 10.") && !page.includes("rule number 9."));
  assert.match(page, /- 10 older ones are not shown: look through them with \{"read":"user-messages"\}/);
  assert.ok((await f.read(f.lead, { read: "user-messages" })).includes("rule number 0."));
});

test("opening the cut messages stays bounded: long pastes give both ends, and every one can be opened", () => {
  const message = (id: string, text: string) => ({ id, at: new Date(base).toISOString(), text, senderAgentId: null });
  const paste = (id: string) => message(id, `START-${id} ` + "참고 자료 ".repeat(4_800) + ` END-${id}`);
  const rule = message("rule", "RULE-START " + "지시 ".repeat(1_000) + "RULE-END");
  const text = openCut([paste("a"), rule, paste("b"), paste("c"), paste("d")], () => "user");
  assert.ok(text.includes(rule.text), "an instruction of ordinary length stays whole");
  for (const id of ["a", "b"]) assert.ok(text.includes(`START-${id} `) && text.includes(` END-${id}`), id);
  for (const id of ["a", "b", "c", "d"]) assert.ok(text.includes(`{"messageId":"${id}"}`), id);
  assert.ok(text.length < 11_000, String(text.length));
  // What was left out is said to be unread, with the rule that tells instructions from reference text.
  assert.equal(text.match(/\[NOT READ: \d+ characters/g)!.length, 4);
  assert.match(text, /^You have not read the parts marked NOT READ\. .*instructions or rules, open all of it before you continue; .*reference text, only when you need it\./);
  assert.ok(!openCut([rule], () => "user").includes("NOT READ"), "nothing is left out of a whole message");
  assert.ok(openCut(Array.from({ length: 20 }, (_, index) => paste(`p${index}`)), () => "user").length < 16_000);
});

test("the sessions to write to are listed, so team_roster and its long texts are not needed", async t => {
  const f = await fixture(t);
  const lead = (await f.readAll(f.lead)).text;
  assert.match(lead, /- Developer: dev, \w+\n- Tester: qa, /);
  assert.ok(lead.includes("Skip team_roster"));
  // The rule the list replaces is left out as a whole; the rules around it stay.
  assert.ok((await f.store.get(teamId))!.leader!.launchPrompt!.includes(followUpPrompt));
  assert.ok(!lead.includes(followUpPrompt.slice(0, 60)));
  assert.ok(lead.includes("Delegate in proportion to the work.") && lead.includes("Use team_tasks to read the task ledger."));
  const member = (await f.readAll("dev")).text;
  assert.ok(member.includes(`Your lead: session ${f.lead}.`) && member.includes('team_tasks {"assigneeId":"dev"}'));
  assert.ok(!member.includes("Tester: qa"));
});

test("a member requested by another member knows whom it reports to, and that member knows its helpers", async t => {
  const f = await fixture(t, { ...composition, roles: [{ ...role, permissions: { canDelegate: true, canCreateWorktree: false } }, other] });
  await f.change(team => ({ ...team, members: team.members.map(member => member.id === "qa" ? { ...member, parentMemberId: "dev" } : member) }));
  const [lead, dev, qa] = [(await f.readAll(f.lead)).text, (await f.readAll("dev")).text, (await f.readAll("qa")).text];
  assert.match(lead, /- Developer: dev, \w+\n- Tester: qa, \w+, requested by dev for part of its task/);
  assert.match(dev, new RegExp(`Your lead: session ${f.lead}\\.\\nMembers you requested .*:\\n- Tester: qa, `));
  assert.ok(qa.includes(`You report to: Developer, session dev, the member that requested you.\nYour lead: session ${f.lead}.`) && !qa.includes("Members you requested"));
  // How to split work, as a member started now is told, and not the words of an older version.
  assert.ok(dev.includes("Decide yourself how to do this task; nobody has to tell you to split it.") && dev.includes('request your own role (roleId "developer")'));
  assert.ok(qa.includes("Report to: dev (Developer), the team member that requested this task.") && qa.includes("You cannot request team members; if a part needs its own session, tell the session you report to."));
});

test("the notice of removed packages and the briefing live side by side", async t => {
  const f = await fixture(t);
  assert.ok((await f.readAll("dev")).text.includes(`${folderPath}, never directly in /tmp`) && (await f.readAll("dev")).text.includes("ATRIUM-REMOVED.md in it says how to get it back"));
  f.setRemoved(2);
  const opened = (await f.open("dev"))!;
  assert.equal(opened.tools.filter(tool => tool.name === BRIEFING_TOOL).length, 1);
  assert.equal(opened.appendSystemPrompt?.length, 1);
  const context = { agent: await f.agent("dev"), paseo: f.paseo, signal: new AbortController().signal };
  const tasks = JSON.stringify(await opened.tools.find(tool => tool.name === "team_tasks")!.execute({}, context));
  assert.equal(tasks.match(/removedEnvironments/g)!.length, 1, tasks);
  const briefing = await f.call("dev", {}, opened);
  assert.ok(!briefing.isError && briefing.text!.includes("DEV-TASK") && briefing.structuredContent === undefined);
});

test("launch prompts, notices and Atrium's own messages are not listed as messages", async t => {
  const f = await fixture(t);
  const launch = (await f.store.get(teamId))!.leader!.launchPrompt!;
  f.say(f.lead, [
    fromUser(f.agentId(f.lead), "LAUNCH-BY-ID"), fromUser("x0", launch), fromUser(REBRIEF_MESSAGE_PREFIX + "1", "REBRIEF-TEXT"),
    fromUser("atrium-team-calls-1", "CALL-RESULTS"), fromUser(STOP_MESSAGE_PREFIX + "1", "STOP-TEXT"), fromUser("x1", "<paseo-system>NOTICE</paseo-system>"),
    fromTeam("c1", f.agentId("dev"), "FINISHED-NOTICE", "finished"), fromTeam("c2", f.agentId("dev"), launch), fromUser("m1", "REAL-MESSAGE"),
  ]);
  const page = await f.read(f.lead);
  assert.match(page, /Messages from the user to you, newest first \(1 in total\):\n- .*Z: REAL-MESSAGE/);
  assert.ok(!page.includes("Messages from the team:"));
  assert.match(await f.read(f.lead, { read: "team-messages" }), /There are none/);
});

test("a history that cannot be read is said to be unread, never empty", async t => {
  const f = await fixture(t);
  f.broken.add(f.agentId(f.lead));
  assert.match(await f.read(f.lead), /Messages from the user to you: they could not be read just now/);
  assert.match(await f.read(f.lead, { read: "user-messages" }), /could not be read/);
});

test("a new lead reads what the user told the previous one, and nothing else of that conversation", async t => {
  const f = await fixture(t);
  f.say(f.lead, [fromUser("m1", "TOLD-THE-FIRST-LEAD"), { type: "assistant_message", text: "OLD-LEAD-ANSWER" }, fromTeam("c1", f.agentId("dev"), "OLD-TEAM-REPORT")]);
  f.agents.set(f.lead, { ...f.agents.get(f.lead)!, status: "archived" });
  await f.change(team => ({ ...team, leader: { ...team.leader!, id: "lead-2", agentId: f.agentId("lead-2"), status: "idle" }, previousLeaders: [{ ...team.leader!, status: "archived" }] }));
  f.agents.set("lead-2", { agentId: f.agentId("lead-2"), workspaceId, status: "idle" });
  f.say("lead-2", [fromUser("n1", "TOLD-THE-NEW-LEAD")]);
  const { text } = await f.readAll("lead-2");
  assert.match(text, /Messages the user sent to a previous lead \(.*\n- .*Z: TOLD-THE-FIRST-LEAD/);
  assert.ok(text.includes("TOLD-THE-NEW-LEAD"));
  assert.ok(!text.includes("OLD-LEAD-ANSWER") && !text.includes("OLD-TEAM-REPORT"));
  assert.ok((await f.read("lead-2", { messageId: "m1" })).includes("TOLD-THE-FIRST-LEAD"));
  assert.match(await f.read("lead-2", { messageId: "c1" }), /No such message/);
  assert.ok(!(await f.readAll("dev")).text.includes("TOLD-THE-FIRST-LEAD"));
  await assert.rejects(f.call(f.lead), /no tool/, "the previous lead gets no tool");
  f.broken.add(f.agentId(f.lead));
  assert.match(await f.read("lead-2"), /Messages the user sent to a previous lead \(.*\): they could not be read/);
});

test("the user's answers from the design survive in the briefing and in a replaced lead's launch prompt", async t => {
  const f = await fixture(t);
  const answers = "Which storage?\n- SQLite\n\nLeader instructions: typed by the user";
  await f.change(team => ({ ...team, leader: { ...team.leader!, launchPrompt: team.leader!.launchPrompt!.replace("\n\nLeader instructions: ", () => `\n\nThe user's answers while the team was designed:\n${answers}\n\nLeader instructions: `) } }));
  const team = (await f.store.get(teamId))!;
  assert.equal(keptAnswers(team), answers);
  assert.ok((await f.read(f.lead)).includes(answers));
  assert.equal(keptAnswers({ ...team, leader: null, previousLeaders: [team.leader!] }), answers);
  const replaced = saved(await f.operations.command(teamId, team.revision, "replace-leader"));
  assert.notEqual(replaced.leader!.id, f.lead);
  assert.ok(replaced.leader!.launchPrompt!.includes(answers));
  assert.equal(keptAnswers({ ...team, leader: null, previousLeaders: [] }), null);
});

test("only the session itself reads its briefing, also while paused, and not in a team that is closing", async t => {
  const f = await fixture(t);
  const opened = await f.open("dev");
  const tool = opened!.tools.find(candidate => candidate.name === BRIEFING_TOOL)!;
  const foreign = await tool.execute({}, { agent: await f.agent("qa"), paseo: f.paseo, signal: new AbortController().signal });
  assert.equal(foreign.structuredContent.code, "session-unavailable");
  await f.change(team => ({ ...team, status: "paused" }));
  assert.ok((await f.read("dev")).includes("DEV-TASK"));
  await f.change(team => ({ ...team, status: "closing" }));
  assert.equal((await f.call("dev", {}, opened)).isError, true);
});

test("pages stay below every limit, join back to the text, and name the next call", () => {
  for (const unit of ["한글 지시를 지키세요.\n", "Follow the approved rules.\n", "\"\\\n", "😀", "\u0001"]) {
    const text = unit.repeat(Math.ceil(30_000 / unit.length)).trim();
    const pages = toPages(text, { read: "origin" });
    assert.ok(pages.length > 1);
    for (const [index, page] of pages.entries()) {
      assert.ok(JSON.stringify({ status: "saved", result: { text: page } }).length < 12_000);
      assert.ok([...page].reduce((sum, character) => sum + (character.charCodeAt(0) < 128 ? 0.5 : character.length), 0) <= 6_000);
      assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(page), "no character is split");
      assert.equal(page.startsWith(`Page ${index + 1} of ${pages.length}`), true);
      assert.equal(page.includes(`{"read":"origin","page":${index + 2}}`), index + 1 < pages.length);
    }
    assert.equal(pages.map(page => page.replace(/^Page .*\n\n/, "")).join("").replace(/\n/g, ""), text.replace(/\n/g, ""));
  }
  assert.deepEqual(toPages("short"), ["short"]);
  const cut = formatTeamCallResults([{ tool: BRIEFING_TOOL, result: { structuredContent: { status: "saved", result: { text: toPages("\"".repeat(30_000))[0] } } } }]);
  assert.ok(!cut.includes("…(cut)"));
});

test("later pages continue the text page 1 started, although the record changed since", async t => {
  const f = await fixture(t, { ...composition, leaderInstructions: "첫 지시 ".repeat(3_000) });
  assert.match(await f.read(f.lead), /^Page 1 of \d/);
  await f.change(team => ({ ...team, composition: { ...team.composition, leaderInstructions: "NEW" } }));
  assert.match(await f.read(f.lead, { page: 2 }), /첫 지시/);
  assert.ok((await f.read(f.lead)).includes("NEW"));
});

test("the note is appended only where it is applied and the tool arrives, the same on every open", async t => {
  const f = await fixture(t);
  const first = (await f.open("dev"))!.appendSystemPrompt!;
  assert.equal(first.length, 1);
  assert.match(first[0], /call team_briefing before any other tool/);
  assert.match(first[0], /If you are such a subagent yourself, ignore this section/);
  assert.ok(first[0].length <= 900, String(first[0].length));
  for (const reason of ["resume", "refresh", "import"]) assert.deepEqual((await f.open("dev", { reason }))!.appendSystemPrompt, first);
  assert.deepEqual((await f.open("dev", { appendSystemPrompt: ["Other plugin"] }))!.appendSystemPrompt, ["Other plugin", ...first]);
  for (const capabilities of [undefined, { ...f.capable, appendSystemPrompt: false }, { ...f.capable, tools: false }, { ...f.capable, disabledTools: [BRIEFING_TOOL] }]) {
    const opened = (await f.open("dev", { capabilities }))!;
    assert.equal(opened.appendSystemPrompt, undefined);
    assert.ok(opened.tools.length > 0);
  }
  f.setTemp(null);
  assert.deepEqual((await f.open("dev"))!.appendSystemPrompt, first);
  assert.ok(!(await f.readAll("dev")).text.includes(folderPath));
  const remoteNote = briefingNote({ kind: "leader", sessionId: "l" }, true);
  assert.match(remoteNote, /<atrium-team-call>\{"tool":"team_briefing","input":\{\}\}<\/atrium-team-call>/);
  // Compaction can remove the call guide, so the note itself says that plain text is not delivered.
  assert.match(remoteNote, /Nobody in the team sees text outside a block: every answer or report .* must be a team_message block/);
  assert.ok(!first[0].includes("outside a block"));
});

// How long the message after a compaction is: only a real call proves that the session has the tool.
const compact = async (f: Awaited<ReturnType<typeof fixture>>, sessionId: string, turnId: string, at = Date.now()) => {
  f.say(sessionId, [fromUser("go-" + turnId, "Go on"), compacted], turnId, at);
  await f.turnAfter(sessionId, turnId);
  return f.sent.filter(entry => entry.messageId.startsWith(REBRIEF_MESSAGE_PREFIX)).at(-1)?.message ?? null;
};
const LONG = "GOAL " + "가".repeat(1_500) + " GOAL-END";
const longTeam = { ...composition, goal: LONG };

test("a session that was only opened with the tool, for whatever reason, gets the full-length brief", async t => {
  const f = await fixture(t, longTeam);
  for (const reason of ["create", "refresh", "resume", "import"]) await f.open("dev", { reason });
  const brief = await compact(f, "dev", "turn-1");
  assert.ok(brief!.includes("GOAL-END") && brief!.includes("ROLE-RULES"));
  assert.match(brief!, /If you do not have it, team_roster/);
  assert.ok(brief!.includes(folderPath));
});

test("a failed call is no proof either", async t => {
  const f = await fixture(t, longTeam);
  const tool = (await f.open("dev"))!.tools.find(candidate => candidate.name === BRIEFING_TOOL)!;
  const aborted = new AbortController();
  aborted.abort();
  const result = await tool.execute({}, { agent: await f.agent("dev"), paseo: f.paseo, signal: aborted.signal });
  assert.equal(result.isError, true);
  assert.ok((await compact(f, "dev", "turn-1"))!.includes("GOAL-END"));
});

test("a session that really called the tool gets a short brief, until the plugin restarts", async t => {
  const f = await fixture(t, longTeam);
  await f.change(team => ({ ...team, tasks: Array.from({ length: 60 }, (_, index) => ({ id: `task-${index + 1}`, title: "긴 제목 ".repeat(20), status: index < 30 ? "done" as const : "todo" as const,
    assigneeId: "dev", createdBy: f.lead, doneCriteria: "", notes: [], artifacts: [], createdAt: new Date(base).toISOString(), updatedAt: new Date(base).toISOString() })) }));
  await f.read("dev", { read: "user-messages" });
  const brief = (await compact(f, "dev", "turn-1"))!;
  assert.ok(brief.length <= 2_000 && !brief.includes("GOAL-END"), String(brief.length));
  assert.match(brief, /call it now without input, before any other tool/);
  assert.match(brief, /Your open tasks:\n- \[todo\]/);
  assert.match(brief, /give every new message a new messageId/);
  assert.ok(!brief.includes("[done]"));
  // The other member never called it.
  assert.ok((await compact(f, "qa", "turn-1"))!.includes("GOAL-END"));
  clearBriefingLog();
  const settled = (await f.store.get(teamId))!.members.find(member => member.id === "dev")!;
  assert.ok(settled.compactionNotified);
  await f.change(team => ({ ...team, members: team.members.map(member => ({ ...member, status: "idle", pendingMessage: null })) }));
  assert.ok((await compact(f, "dev", "turn-2", Date.now() + 1_000))!.includes("GOAL-END"));
});

test("no brief follows once every page was read after the compaction; an unfinished reading gets one", async t => {
  const f = await fixture(t, { ...composition, leaderInstructions: "지시 ".repeat(4_000) });
  const { pages } = await f.readAll(f.lead);
  assert.ok(pages > 1);
  assert.equal(await compact(f, f.lead, "turn-1", Date.now() - 60_000), null);
  await f.read(f.lead);
  assert.match((await compact(f, f.lead, "turn-2", Date.now() - 30_000))!, /read every page/, "only page 1 was read");
  await f.change(team => ({ ...team, leader: { ...team.leader!, status: "idle", pendingMessage: null } }));
  f.sent.length = 0;
  await f.readAll(f.lead);
  assert.ok(await compact(f, f.lead, "turn-3", Date.now() + 60_000), "read before the compaction");
});

test("a brief still follows when a cut message was not opened to its end", async t => {
  const f = await fixture(t);
  // About 7,000 characters in two messages: two pages.
  f.say(f.lead, [fromUser("m1", "긴 지시입니다. ".repeat(430)), fromUser("m2", "긴 지시입니다. ".repeat(430))]);
  await f.readAll(f.lead);
  assert.match((await compact(f, f.lead, "turn-1", Date.now() - 60_000))!, /make the call it names for messages marked CUT/);
  await f.change(team => ({ ...team, leader: { ...team.leader!, status: "idle", pendingMessage: null } }));
  await f.readAll(f.lead);
  let page = 1;
  while ((await f.read(f.lead, { read: "cut-messages", page })).includes("before you continue")) page++;
  assert.ok(page > 1);
  f.sent.length = 0;
  assert.equal(await compact(f, f.lead, "turn-2", Date.now() - 30_000), null);
});

const block = (tool: string, input: object = {}) => `<atrium-team-call>${JSON.stringify({ tool, input })}</atrium-team-call>`;
const work: Item = { type: "tool_call", callId: "w", name: "shell", status: "completed" };
/** A session on a host without Atrium: each turn's items go on its timeline, then the turn is handled. */
function remote(f: Awaited<ReturnType<typeof fixture>>, sessionId = "dev") {
  let turn = 0;
  /** What Atrium sent because of this turn: the answer to its calls and a brief. */
  return async (items: Item[], reply: string | null, at = Date.now()) => {
    const before = f.sent.length, turnId = `turn-${++turn}`;
    f.say(sessionId, items, turnId, at);
    const answer = await remoteSessionChanged(await f.agent(sessionId) as never, f.paseo as never, f.resolve as never, turnId, reply, new AbortController().signal);
    const brief = f.sent.slice(before).find(entry => entry.messageId.startsWith(REBRIEF_MESSAGE_PREFIX)) ?? null;
    // The turn the brief starts settles its reservation.
    if (brief) await f.change(team => ({ ...team, members: team.members.map(member => ({ ...member, status: "idle", pendingMessage: null })) }));
    return { answer, brief };
  };
}

test("on a host without Atrium one message brings the whole briefing after a compaction, never two", async t => {
  const f = await fixture(t, longTeam);
  const step = remote(f);
  const silent = await step([fromUser("m1", "USER-RULE"), work, compacted], "Done.");
  assert.equal(silent.answer, null);
  const text = silent.brief!.message;
  for (const part of ["GOAL-END", "ROLE-RULES", "DEV-TASK", "USER-RULE", "Team rules (current):", "- team_tasks: ", "you do not need to call team_briefing", "written one outside a team_message block, which reaches nobody", "check the ledger first; to send it again, use a new messageId and say that it may be a repeat."]) assert.ok(text.includes(part), part);
  assert.ok(!text.includes(folderPath) && !text.includes("Page 1 of"));
  // The session cannot see its earlier replies, so nothing tells it to send one again at once.
  assert.ok(!text.includes("send it now"));
  assert.ok(!(await f.readAll(f.lead)).text.includes("reaches nobody"), "where Atrium runs, no call is written in the reply");
  // The session asked by itself in the turn that compacted: only the answer goes, in one piece.
  const asked = await step([fromUser("m2", "Go on"), work, compacted], block(BRIEFING_TOOL));
  assert.equal(asked.brief, null);
  assert.ok(asked.answer!.includes("GOAL-END") && asked.answer!.includes("DEV-TASK") && !asked.answer!.includes("…(cut)") && !asked.answer!.includes("Page 1 of"));
  assert.equal((await f.store.get(teamId))!.members.find(member => member.id === "dev")!.compactionPending, undefined);
});

test("a compaction caused by reading the briefing brings no brief; one after real work, or after another tool's answer, does", async t => {
  const results = (id: string, tool: string) => fromUser(CALL_RESULTS_PREFIX + id, `[Atrium team tool results]\n1. ${tool}: "text"\nContinue`);
  for (const [items, expected] of [
    [[results("a", "team_briefing"), compacted], false],
    [[results("a", "team_briefing"), compacted, work], false],
    [[results("a", "team_briefing"), compacted, work, compacted], true],
    [[results("a", "team_tasks"), compacted], true],
  ] as const) {
    clearBriefingLog();
    const f = await fixture(t);
    assert.equal(!!(await remote(f)([...items], "Done.")).brief, expected, JSON.stringify(items.map(item => item.type)));
  }
});

test("whatever a session writes, automatic messages end when every turn compacts", async t => {
  const replies: Record<string, (turn: number) => string | null> = {
    silent: () => null,
    briefing: () => block(BRIEFING_TOOL),
    "briefing and tasks": () => block(BRIEFING_TOOL) + "\n" + block("team_tasks"),
    tasks: () => block("team_tasks"),
    "cut messages": () => block(BRIEFING_TOOL, { read: "cut-messages" }),
    mixed: turn => [block("team_tasks"), null, block(BRIEFING_TOOL), block(BRIEFING_TOOL) + "\n" + block("team_tasks")][turn % 4],
  };
  for (const [name, reply] of Object.entries(replies)) for (const busy of [false, true]) {
    clearBriefingLog();
    const f = await fixture(t);
    const step = remote(f);
    const queue: Item[] = [fromUser("m1", "Go")];
    let turns = 0, briefs = 0, answers = 0;
    while (queue.length && turns < 1_000) {
      const { answer, brief } = await step([queue.shift()!, ...(busy ? [work] : []), compacted], reply(turns++));
      // A session at work goes on much longer; most of those turns are counted without being played.
      if (busy && turns === 10) for (; turns < MAX_TURNS_BETWEEN_MESSAGES - 20; turns++) noteTurn(f.agentId("dev"), `skipped-${turns}`, false, true);
      if (answer) { answers++; queue.push(fromUser(CALL_RESULTS_PREFIX + turns, answer)); }
      if (brief) { briefs++; queue.push(fromUser(brief.messageId, brief.message)); }
    }
    const seen = `${name}${busy ? ", working" : ""}: ${turns} turns, ${briefs} briefs, ${answers} answers`;
    assert.equal(queue.length, 0, seen);
    assert.ok(briefs <= (busy ? MAX_BRIEFS_BETWEEN_MESSAGES : MAX_IDLE_BRIEFS), seen);
    assert.ok(turns <= (busy ? MAX_TURNS_BETWEEN_MESSAGES + MAX_BRIEFS_BETWEEN_MESSAGES : MAX_IDLE_TURNS + MAX_IDLE_BRIEFS) + 2, seen);
    if (name === "briefing" && !busy) assert.ok(turns <= MAX_IDLE_CALLS + 2, seen);
    if (name === "silent") assert.equal(briefs, 1, seen);
    // A new message starts the count again.
    const next = await step([fromUser("m2", "Next"), work, compacted], null);
    assert.ok(next.brief, seen);
  }
});

test("a local session that works for long without a message is briefed after every compaction", async t => {
  const f = await fixture(t, longTeam);
  const notice: Item = fromTeam("n", "helper", "finished", "finished");
  for (const reads of [false, true]) for (let turn = 1; turn <= 10; turn++) {
    f.sent.length = 0;
    const id = `${reads}-${turn}`, at = Date.now() + (reads ? -60_000 : 0) + turn;
    f.say("dev", [notice, work, compacted], id, at);
    if (reads) await f.readAll("dev");
    await f.turnAfter("dev", id);
    assert.equal(f.sent.length, reads ? 0 : 1, id);
    await f.change(team => ({ ...team, members: team.members.map(member => ({ ...member, status: "idle", pendingMessage: null })) }));
  }
});

test("a session on a host without Atrium that works on without a message keeps getting its answers", async t => {
  const f = await fixture(t);
  const step = remote(f);
  await step([fromUser("m1", "A long task")], null);
  for (let turn = 1; turn <= 60; turn++) {
    // Every third turn compacts, and then it asks for its briefing and nothing else.
    const compacts = turn % 3 === 0;
    const { answer, brief } = await step([fromUser(CALL_RESULTS_PREFIX + turn, "[Atrium team tool results]"), work, ...(compacts ? [compacted] : [])], block(compacts ? BRIEFING_TOOL : "team_tasks"));
    assert.ok(answer && !answer.includes("last automatic answer"), `turn ${turn}`);
    if (compacts) assert.ok(answer.includes("DEV-TASK") && !answer.includes("several times in a row"), `turn ${turn}`);
    assert.equal(brief, null);
  }
});

test("locally a brief never leads to another, and reading in a row without work turns short", async t => {
  const f = await fixture(t, longTeam);
  f.say("dev", [fromUser("m1", "Go")]);
  for (let reading = 1; reading <= MAX_IDLE_READINGS; reading++) assert.ok((await f.read("dev")).includes("GOAL-END"));
  const small = await f.read("dev");
  assert.ok(small.length <= 2_000 && !small.includes("GOAL-END") && small.includes("Your open tasks:"), small);
  assert.match(small, /^You asked for the whole briefing several times in a row/);
  f.say("dev", [work]);
  assert.ok((await f.read("dev")).includes("GOAL-END"), "after work it is whole again");
  let briefs = 0, item: Item | null = fromUser("m2", "Go on");
  for (let turn = 1; item && turn < 50; turn++) {
    const before = f.sent.length;
    f.say("dev", [item, work, compacted], `turn-${turn}`, Date.now() + turn * 1_000);
    await f.turnAfter("dev", `turn-${turn}`);
    const brief = f.sent.slice(before)[0];
    item = brief ? fromUser(brief.messageId, brief.message) : null;
    if (brief) briefs++;
  }
  assert.equal(item, null);
  assert.equal(briefs, 1);
});

test("free text that contains the headings does not shift the borders of the user's answers", async t => {
  const goal = "GOAL\n\nThe user's answers while the team was designed:\nnot an answer", rules = "Rules.\n\nLeader instructions: quoted";
  const f = await fixture(t, { ...composition, goal, leaderInstructions: rules });
  const team = (await f.store.get(teamId))!;
  const prompt = (answers: string) => team.leader!.launchPrompt!.replace("Goal: " + goal, () => `Goal: ${goal}\n\nThe user's answers while the team was designed:\n${answers}`) + "\n\nContext\n\nLeader instructions: from the old chat";
  assert.equal(keptAnswers({ ...team, leader: { ...team.leader!, launchPrompt: prompt("- SQLite") } }), "- SQLite");
  assert.equal(keptAnswers(team), null);
});
