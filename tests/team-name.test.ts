// Requirement 4: a new team gets a short name from its goal. The user can edit it at any time, and
// while it is still automatic the planner may replace it with a better short name.
import assert from "node:assert/strict";
import { test } from "node:test";
import { suggestTeamName } from "../client/team/team-name.ts";
import * as form from "../client/team/form.ts";
import { TEAM_NAME_MAX } from "../shared/team/model.ts";
import { composition, gpt, pb1, plannerFixture, role, saved } from "./helpers/team-planner.ts";

test("suggested names are short and drop request phrasing", () => {
  assert.equal(suggestTeamName("Implement a search feature"), "Implement a search feature");
  assert.equal(suggestTeamName("Please add dark mode to the settings screen"), "Add dark mode to the settings");
  assert.equal(suggestTeamName("# Fix the flaky tests, then update docs"), "Fix the flaky tests");
  assert.equal(suggestTeamName("We need to migrate the billing service to the new queue and add retries"), "Migrate the billing service");
  assert.equal(suggestTeamName("atrium 전체적으로 점검하고싶어 직접 보고 테스트해보고 버그들 다 수정하고싶고"), "Atrium 전체적으로 점검");
  assert.equal(suggestTeamName("로그인 화면을 다시 만들어 주세요."), "로그인 화면을 다시 만들어");
  assert.equal(suggestTeamName("결제 모듈 리팩터링"), "결제 모듈 리팩터링");
  assert.equal(suggestTeamName("   \n  "), "");
  // Wide scripts count double so a Korean name is no wider than a Latin one.
  for (const goal of ["팀 만들기에서 목표를 바탕으로 짧은 팀 이름을 자동으로 만들고 사용자가 고칠 수 있게 한다", "x".repeat(200)]) {
    const name = suggestTeamName(goal);
    assert.ok(name.length > 0 && Array.from(name).length <= 32, name);
  }
});

test("the draft is saved with the generated name until the user types one", () => {
  const blank = { ...form.blankTeamForm({ plannerAi: pb1 }), goal: "Please add dark mode to the settings screen" };
  const auto = form.buildTeamComposition(blank)!;
  assert.equal(auto.name, "Add dark mode to the settings");
  assert.equal(auto.nameSource, "auto");
  const typed = form.buildTeamComposition({ ...blank, ...form.teamNamePatch("Dark mode") })!;
  assert.deepEqual([typed.name, typed.nameSource], ["Dark mode", "user"]);
  // Clearing the field hands naming back to the goal.
  assert.deepEqual(form.teamNamePatch("  "), { name: "  ", nameSource: "auto" });
  assert.equal(form.buildTeamComposition({ ...blank, ...form.teamNamePatch("") })!.nameSource, "auto");
  assert.equal(form.displayedTeamName({ name: "", goal: blank.goal }), "Add dark mode to the settings");
  // A planner-renamed draft keeps its automatic source after a round trip through the editor.
  const renamed = { ...auto, name: "Dark mode" };
  assert.equal(form.buildTeamComposition(form.editTeamForm(renamed))!.nameSource, "auto");
});

test("the planner may rename an automatic name but never a name the user typed", async t => {
  const roles = [role("fix", pb1), role("check", gpt)];
  const f = await plannerFixture(t, composition({ name: "Fix the sidebar ordering", nameSource: "auto" }));
  const renamed = saved(await f.operations.propose(f.actor, { leaderInstructions: "Lead.", roles, leaderAi: pb1, teamName: "  Sidebar   order fix " }));
  assert.equal(renamed.composition.name, "Sidebar order fix");
  const long = saved(await f.operations.propose(f.actor, { leaderInstructions: "Lead.", roles, teamName: "n".repeat(80) }));
  assert.equal(long.composition.name.length, TEAM_NAME_MAX);

  const g = await plannerFixture(t, composition({ name: "My team", nameSource: "user" }));
  const kept = saved(await g.operations.propose(g.actor, { leaderInstructions: "Lead.", roles, leaderAi: pb1, teamName: "Other" }));
  assert.equal(kept.composition.name, "My team");
  // Drafts from before the source was recorded keep their name too.
  const h = await plannerFixture(t, composition({ name: "Legacy" }));
  assert.equal(saved(await h.operations.propose(h.actor, { leaderInstructions: "Lead.", roles, leaderAi: pb1, teamName: "Other" })).composition.name, "Legacy");
  assert.match(f.planner.planner!.launchPrompt!, /nameSource \\"auto\\"|nameSource "auto"/);
});
