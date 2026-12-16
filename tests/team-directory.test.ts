import assert from "node:assert/strict";
import { test } from "node:test";
import { createReact, findAll, loadClient, plain, typeName } from "./helpers/client-sandbox";
import { createTeamDraft } from "../shared/team/lifecycle";
import { DEFAULT_TEAM_LIMITS, type TeamRecord } from "../shared/team/model";
import * as model from "../shared/team/model";
import * as view from "../shared/team/view";
import * as operations from "../shared/team/operations-rpc";
import * as sidebarLogic from "../client/team/sidebar-logic";
import * as dashboardLogic from "../client/team/dashboard-logic";
import * as projectMapLogic from "../client/team/project-map-logic.ts";
import * as status from "../client/team/status";
import * as form from "../client/team/form";
import * as openBus from "../client/team/open-bus";
import * as autoLogic from "../client/team/auto-team-logic";
import * as directoryLogic from "../client/team/directory-logic";

const directoryView = { current: "list" as "list" | "map" };
const ai = { providerId: "profile", modelId: "model", thinkingOptionId: null, modeId: null };
const now = "2026-12-09T00:00:00.000Z";
function fixture(id: string, projectId: string, status: TeamRecord["status"], hostId = "host"): TeamRecord {
  return { ...createTeamDraft({ id, hostId, projectId, workspaceId: null, createdAt: now,
    composition: { name: id, goal: "Build", plannerAi: ai, leaderAi: ai, leaderInstructions: "", limits: DEFAULT_TEAM_LIMITS, roles: [] } }), status };
}
let motionAllowed = true;
const flush = () => new Promise(resolve => setTimeout(resolve, 0));
function setup(locale?: string, agents: any[] = []) {
  const { react, mount } = createReact();
  let listStatus: "ready" | "loading" | "error" = "ready";
  let stream: "live" | "closed" | "error" = "live";
  let records = [fixture("alpha", "p1", "draft"), fixture("beta", "p2", "active"), fixture("ended", "p2", "closed"), fixture("foreign", "p2", "active", "other")];
  const calls: any[] = [];
  let inspectionRows: any[] = [];
  let workspaceSnapshots: any[] = [];
  let projectSnapshots = [{ id: "p1", displayName: "One", rootPath: "/one" }, { id: "p2", displayName: "Two", rootPath: "/two" }];
  const mod = loadClient<{ Directory(props: unknown): unknown }>("client/team/directory.tsx", ["Directory"], {
    react, modules: {
      "@getpaseo/plugin/client": {
        useTranslation: () => ({ locale, t: (key: string, vars?: Record<string, string>) => vars ? key + ":" + JSON.stringify(vars) : key }),
        // The list view by default here: these tests read the cards. The map view has its own test.
        useSettings: () => ({ status: "ready", values: { view: directoryView.current }, revision: 1, save: async () => true }),
        useAgents: ({ where, groupBy }: any) => agents.filter(where).flatMap(agent => [groupBy(agent)].flat().map(key => ({ key, items: [agent.ref] }))),
        useProjects: ({ groupBy }: any) => projectSnapshots.map(project => ({ key: groupBy(project), items: [{ id: project.id }] })),
        useWorkspaces: ({ where, groupBy }: any) => workspaceSnapshots.filter(where).map(snapshot => ({ key: groupBy(snapshot), items: [snapshot.ref] })),
        useRpc: (contract: { name: string }) => async (input: unknown) => {
          calls.push([contract.name, plain(input)]);
          return contract.name === "team.worktree.inspect" ? { status: "ready", worktrees: inspectionRows } : contract.name === "team.record.delete" ? { status: "deleted" } : { status: "error", code: "invalid-state" };
        },
      },
      "@getpaseo/plugin/client/ui": { Modal: Object.assign("Modal", { Content: "ModalContent" }), ScrollView: "ScrollView", TextInput: "TextInput", Icon: "Icon" },
      "../../shared/team/view": view, "../../shared/team/model": model, "../../shared/team/operations-rpc": operations,
      "./dashboard-logic": dashboardLogic, "./activity-indicator": { LiveDot: "LiveDot", TeamGeneratingIndicator: "TeamGeneratingIndicator", useMotionAllowed: () => motionAllowed },
      "./auto-team-logic": autoLogic, "../subagent-feed": { useExistingSubagents: () => new Map() },
      // The shared hook, read from the same live sessions the list would have read itself.
      "./use-auto-teams": { useAutoTeams: (hostId: string) => {
        const snapshots = agents.filter(agent => agent.hostId === hostId).map(agent => autoLogic.autoAgentSnapshot(agent)).filter(agent => agent !== null);
        return { agents: snapshots, teams: autoLogic.detectAutoTeams(snapshots, new Map(), hostId) };
      } },
      "./form": form, "./directory-logic": directoryLogic, "./sidebar-logic": sidebarLogic, "./status": status, "./open-bus": openBus, "./use-team-records": { useTeamRecords: () => ({ status: listStatus, stream, records, removeRecord: (id: string) => { records = records.filter(team => team.id !== id); }, refresh: async () => {} }) },
      "../theme": { palette: () => ({}), roleColors: () => ["role-color"] },
      "./project-map-logic": projectMapLogic, "./team-map-view": { NodeGraph: "NodeGraph" },
    },
  });
  const screen = mount(mod.Directory, { navigation: { openAgent: (input: unknown) => calls.push(plain(input)) }, host: { id: "host" }, theme: { colors: {} }, params: { projectId: "p2" } });
  const elements = (name: string) => findAll(screen.tree(), el => typeName(el) === name);
  const action = (label: string) => elements("Action").filter(el => el.props.label === label);
  const titles = () => elements("View").filter(el => el.props.testID === "team-directory-row").map(el => findAll(el.props.children, child => typeName(child) === "Text")[0]?.props.children);
  // Secondary actions live in each row's ⋯ menu (standards §3); entries are plain objects.
  const menu = (index = 0) => (elements("ActionMenu")[index]!.props.items as any[]).filter(Boolean);
  const item = (label: string, index = 0) => menu(index).find(entry => entry.label === label)!;
  const search = (value: string) => elements("TextInput")[0]!.props.onChangeText(value);
  return { screen, calls, action, elements, titles, menu, item, search, setInspectionRows: (rows: any[]) => { inspectionRows = rows; }, setRecords: (value: TeamRecord[]) => { records = value; }, setWorkspaces: (value: any[]) => { workspaceSnapshots = value; }, setProjects: (value: typeof projectSnapshots) => { projectSnapshots = value; }, setAvailability: (value: typeof listStatus, live: typeof stream) => { listStatus = value; stream = live; } };
}
test("directory includes every current host project, excludes ended by default, searches project names and supports category filter", () => {
  const h = setup();
  assert.deepEqual(h.titles(), ["alpha", "beta"]);
  h.search("Two");
  assert.deepEqual(h.titles(), ["beta"]);
  h.elements("Pressable").find(el => el.props.accessibilityLabel?.startsWith("directoryEnded ("))!.props.onPress();
  assert.deepEqual(h.titles(), ["ended"]);
});
test("new team starts with selected project and navigation does not launch sessions", () => {
  const h = setup();
  const opened: unknown[] = [];
  const stop = openBus.onOpenTeamScreen(target => opened.push(plain(target)));
  try {
    h.action("newTeam")[0]!.props.onPress();
    assert.equal(h.elements("Pressable").find(el => el.props.accessibilityLabel === "Two")!.props.accessibilityState.checked, true);
    h.action("createTeam")[0]!.props.onPress();
    assert.deepEqual(opened, [{ hostId: "host", projectId: "p2" }]);
    assert.equal(h.calls.length, 0);
  } finally { stop(); }
});
test("ended record deletion requires confirmation with expected revision", async () => {
  const h = setup();
  h.elements("Pressable").find(el => el.props.accessibilityLabel?.startsWith("directoryEnded ("))!.props.onPress();
  assert.equal(h.item("directoryDelete").danger, true);
  h.item("directoryDelete").onPress();
  assert.equal(h.calls.length, 0);
  h.action("directoryDelete").at(-1)!.props.onPress();
  await flush();
  assert.deepEqual(h.calls, [["team.record.delete", { hostId: "host", id: "ended", expectedRevision: 0 }]]);
  assert.deepEqual(h.titles(), []);
});
test("primary and member inspections with colliding IDs do not authorize the wrong cleanup", async () => {
  const h = setup();
  const ended: TeamRecord = {
    ...fixture("ended", "p2", "closed"), workspaceId: "workspace", workspaceOwnership: "dedicated",
    primaryWorktreeCleanup: { workspaceId: "workspace", path: "/primary", branch: "primary", status: "cleaning" },
    worktrees: [{ id: "ended", status: "retained", workspaceId: "member-workspace", path: "/member", branch: "member", baseRef: "main" }],
  };
  h.setRecords([ended]);
  h.setInspectionRows([
    { id: "ended", kind: "member", state: "dirty" },
    { id: "ended", kind: "primary", state: "safe", branch: "primary", path: "/primary" },
  ]);
  h.elements("Pressable").find(el => el.props.accessibilityLabel?.startsWith("directoryEnded ("))!.props.onPress();
  // Nothing about worktrees shows until someone asks for the inspection.
  assert.doesNotMatch(JSON.stringify(h.elements("Note").map(note => note.props.children)), /primary/);
  h.item("directoryInspect").onPress();
  await flush();
  assert.match(JSON.stringify(h.elements("Note").map(note => note.props.children)), /primary.*inspectionUnknown/);
  assert.equal(h.action("directoryClean").length, 1);
  h.action("directoryClean")[0]!.props.onPress();
  assert.equal(h.calls.length, 1);
  h.action("directoryClean").at(-1)!.props.onPress();
  await flush();
  assert.deepEqual(h.calls[1], ["team.worktree.clean", { hostId: "host", id: "ended", expectedRevision: 0, kind: "primary", worktreeId: "ended" }]);
});
test("already absent worktrees allow explicit reconciliation only while the ledger is unfinalized", async () => {
  const h = setup();
  const ended: TeamRecord = {
    ...fixture("ended", "p2", "closed"), workspaceId: "workspace", workspaceOwnership: "dedicated",
    primaryWorktreeCleanup: { workspaceId: "workspace", path: "/primary", branch: "primary", status: "cleaning" },
    worktrees: [{ id: "ended", status: "retained", workspaceId: "member-workspace", path: "/member", branch: "member", baseRef: "main" }],
  };
  h.setRecords([ended]);
  h.setInspectionRows([
    { id: "ended", kind: "primary", state: "deleted", branch: "primary", path: "/primary" },
    { id: "ended", kind: "member", state: "deleted", branch: "member", path: "/member" },
  ]);
  h.elements("Pressable").find(el => el.props.accessibilityLabel?.startsWith("directoryEnded ("))!.props.onPress();
  h.item("directoryInspect").onPress();
  await flush();
  assert.equal(h.action("directoryReconcile").length, 2);
  h.action("directoryReconcile")[0]!.props.onPress();
  assert.equal(h.calls.length, 1);
  h.action("directoryReconcile").at(-1)!.props.onPress();
  await flush();
  assert.deepEqual(h.calls[1], ["team.worktree.clean", { hostId: "host", id: "ended", expectedRevision: 0, kind: "primary", worktreeId: "ended" }]);
});

test("directory rows show the live running count and never foreign branches or raw project IDs", () => {
  const h = setup();
  const session = (id: string, status: "running" | "creation-failed" | "missing") =>
    ({ id, status, ai, agentId: "agent-" + id, workspaceId: "workspace", createdAt: now });
  const team: TeamRecord = {
    ...fixture("alpha", "p1", "active"), workspaceId: "workspace", workspaceOwnership: "dedicated", leader: session("leader", "running"),
    members: ["running", "creation-failed", "missing"].map((status, i) => ({
      ...session("member" + i, status as ReturnType<typeof session>["status"]), roleId: "role", task: "Task", parentMemberId: null,
    })),
  };
  h.setRecords([team, fixture("orphan", "raw-project-id", "active")]);
  h.setWorkspaces([
    { ref: { id: "workspace", hostId: "other" }, branch: "foreign-branch", directory: "/foreign", projectKind: "git", projectId: "p1" },
    { ref: { id: "workspace", hostId: "host" }, branch: "team-branch", directory: "/team-worktree", projectKind: "git", projectId: "p1" },
  ]);
  h.search(" ");
  const texts = h.elements("Text").map(el => JSON.stringify(el.props.children)).join("\n");
  // One meta line: project · time · running (leader + live member); no member totals.
  assert.match(texts, /runningCount:\{\\"n\\":2\}/);
  assert.ok(h.elements("Text").some(el => String(el.props.children).includes("directoryProjectUnavailable")));
  assert.doesNotMatch(texts, /foreign-branch|raw-project-id|directoryCounts/);
});


test("goals stay out of the list; clone lives in the row menu", () => {
  const h = setup();
  const team = fixture("long-team", "p1", "active");
  const goal = "# Long team\n\n## 1. Background\n" + "Useful purpose and context. ".repeat(100) + "NEVER IN PREVIEW";
  h.setRecords([{ ...team, composition: { ...team.composition, name: "Long team", goal } }, fixture("second", "p2", "active")]);
  h.search(" ");
  assert.ok(!h.elements("Text").some(el => String(el.props.children).includes("Useful purpose")));
  assert.ok(!h.elements("Note").some(el => String(el.props.children).includes("directoryCreated")));
  assert.equal(h.action("cloneTeam").length, 0);
  assert.equal(h.menu().map(entry => entry.label).join(","), "cloneTeam");
});

test("team title opens management and disclosure does not navigate", () => {
  const h = setup();
  const opened: any[] = [];
  const stop = openBus.onOpenTeamScreen(target => opened.push(plain(target)));
  try {
    assert.equal(h.elements("ActionMenu").length, 2);
    assert.equal(opened.length, 0);
    h.elements("Pressable").find(el => el.props.accessibilityLabel?.startsWith("beta · "))!.props.onPress();
    assert.equal(opened.length, 1);
    assert.equal(opened[0].teamId, "beta");
    assert.equal(h.calls.length, 0);
  } finally { stop(); }
});

test("the directory keeps two scopes and no competing refresh or manage action in a healthy state", () => {
  const h = setup();
  assert.equal(h.elements("Pressable").filter(el => el.props.accessibilityRole === "tab").length, 2);
  assert.equal(h.action("newTeam").length, 1);
  assert.equal(h.action("refreshTeams").length, 0);
  assert.equal(h.action("manageTeam").length, 0);
  assert.ok(h.menu().some(entry => entry.label === "cloneTeam"));
  assert.ok(!h.menu().some(entry => entry.label === "manageTeam"));
});

test("a lost stream retains last known teams and reveals a refresh action", () => {
  const h = setup();
  h.setAvailability("ready", "closed");
  h.search(" ");
  assert.deepEqual(h.titles(), ["alpha", "beta"]);
  assert.equal(h.action("refreshTeams").length, 1);
  assert.ok(h.elements("Note").some(el => el.props.children === "updatesUnavailable"));
});

test("planning drafts distinguish running, blocked and ready proposals", () => {
  const h = setup();
  const draft = fixture("planning", "p1", "draft");
  const planner = { id: "planner", ai, agentId: "planner-agent", workspaceId: "workspace", createdAt: now, status: "running" as const };
  h.setRecords([{ ...draft, planner }]);
  h.search(" ");
  assert.ok(h.elements("Pressable").some(el => el.props.accessibilityLabel?.includes("statusGenerating")));
  assert.equal(h.elements("TeamGeneratingIndicator").length, 1);
  h.setRecords([{ ...draft, planner: { ...planner, status: "blocked" } }]);
  h.search("");
  assert.ok(h.elements("Pressable").some(el => el.props.accessibilityLabel?.includes("proposalBlocked")));
  // The row shows the short words; the planner sentence is read out (QA-2-04).
  // A waiting team says so in its "N waiting" badge, not again in words on the right.
  assert.ok(h.elements("CountPill").some(el => String(el.props.label).startsWith("waitingCount")));
  assert.ok(!h.elements("Text").some(el => el.props.children === "statusAwaitingReply"));
  assert.ok(!h.elements("Text").some(el => el.props.children === "proposalBlocked"));
  assert.equal(h.elements("TeamGeneratingIndicator").length, 0);
  h.setRecords([{ ...draft, planner: { ...planner, status: "idle" }, composition: { ...draft.composition, leaderInstructions: "Lead" } }]);
  h.search(" ");
  assert.ok(h.elements("Pressable").some(el => el.props.accessibilityLabel?.includes("proposalReady")));
});

test("duplicate projects are distinguishable and a filtered-away project cannot be submitted", () => {
  const h = setup();
  h.setProjects(Array.from({ length: 7 }, (_, i) => ({ id: "p" + i, displayName: i < 3 ? "Same" : "Project " + i, rootPath: "/repo/" + i })));
  h.search(" ");
  h.action("newTeam")[0]!.props.onPress();
  assert.ok(h.elements("Pressable").some(el => el.props.accessibilityLabel === "Same · /repo/2" && el.props.accessibilityState.checked));
  h.elements("Field").find(el => el.props.label === "directoryProjectSearch")!.props.onChange("Project 5");
  assert.equal(h.action("createTeam")[0]!.props.disabled, true);
  h.elements("Pressable").find(el => el.props.accessibilityLabel === "Project 5")!.props.onPress();
  assert.equal(h.action("createTeam")[0]!.props.disabled, false);
});

test("a draft whose planner is still starting or designing shows as generating", () => {
  const draft = fixture("gen", "p1", "draft");
  const planner = (plannerStatus: string, extra = {}) => ({ ...draft, planner: { id: "planner-1", agentId: "agent-1", workspaceId: null, ai, status: plannerStatus, createdAt: now, ...extra } }) as TeamRecord;
  assert.equal(status.teamStatusLabel(draft), "statusDraft");
  assert.equal(status.teamStatusLabel(planner("creating")), "statusGenerating");
  assert.equal(status.teamStatusLabel(planner("running")), "statusGenerating");
  assert.equal(status.teamStatusLabel(planner("idle", { pendingMessage: { id: "m", message: "x", createdAt: now } })), "statusGenerating");
  assert.equal(status.teamStatusLabel(planner("idle")), "statusDraft");
  assert.equal(status.teamStatusLabel(planner("blocked")), "statusDraft");
  assert.equal(status.teamStatusLabel(fixture("act", "p1", "active")), "statusActive");
});


test("map cards and list distinguish planner progress, approval, launch, failure and a created team", () => {
  const h = setup();
  const team = fixture("setup", "p1", "draft");
  const session = { id: "session", ai, agentId: "agent", workspaceId: null, createdAt: now };
  const cases: [TeamRecord, string, boolean][] = [
    [{ ...team, planner: { ...session, status: "running" } }, "statusGenerating", true],
    [{ ...team, planner: { ...session, status: "idle" }, composition: { ...team.composition, leaderInstructions: "Lead" } }, "statusAwaitingApproval", false],
    [{ ...team, status: "starting", leader: { ...session, status: "creating" } }, "statusStarting", true],
    [{ ...team, status: "starting", leader: { ...session, status: "creation-failed" } }, "sessionCreationFailed", false],
    [{ ...team, status: "active", leader: { ...session, status: "running" } }, "statusCreated", false],
  ];
  for (const [record, label, generating] of cases) {
    h.setRecords([record]);
    h.elements("DirectoryViewToggle")[0]!.props.onChange("map");
    const card = h.elements("TeamDirectoryCard")[0]!;
    assert.equal(card.props.statusLabel, label);
    assert.equal(card.props.generating, generating);
    if (record.status === "active") assert.equal(card.props.activityLabel, "statusWorking");
    h.elements("DirectoryViewToggle")[0]!.props.onChange("list");
    assert.ok(record.status === "active"
      ? h.elements("CountPill").some(el => el.props.label === label)
      : h.elements("Text").some(el => el.props.children === label));
    assert.equal(h.elements("TeamGeneratingIndicator").length, generating ? 1 : 0);
  }
});

test("working team rows reuse the chat session running ring and waiting rows do not animate", () => {
  const h = setup();
  const team = fixture("working", "p1", "active");
  const leader = { id: "leader", ai, agentId: "leader-agent", workspaceId: "workspace", createdAt: now, status: "running" as const };
  h.setRecords([{ ...team, leader }]);
  h.search(" ");
  // Plain working is the ring alone; the words stay in the row's accessibility label.
  assert.ok(!h.elements("Text").some(el => el.props.children === "statusWorking"));
  assert.ok(h.elements("Pressable").some(el => el.props.accessibilityLabel?.includes("statusWorking")));
  assert.equal(h.elements("LiveDot").length, 1);
  assert.equal(h.elements("TeamGeneratingIndicator").length, 0);
  h.setRecords([{ ...team, leader: { ...leader, status: "blocked" } }]);
  h.search("");
  // A waiting team says so in its "N waiting" badge, not again in words on the right.
  assert.ok(h.elements("CountPill").some(el => String(el.props.label).startsWith("waitingCount")));
  assert.ok(!h.elements("Text").some(el => el.props.children === "statusAwaitingReply"));
  assert.equal(h.elements("LiveDot").length, 0);
});


test("a partial warning keeps the running ring and names the failed member count", () => {
  const h = setup();
  const leader = { id: "lead", ai, agentId: "lead", workspaceId: "workspace", createdAt: now, status: "running" as const };
  h.setRecords([{ ...fixture("working", "p1", "active"), leader, members: [
    { ...leader, id: "bad", agentId: "bad", roleId: "review", status: "failed", parentMemberId: null, task: "review" },
  ] }]);
  h.search(" ");
  assert.equal(h.elements("LiveDot").length, 1);
  // A current team shows the warning on its own card line, not inside the meta line.
  assert.equal(h.elements("View").filter(el => el.props.testID === "team-card-warning").length, 1);
  assert.ok(h.elements("Text").some(el => el.props.children === 'memberFailures:{"n":1}'));
  assert.ok(h.elements("Pressable").some(el => el.props.accessibilityLabel?.includes('statusWorking · memberFailures:{"n":1}')));
});

test("only the directory's motion budget of running rings turns; the other running teams stand still", () => {
  const h = setup();
  const leader = { id: "leader", ai, agentId: "leader-agent", workspaceId: "workspace", createdAt: now, status: "running" as const };
  h.setRecords(Array.from({ length: 8 }, (_, index) => ({ ...fixture("t" + index, "p1", "active"), leader })));
  h.search(" ");
  const dots = h.elements("LiveDot");
  assert.equal(dots.length, 8);
  assert.equal(dots.filter(el => el.props.animate).length, 6);
});

test("nothing turns while motion is not allowed (reduce motion or a hidden screen)", () => {
  motionAllowed = false;
  try {
    const h = setup();
    const leader = { id: "leader", ai, agentId: "leader-agent", workspaceId: "workspace", createdAt: now, status: "running" as const };
    h.setRecords([{ ...fixture("t0", "p1", "active"), leader }]);
    h.search(" ");
    const dots = h.elements("LiveDot");
    assert.equal(dots.length, 1);
    assert.equal(dots.filter(el => el.props.animate).length, 0);
  } finally { motionAllowed = true; }
});

test("submitted reports do not display approval while the leader is still running", () => {
  const h = setup();
  const record = { ...fixture("reported", "p1", "completion-pending"), completionReport: "Report",
    leader: { id: "leader", ai, agentId: "agent", workspaceId: "workspace", createdAt: now, status: "running" as const } };
  h.setRecords([record]);
  h.search(" ");
  assert.equal(h.elements("LiveDot").length, 1);
  assert.ok(h.elements("Pressable").some(el => el.props.accessibilityLabel?.includes("statusWorking")));
  assert.ok(h.elements("Text").some(el => String(el.props.children).includes('runningCount:{"n":1}')));
  h.setRecords([{ ...record, leader: { ...record.leader, status: "idle" } }]);
  h.search("");
  assert.equal(h.elements("LiveDot").length, 0);
  assert.ok(h.elements("Text").some(el => el.props.children === "statusCompletionPending"));
});

test("the list renders on a runtime without Intl.RelativeTimeFormat (React Native Hermes)", () => {
  const original = Intl.RelativeTimeFormat;
  delete (Intl as { RelativeTimeFormat?: unknown }).RelativeTimeFormat;
  try {
    const h = setup();
    assert.equal(h.titles().join(","), "alpha,beta");
    // The meta line still has a time: the short date. (A current card leaves out its project, which
    // heads its group, so the line is the time alone.)
    assert.ok(h.elements("Text").some(el => Array.isArray(el.props.children) && /Dec \d+/.test(String(el.props.children.at(-1)))));
  } finally {
    (Intl as { RelativeTimeFormat?: unknown }).RelativeTimeFormat = original;
  }
});

test("relative time follows the app's language, not the system's (QA-2-03)", () => {
  const updatedAt = new Date(Date.now() - 5 * 60_000).toISOString();
  const meta = (locale: string) => {
    const h = setup(locale);
    h.setRecords([{ ...fixture("alpha", "p1", "draft"), updatedAt }]);
    h.search(" ");
    return h.elements("Text").map(el => JSON.stringify(el.props.children)).join(" ");
  };
  assert.match(meta("ko"), /전/);
  assert.match(meta("en"), /ago/);
});

test("auto cards share search, current count and dots, with no team controls, history or internal ids", () => {
  const root = { id: "internal-agent", hostId: "host", workspaceId: "internal-workspace", title: "Design system", labels: {}, metadata: {},
    parentAgent: null, updatedAt: now, status: "idle", backgroundWork: { count: 0 } };
  const child = { ...root, id: "private-child", parentAgent: root, status: "running", updatedAt: "2026-12-14T00:00:00Z" };
  const h = setup("en", [root, child, { ...root, hostId: "other", backgroundWork: { count: 1 } }]);
  assert.deepEqual(h.titles(), ["alpha", "beta", "Design system"]);
  assert.ok(h.elements("Pressable").some(el => el.props.accessibilityLabel === "directoryCurrent (3)"));
  h.setWorkspaces([{ ref: { hostId: "host", id: root.workspaceId }, projectId: "p1" }]);
  h.search("One");
  assert.deepEqual(h.titles(), ["alpha", "Design system"]);
  h.search("design");
  assert.deepEqual(h.titles(), ["Design system"]);
  assert.equal(h.elements("ActionMenu").length, 0);
  assert.equal(h.elements("LiveDot").length, 1);
  assert.ok(h.elements("Text").some(el => el.props.children === "directoryAuto"));
  assert.ok(h.elements("Text").some(el => String(el.props.children).includes('directoryMembers:{"n":2}')));
  const open = h.elements("Pressable").find(el => el.props.accessibilityLabel?.startsWith("Design system"))!;
  assert.ok(open.props.accessibilityLabel.includes("autoLeaderUpdated:" + JSON.stringify({ time: new Date(root.updatedAt).toLocaleString("en") })));
  assert.doesNotMatch(JSON.stringify(open.props), /internal-|private-child|directoryTasksProgress/);
  open.props.onPress();
  assert.equal(h.calls.length, 0);
  const auto = h.elements("AutoTeamView")[0]!;
  assert.equal(auto.props.team.id, 'auto:["host","internal-agent"]');
  assert.equal(auto.props.team.members[0].id, child.id);
  auto.props.onBack();
  assert.deepEqual(h.titles(), ["Design system"]);
  h.elements("Pressable").find(el => el.props.accessibilityLabel?.startsWith("directoryEnded ("))!.props.onPress();
  assert.deepEqual(h.titles(), []);
});

test("map view groups cards by project and filters the cards and map by waiting status", () => {
  directoryView.current = "map";
  try {
    const h = setup();
    const lead = { id: "lead", workspaceId: null, agentId: "agent-lead", status: "blocked" as const, ai, createdAt: now };
    h.setRecords([fixture("alpha", "p1", "active"), { ...fixture("beta", "p2", "active"), leader: lead }]);
    h.search(" "); // a blank search changes state, so the screen reads the new records
    // Map cards are grouped by project instead of using the list rows.
    assert.deepEqual(h.titles(), []);
    const panels = h.elements("ProjectPanel");
    assert.deepEqual(panels.map(panel => panel.props.name), ["One", "Two"]);
    const cards = h.elements("TeamDirectoryCard");
    assert.deepEqual(cards.map(card => [card.props.name, card.props.waiting]), [["alpha", 0], ["beta", 1]]);
    // The summary counts the waiting session; its chip keeps only the teams that wait.
    const summary = h.elements("DirectorySummary")[0]!;
    assert.equal(summary.props.totals.waiting, 1);
    summary.props.onWaitingOnly(true);
    assert.deepEqual(h.elements("TeamDirectoryCard").map(card => card.props.name), ["beta"]);
    // A card opens its team.
    const opened: unknown[] = [];
    const stop = openBus.onOpenTeamScreen(target => opened.push(plain(target)));
    h.elements("TeamDirectoryCard")[0]!.props.onPress();
    stop();
    assert.equal((opened[0] as { teamId: string }).teamId, "beta");
    // The switch returns to the list rows.
    h.elements("DirectoryViewToggle")[0]!.props.onChange("list");
    assert.deepEqual(h.titles(), ["beta"]);
  } finally {
    directoryView.current = "list";
  }
});
