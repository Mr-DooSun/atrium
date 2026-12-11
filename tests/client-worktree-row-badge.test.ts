// Atrium's worktree badge on Paseo's own sidebar rows (docs/design/ui-ux-standards.md §1.4, §2.1):
// no generated wks-<hex> folder, a quiet tone, and no branch repeated under a row titled with it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { worktreeKey } from "../shared/project-rpc.ts";
import * as look from "../client/look.ts";
import { createReact, loadClient } from "./helpers/client-sandbox.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

function badge(path: string, branch: string, rowTitle: string | null) {
  const info = { kind: "git", worktreePath: path, mainWorktreePath: "/repo", isMain: false, branch, defaultBranch: "main", head: "abc1234", detached: false };
  const { react, mount } = createReact();
  let props: Any = null;
  const { registerWorktreeBadge } = loadClient<Any>("client/worktree-badge-item.tsx", [], {
    react,
    modules: {
      "@getpaseo/plugin/client": {
        useTranslation: () => ({ t: (key: string, params?: Record<string, string>) => `${key}:${JSON.stringify(params ?? {})}` }),
        useWorkspaces: () => [{ key: JSON.stringify([path, rowTitle]) }],
      },
      "@getpaseo/plugin/client/ui": { WorkspaceRowBadge: (p: Any) => { props = p; return null; } },
      "./worktrees": { useWorktrees: () => new Map([[worktreeKey("host", path), info]]) },
      "./look": look,
      "../shared/project-rpc": { worktreeKey },
      "./sidebar-strings": { sidebarText: { message: (key: string) => key } },
    },
  });
  let Component: Any = null;
  registerWorktreeBadge({ addWorkspaceRowBadgeItem: (item: Any) => { Component = item.Component; return () => {}; } });
  const tree = mount(Component, { workspaceId: "w", host: { id: "host" } }).tree();
  // The component returns the badge element; render it to capture its props.
  if (tree && typeof tree.type === "function") tree.type(tree.props);
  return props;
}

test("a generated wks- folder is never shown, and the badge is quiet", () => {
  const props = badge("/w/wks-70db8c9c1a481679", "atrium-team/70db8c9c1a481679", "Atrium UX browser fixture");
  assert.equal(props.label, "atrium-team/70db8c9c1a481679");
  assert.equal(props.tone, "muted");
  // The folder stays reachable for screen readers.
  assert.match(props.accessibilityLabel, /wks-70db8c9c1a481679/);
});

test("a row titled with its branch keeps only the icon", () => {
  const props = badge("/w/wks-6cedb77acfe52486", "fixture/team-managed-ui", "fixture/team-managed-ui");
  assert.equal(props.label, undefined);
  assert.equal(props.icon, "FolderGit2");
  assert.match(props.accessibilityLabel, /fixture\/team-managed-ui/);
});

test("a folder someone named still shows as a chip", () => {
  const props = badge("/w/review-copy", "feature/x", "feature/x");
  assert.equal(props.label, "review-copy · feature/x");
});
