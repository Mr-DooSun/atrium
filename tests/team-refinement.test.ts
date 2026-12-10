import assert from "node:assert/strict";
import { test } from "node:test";
import { createTeamDraft } from "../shared/team/lifecycle.ts";
import { DEFAULT_TEAM_LIMITS, type TeamRecord } from "../shared/team/model.ts";
import { createReact, findAll, loadClient, typeName } from "./helpers/client-sandbox.ts";
import type { Palette } from "../client/theme.ts";

const ai = { providerId: "profile", modelId: "model", thinkingOptionId: null, modeId: null };
const createdAt = "2026-12-10T00:00:00.000Z";
const draft = createTeamDraft({
  hostId: "host", projectId: "project", id: "team", workspaceId: "workspace", createdAt,
  composition: { name: "Team", goal: "Build and review", plannerAi: ai, leaderAi: ai,
    leaderInstructions: "Coordinate", roles: [], limits: { ...DEFAULT_TEAM_LIMITS } },
});
const planner: NonNullable<TeamRecord["planner"]> = {
  id: "planner", agentId: "agent", workspaceId: "workspace", ai, createdAt, status: "idle",
};
const ready = { ...draft, planner };
const p = {
  background: "#111", hover: "#222", guide: "#333", foreground: "#fff", muted: "#aaa", running: "#0af",
} as Palette;
function module() {
  const { react, mount } = createReact();
  const mod = loadClient<typeof import("../client/team/refinement.tsx")>("client/team/refinement.tsx", [], {
    react, modules: { "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) } },
  });
  return { ...mod, mount };
}

test("refinement prompt reads the authoritative proposal, preserves untouched settings and saves edits", () => {
  const { buildRefinementPrompt, buildProposalRetryPrompt } = module();
  const prompt = buildRefinementPrompt("  Add a separate Claude reviewer.  ");
  assert.match(prompt, /team_roster/);
  assert.match(prompt, /team_propose/);
  assert.match(prompt, /providerCatalog/);
  assert.match(prompt, /Do not copy the planner or leader AI automatically/);
  assert.match(buildProposalRetryPrompt(), /both Claude and GPT\/Codex/);
  assert.match(prompt, /preserving other role IDs/);
  assert.match(prompt, /Do not start agents/);
  assert.ok(prompt.endsWith("User request:\n\nAdd a separate Claude reviewer."));
});

test("draft refinement is available only to a settled, clean draft", () => {
  const { canRequestRefinement } = module();
  const props = { record: ready, disabled: false, dirty: false, revising: false, message: "Add a reviewer" };
  assert.equal(canRequestRefinement(props), true);
  for (const status of ["running", "blocked", "creating", "missing", "archived", "creation-failed"] as const) {
    assert.equal(canRequestRefinement({ ...props, record: { ...ready, planner: { ...planner, status } } }), false, status);
  }
  assert.equal(canRequestRefinement({ ...props, record: { ...ready, planner: { ...planner, pendingMessage: { id: "pending", digest: "a".repeat(64), acknowledged: true } } } }), false);
  assert.equal(canRequestRefinement({ ...props, record: { ...ready, status: "active" } }), false);
  assert.equal(canRequestRefinement({ ...props, disabled: true }), false);
  assert.equal(canRequestRefinement({ ...props, dirty: true }), false);
  assert.equal(canRequestRefinement({ ...props, revising: true }), false);
  assert.equal(canRequestRefinement({ ...props, message: "   " }), false);
});

test("the review composer keeps the planner chat accessible while revisions and local edits lock sending", () => {
  const { mount, TeamRefinement } = module();
  let sends = 0, opens = 0;
  const props = { p, message: "Use Claude", onMessageChange() {}, onSend() { sends++; },
    onOpenConversation() { opens++; }, disabled: false, revising: false, unsaved: false };
  const component = mount(TeamRefinement, props);
  const action = (label: string) => findAll(component.tree(), el => typeName(el) === "Action" && el.props.label === label)[0]!.props;
  assert.equal(action("refinementSend").disabled, false);
  action("refinementSend").onPress();
  assert.equal(sends, 1);
  component.update({ ...props, revising: true });
  assert.equal(action("refinementSend").disabled, true);
  action("refinementSend").onPress();
  action("refinementConversation").onPress();
  assert.equal(sends, 1);
  assert.equal(opens, 1);
  assert.ok(findAll(component.tree(), el => typeName(el) === "Note" && el.props.children === "refinementProgress").length);
  component.update({ ...props, unsaved: true });
  assert.equal(action("refinementSend").disabled, true);
  assert.ok(findAll(component.tree(), el => typeName(el) === "Note" && el.props.children === "refinementUnsaved").length);
  component.update({ ...props, message: "   " });
  assert.equal(action("refinementSend").disabled, true);
});
