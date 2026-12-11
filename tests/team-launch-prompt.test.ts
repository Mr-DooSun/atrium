import assert from "node:assert/strict";
import { test } from "node:test";
import { composition, gpt, pb1, plannerFixture, role, saved } from "./helpers/team-planner.ts";
import * as launchPrompt from "../shared/team/launch-prompt.ts";
import { createReact, findAll, loadClient, textOf, typeName } from "./helpers/client-sandbox.ts";
import * as timeline from "../client/panes/timeline.ts";

const OPEN = "[atrium:team-operations:v1]\n";
const CLOSE = "\n[/atrium:team-operations:v1]\n\n";

test("leader and member launch prompts delimit common operations separately from the authorized assignment", async t => {
  const goal = "공통 목표 · هدف الفريق";
  const leaderInstructions = "Keep the user's full instructions.\n\nDo the work.";
  const roleInstructions = "사용자 역할 지시\n\nKeep every paragraph.";
  const memberRole = { ...role("review", pb1), name: "검토", instructions: roleInstructions,
    permissions: { canDelegate: true, canCreateWorktree: false } };
  const f = await plannerFixture(t, composition({ goal }));
  const proposed = saved(await f.operations.propose(f.actor, { leaderAi: gpt, leaderInstructions, roles: [memberRole] }));
  const started = saved(await f.operations.approve("team", proposed.revision));
  const lead = f.launched.find(request => request.kind === "leader")!.prompt!;
  assert.ok(lead.startsWith(OPEN));
  assert.match(lead.slice(0, lead.indexOf(CLOSE)), /Delegate in proportion to the work/);
  assert.match(lead.slice(0, lead.indexOf(CLOSE)), /Never terminate unrelated or user-managed services/);
  assert.equal(lead.slice(lead.indexOf(CLOSE) + CLOSE.length), `Goal: ${goal}\n\nLeader instructions: ${leaderInstructions}`);
  const task = "Rechercher le problème · 問題の調査";
  saved(await f.operations.requestMember({ teamId: "team", sessionId: started.leader!.id, agentId: started.leader!.agentId!, kind: "leader" }, {
    requestId: "qa-1-05", roleId: memberRole.id, task, placement: { kind: "team" },
  }));
  const member = f.launched.find(request => request.kind === "member")!.prompt!;
  assert.ok(member.startsWith(OPEN));
  assert.match(member.slice(0, member.indexOf(CLOSE)), /keep user-approved services running/);
  assert.match(member.slice(0, member.indexOf(CLOSE)), /Do so only when the task is large enough/);
  assert.equal(member.slice(member.indexOf(CLOSE) + CLOSE.length), `Role: ${memberRole.name}\n\nRole instructions: ${roleInstructions}\n\nTask: ${task}`);
});

test("versioned delimiters preserve arbitrary language and all assignment text; legacy and malformed records are not folded", () => {
  const examples = ["English goal", "한국어 지시", "日本語の課題", "简体中文目标", "中文任務", "Objetivo português", "Tarefa brasileira", "Meta española", "Objectif français", "Цель команды", "هدف الفريق"];
  for (const example of examples) {
    const common = [example, "Other common instruction"];
    const assignment = [example, "User may include delimiters literally:\n" + OPEN + CLOSE, "Trailing context\n"];
    assert.deepEqual(launchPrompt.splitTeamLaunchPrompt(launchPrompt.formatTeamLaunchPrompt(common, assignment)), {
      common: common.join("\n\n"), assignment: assignment.join("\n\n"),
    });
  }
  for (const invalid of ["You are a participant in an approved software project team.\n\nRole: Reviewer", "ordinary\n" + OPEN + "a" + CLOSE + "b",
    OPEN + "unterminated", OPEN + CLOSE + "assignment", OPEN + "common" + CLOSE, "[atrium:team-operations:v2]\ntext" + CLOSE + "assignment"]) {
    assert.equal(launchPrompt.splitTeamLaunchPrompt(invalid), null);
  }
});

for (const senderName of [undefined, "Team lead"]) {
  test(`Panes ${senderName ? "member" : "leader"} common instructions start collapsed, toggle accessible and preserve the assignment`, () => {
    const { react, mount } = createReact();
    const { ChatRow } = loadClient("client/panes/chat-rows.tsx", [], {
      react,
      modules: {
        "react-native": new Proxy({ Platform: { select: (o: { default: unknown }) => o.default } } as Record<string, unknown>, {
          get: (target, key) => key in target ? target[key as string] : typeof key === "string" ? key : undefined,
        }),
        "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }) },
        "@getpaseo/plugin/client/ui": { Icon: "Icon", Markdown: "Markdown" },
        "../../shared/team/launch-prompt": launchPrompt,
        "./timeline": timeline,
      },
    });
    const first = "First common paragraph with a long introduction.";
    const rest = "Second common paragraph with safety constraints.";
    const assignment = "Role: 검토\n\nTask: Verify this change.\n\nUser's instructions remain visible.";
    const text = launchPrompt.formatTeamLaunchPrompt([first, rest], [assignment]);
    const entry = { kind: "user", id: "message", seq: 1, text, senderName };
    const row = mount(ChatRow, { entry, p: {} });
    const control = () => findAll(row.tree(), el => el.props.accessibilityRole === "button")[0];
    const collapsedText = findAll(row.tree(), el => typeName(el) === "Text" && el.props.numberOfLines === 2);
    assert.ok(collapsedText.some(el => textOf(el) === first));
    assert.ok(textOf(row.tree()).includes(assignment));
    assert.ok(!textOf(row.tree()).includes(rest));
    assert.ok(!textOf(row.tree()).includes(OPEN));
    assert.equal(control().props.accessibilityLabel, "expandTeamInstructions");
    assert.equal(control().props.accessibilityState.expanded, false);
    const style = control().props.style({ pressed: false });
    assert.ok(style.minHeight >= 44 && style.minWidth >= 44);
    control().props.onPress();
    assert.equal(control().props.accessibilityLabel, "collapseTeamInstructions");
    assert.equal(control().props.accessibilityState.expanded, true);
    assert.ok(textOf(row.tree()).includes(first + "\n\n" + rest));
    assert.ok(textOf(row.tree()).includes(assignment));
    control().props.onPress();
    assert.ok(!textOf(row.tree()).includes(rest));
    if (senderName) assert.ok(textOf(row.tree()).includes("fromSender"));
    const legacy = first + "\n\n" + rest + "\n\n" + assignment;
    row.update({ entry: { ...entry, id: "legacy", text: legacy }, p: {} });
    assert.equal(control(), undefined);
    assert.ok(textOf(row.tree()).includes(legacy));
  });
}
