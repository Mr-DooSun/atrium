// The team map and the session details name the AI a session actually runs on when the user has
// switched its account or model, next to the approved AI. Read from the live agent snapshot only.
import assert from "node:assert/strict";
import test from "node:test";
import { createTeamDraft } from "../shared/team/lifecycle.ts";
import { DEFAULT_TEAM_LIMITS, type TeamRecord } from "../shared/team/model.ts";
import * as actualAi from "../client/team/actual-ai.ts";
import * as graphLogic from "../client/team/dashboard-logic.ts";
import * as status from "../client/team/status.ts";
import * as proposalLogic from "../client/team/proposal-logic.ts";
import * as aiSelection from "../client/team/ai-selection.ts";
import { createReact, findAll, loadClient, textOf } from "./helpers/client-sandbox.ts";

const { actualAiDiffers, actualAiGroupKey, parseActualAiGroupKey, switchedAiShort } = actualAi;
const approved = { providerId: "claude-pb11", modelId: "claude-opus-5-5", thinkingOptionId: "high", modeId: "bypassPermissions" };
const time = "2026-12-12T00:00:00.000Z";
const p = { foreground: "#fff", background: "#111", muted: "#888", idle: "#777", guide: "#555", hover: "#222", pressed: "#333", selected: "#444", running: "#0af", warning: "#fa0", danger: "#f00", success: "#0f0", worktrees: [], projects: [] };

function team(): TeamRecord {
  return {
    ...createTeamDraft({
      id: "team-1", hostId: "host", projectId: "project", workspaceId: "workspace", createdAt: time,
      composition: { name: "Team", goal: "Ship it", plannerAi: approved, leaderAi: approved, leaderInstructions: "", limits: { ...DEFAULT_TEAM_LIMITS },
        roles: [{ id: "dev", name: "Developer", instructions: "", ai: approved, permissions: { canDelegate: false, canCreateWorktree: false } }] },
    }),
    status: "active",
    leader: { id: "leader", agentId: "agent-leader", workspaceId: "workspace", ai: approved, status: "idle", createdAt: time },
    members: [{ id: "m1", agentId: "agent-m1", workspaceId: "workspace", ai: approved, status: "running", createdAt: time, roleId: "dev", parentMemberId: null, task: "Build" }],
  };
}

test("only a different account, or a different explicitly approved model, counts as a switch", () => {
  assert.equal(actualAiDiffers(approved, null), false);
  assert.equal(actualAiDiffers(approved, { providerId: "claude-pb11", modelId: "claude-opus-5-5" }), false);
  assert.equal(actualAiDiffers(approved, { providerId: "claude-pb10", modelId: "claude-opus-5-5" }), true);
  assert.equal(actualAiDiffers(approved, { providerId: "claude-pb11", modelId: "claude-sonnet-5-5" }), true);
  // A profile default resolves to a concrete model; that is not a switch.
  assert.equal(actualAiDiffers({ ...approved, modelId: null }, { providerId: "claude-pb11", modelId: "claude-opus-5-5" }), false);
  assert.equal(actualAiDiffers(approved, { providerId: "claude-pb11", modelId: null }), false);
  assert.deepEqual(parseActualAiGroupKey(actualAiGroupKey({ provider: "claude-pb10", model: null })), { providerId: "claude-pb10", modelId: null });
  assert.equal(parseActualAiGroupKey("not json"), null);
  assert.equal(parseActualAiGroupKey(JSON.stringify([1, 2])), null);
});

/** Live agent snapshots as the client state would hold them. */
function liveAgents(snapshots: { id: string; provider: string; model: string | null; workspaceId?: string; hostId?: string }[]) {
  return {
    useTranslation: () => ({ t: (key: string, values?: { ai?: string }) => values?.ai !== undefined ? `${key}<${values.ai}>` : key }),
    useAgents: ({ where, groupBy }: { where(a: unknown): boolean; groupBy(a: unknown): string }) => {
      const matching = snapshots.map(s => ({ id: s.id, workspaceId: s.workspaceId ?? "workspace", provider: s.provider, model: s.model, ref: { hostId: s.hostId ?? "host", id: s.id } }))
        .filter(snapshot => where(snapshot));
      return [...new Set(matching.map(groupBy))].map(key => ({ key, items: [] }));
    },
  };
}

function nodeCard(client: ReturnType<typeof liveAgents>, compact = false) {
  const { react, mount } = createReact();
  const { NodeCard } = loadClient<any>("client/team/dashboard.tsx", ["NodeCard"], {
    react,
    modules: {
      "@getpaseo/plugin/client": client, "@getpaseo/plugin/client/ui": { Icon: "Icon", ScrollView: "ScrollView" },
      "./dashboard-logic": graphLogic, "./status": status, "./actual-ai": actualAi,
      "../provider-icons": { providerMark: (id: string) => ({ svg: "<svg id=\"" + id + "\"/>", color: null }) }, "./strings": {},
    },
  });
  const record = team();
  const entry = { kind: "member" as const, session: record.members[0] };
  return mount(NodeCard, { team: record, entry, p, compact, onPress() {} });
}
const cardLabel = (card: { tree(): unknown }) => findAll(card.tree(), el => el.props.accessibilityRole === "button")[0]!.props.accessibilityLabel as string;
const logo = (card: { tree(): unknown }) => findAll(card.tree(), el => !!el.props.icon)[0]?.props.icon.svg as string;

test("a switched session's map card shows and announces the actual AI next to the approved one", () => {
  const card = nodeCard(liveAgents([{ id: "agent-m1", provider: "claude-pb10", model: "claude-opus-5-5" }]));
  // The accessibility label keeps the full values.
  assert.match(cardLabel(card), /actualAi<claude-pb10 · claude-opus-5-5> \(approvedAi<claude-pb11 · claude-opus-5-5>\)/);
  assert.doesNotMatch(cardLabel(card), /· claude-pb11 · claude-opus-5-5 ·/);
  assert.match(logo(card), /claude-pb10/);
});

test("the card line names accounts only, adds models only when they differ, and never cuts the approved part", () => {
  assert.deepEqual(switchedAiShort(approved, { providerId: "claude-pb10", modelId: "claude-opus-5-5" }), { actual: "claude-pb10", approved: "claude-pb11" });
  assert.deepEqual(switchedAiShort(approved, { providerId: "claude-pb11", modelId: "claude-sonnet-5-5" }),
    { actual: "claude-pb11 · claude-sonnet-5-5", approved: "claude-pb11 · claude-opus-5-5" });
  assert.deepEqual(switchedAiShort({ ...approved, modelId: null }, { providerId: "claude-pb10", modelId: "claude-opus-5-5" }), { actual: "claude-pb10", approved: "claude-pb11" });
  const card = nodeCard(liveAgents([{ id: "agent-m1", provider: "claude-pb10", model: "claude-opus-5-5" }]));
  const line = findAll(card.tree(), el => el.props.testID === "team-map-switched-ai")[0]!;
  const [actualText, approvedText] = findAll(line, el => el.props.numberOfLines === 1);
  assert.equal(textOf(actualText), "actualAiShort<claude-pb10>");
  assert.equal(textOf(approvedText), " · approvedAiShort<claude-pb11>");
  // Same models: the line is about as long as two account IDs, not two full selections.
  assert.ok(textOf(line).length <= "actualAiShort<claude-pb10> · approvedAiShort<claude-pb11>".length);
  // Only the actual part may shrink; the approved part keeps its full width.
  assert.equal(actualText.props.style.flexShrink, 1);
  assert.equal(approvedText.props.style.flexShrink, 0);
  assert.doesNotMatch(textOf(card.tree()), /claude-opus-5-5/);
});

test("a compact map card marks a switched session with a labelled icon", () => {
  const compact = nodeCard(liveAgents([{ id: "agent-m1", provider: "claude-pb10", model: "claude-opus-5-5" }]), true);
  const badge = findAll(compact.tree(), el => el.props.testID === "team-map-switched-badge")[0]!;
  assert.match(badge.props.accessibilityLabel, /actualAi<claude-pb10 · claude-opus-5-5> \(approvedAi<claude-pb11 · claude-opus-5-5>\)/);
  assert.equal(findAll(compact.tree(), el => el.props.testID === "team-map-switched-ai").length, 0);
  const same = nodeCard(liveAgents([{ id: "agent-m1", provider: "claude-pb11", model: "claude-opus-5-5" }]), true);
  assert.equal(findAll(same.tree(), el => el.props.testID === "team-map-switched-badge").length, 0);
});

test("a session on its approved AI, or with no readable snapshot, keeps today's card", () => {
  for (const agents of [[{ id: "agent-m1", provider: "claude-pb11", model: "claude-opus-5-5" }], [],
    // Another host's or another workspace's agent with the same ID is not this session.
    [{ id: "agent-m1", provider: "claude-pb10", model: "x", hostId: "other" }], [{ id: "agent-m1", provider: "claude-pb10", model: "x", workspaceId: "elsewhere" }]]) {
    const card = nodeCard(liveAgents(agents));
    assert.equal(cardLabel(card), "Developer · sessionRunning · claude-pb11 · claude-opus-5-5 · Build");
    assert.match(logo(card), /claude-pb11/);
    assert.doesNotMatch(textOf(card.tree()), /actualAi/);
  }
});

function sessionAi(client: ReturnType<typeof liveAgents>) {
  const { react, mount } = createReact();
  const { SessionAi } = loadClient<any>("client/team/dashboard.tsx", [], {
    react,
    modules: {
      "@getpaseo/plugin/client": client, "@getpaseo/plugin/client/ui": { Icon: "Icon", ScrollView: "ScrollView" },
      "./dashboard-logic": graphLogic, "./status": status, "./actual-ai": actualAi, "./proposal-logic": proposalLogic,
      "../provider-icons": { providerMark: () => null }, "./strings": {},
    },
  });
  const providers = aiSelection.teamProviders([
    { provider: "claude-pb10", label: "Claude 10", enabled: true, status: "ready", models: [{ provider: "claude-pb10", id: "claude-opus-5-5", label: "Opus 5.5", isDefault: true }] },
    { provider: "claude-pb11", label: "Claude 11", enabled: true, status: "ready", models: [{ provider: "claude-pb11", id: "claude-opus-5-5", label: "Opus 5.5", isDefault: true, thinkingOptions: [{ id: "high", label: "High" }] }], modes: [{ id: "bypassPermissions", label: "Bypass" }] },
  ]);
  const record = team();
  return mount(SessionAi, { team: record, session: record.members[0], providers, p });
}

test("session details put the actual AI first and keep the approved AI beside it", () => {
  const switched = textOf(sessionAi(liveAgents([{ id: "agent-m1", provider: "claude-pb10", model: "claude-opus-5-5" }])).tree());
  assert.match(switched, /actualAi<Claude 10 \(claude-pb10\) · Opus 5\.5>/);
  assert.match(switched, /approvedAi<Claude 11 \(claude-pb11\) · Opus 5\.5 · High · Bypass>/);
  const same = textOf(sessionAi(liveAgents([{ id: "agent-m1", provider: "claude-pb11", model: "claude-opus-5-5" }])).tree());
  assert.equal(same, "Claude 11 (claude-pb11) · Opus 5.5 · High · Bypass");
});
