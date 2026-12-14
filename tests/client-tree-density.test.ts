// Atrium tree rows keep to one meta line and drop numbers that say nothing
// (docs/design/ui-ux-standards.md §2.1).
import assert from "node:assert/strict";
import { test } from "node:test";
import { createReact, findAll, loadClient, textOf } from "./helpers/client-sandbox.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const p = { foreground: "fg", muted: "muted", guide: "guide", success: "green", danger: "red", running: "blue", warning: "amber" };

function sidebar() {
  const { react } = createReact();
  return loadClient<Any>("client/nested-sidebar.tsx", ["DiffNumbers", "MetaLine", "branchesBelowShown"], { react });
}

test("diff numbers drop the zero side and vanish when nothing changed", () => {
  const { DiffNumbers } = sidebar();
  assert.equal(DiffNumbers({ additions: 0, deletions: 0, p }), null);
  assert.equal(DiffNumbers({ additions: null, deletions: null, p }), null);
  assert.equal(textOf(DiffNumbers({ additions: 1, deletions: 0, p })), "+1");
  assert.equal(textOf(DiffNumbers({ additions: 0, deletions: 3, p })), "-3");
  assert.equal(textOf(DiffNumbers({ additions: 2, deletions: 5, p })), "+2 -5");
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

test("nested branches show when folded, or when open across several branches", () => {
  const { branchesBelowShown } = sidebar();
  const one = [{ label: "main", count: 2, worktreePath: null }];
  const two = [...one, { label: "feat/x", count: 1, worktreePath: "/w/x" }];
  assert.equal(branchesBelowShown(null, false), false);
  assert.equal(branchesBelowShown([], false), false);
  assert.equal(branchesBelowShown(one, false), true);
  assert.equal(branchesBelowShown(one, true), false);
  assert.equal(branchesBelowShown(two, true), true);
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
