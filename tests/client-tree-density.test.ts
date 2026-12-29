// Atrium tree rows keep to one meta line and drop numbers that say nothing
// (docs/design/ui-ux-standards.md §2.1).
import assert from "node:assert/strict";
import { test } from "node:test";
import { createReact, findAll, loadClient, textOf } from "./helpers/client-sandbox.ts";
import * as belowSummary from "../client/below-summary.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const p = { foreground: "fg", muted: "muted", guide: "guide", success: "green", danger: "red", running: "blue", warning: "amber" };

function sidebar() {
  const { react } = createReact();
  return loadClient<Any>("client/nested-sidebar.tsx", ["diffNumbers", "MetaLine", "BelowLine"], { react });
}

test("diff numbers drop the zero side and vanish when nothing changed", () => {
  const { diffNumbers } = sidebar();
  assert.equal(diffNumbers(0, 0, p), null);
  assert.equal(diffNumbers(null, undefined, p), null);
  assert.equal(textOf(diffNumbers(1, 0, p)), "+1");
  assert.equal(textOf(diffNumbers(0, 3, p)), "-3");
  const large = diffNumbers(3587, 437, p);
  assert.equal(textOf(large), "+3587 -437");
  assert.equal(large.props.numberOfLines, 1);
});

test("a row's meta items share one line, and nothing to say draws nothing", () => {
  const { MetaLine } = sidebar();
  assert.equal(MetaLine({ items: [null, false, undefined] }), null);
  const line = MetaLine({ items: ["blocked", null, "feat/x", "2 nested"] });
  assert.equal(line.props.style.flexDirection, "row");
  const slots = line.props.children as Any[];
  assert.equal(slots.length, 3);
  // Later items give way first.
  assert.deepEqual(slots.map((slot) => slot.props.style.flexShrink), [1, 2, 3]);
});

test("what is below a row is said once, in one line", () => {
  const { BelowLine } = sidebar();
  const t = (key: string, { n }: { n: number }) => `${key}:${n}`;
  const render = (summary: Any) => {
    const { react } = createReact();
    const { BelowLine: Line } = loadClient<Any>("client/nested-sidebar.tsx", ["BelowLine"], {
      react,
      modules: { "@getpaseo/plugin/client": { useTranslation: () => ({ t }) }, "./below-summary": belowSummary },
    });
    return Line({ summary, p });
  };
  assert.equal(typeof BelowLine, "function");
  const one = render({ sessions: 1, running: 1, subagents: 0, branches: [] });
  assert.equal(one.props.accessibilityLabel, "runningBelow:1");
  assert.ok(textOf(one).includes("runningBelow:1"));
  const many = render({ sessions: 3, running: 1, subagents: 0, branches: [{ label: "main", count: 2, worktreePath: null }, { label: "feat/x", count: 1, worktreePath: "/w/x" }] });
  assert.equal(many.props.accessibilityLabel, "belowCount:3 · belowRunning:1 · main 2 · feat/x 1");
  // The count is its own text, so a narrow row cuts the branches and not the number.
  const [count, branches] = findAll(many, (el: Any) => el.props.numberOfLines === 1);
  assert.deepEqual([textOf(count), textOf(branches)], ["belowCount:3 · belowRunning:1", "· main 2 · feat/x 1"]);
  assert.ok(branches!.props.style.flexShrink > count!.props.style.flexShrink);
});

test("a merged leader with nothing to add stays one line; extra info joins its meta line", () => {
  const team = { status: "active", composition: { name: "Team" }, members: [], leader: { status: "idle" } };
  const { react } = createReact();
  const { TeamLeaderDetails } = loadClient<Any>("client/team/sidebar.tsx", [], {
    react,
    modules: {
      "@getpaseo/plugin/client": { useTranslation: () => ({ t: (key: string) => key }), useSubscription: () => ({ status: "live" }) },
      "../../shared/team/view": { teamDisplayState: () => "idle", teamMemberFailures: () => 0, waitingRoles: () => [] },
    },
  });
  assert.equal(TeamLeaderDetails({ team, checkout: null, p }), null);
  const line = TeamLeaderDetails({ team, checkout: "feat/x", extra: "2 nested", p });
  assert.equal(line.props.style.flexDirection, "row");
  assert.equal(textOf(line), "feat/x2 nested");
  assert.equal(findAll(line, (el: Any) => el.props.numberOfLines === 1).length, 0);
});
