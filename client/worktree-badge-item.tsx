// Atrium's worktree badge on Paseo's own sidebar rows, for people who keep the default sidebar.
// Paseo calls it for every workspace of the plugin's host, the only host whose folders the plugin's
// daemon can look into. It says only what Paseo's row does not: a linked worktree's folder, a
// detached HEAD, or a main checkout off its default branch (same rule as the Atrium tree).
import { useSettings, useTranslation, useWorkspaces, type PluginClientContext, type PluginWorkspaceRowBadgeItemProps } from "@getpaseo/plugin/client";
import { WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import { worktreeKey } from "../shared/project-rpc";
import { sidebarSettings } from "../shared/sidebar/settings";
import { sidebarFeatures } from "../shared/sidebar/settings-logic";
import { showsFolderChip, worktreeBadge } from "./look";
import { sidebarText } from "./sidebar-strings";
import { useWorktrees } from "./worktrees";

function WorktreeRowBadge(props: PluginWorkspaceRowBadgeItemProps) {
  const settings = useSettings(sidebarSettings);
  return settings.status !== "loading" && sidebarFeatures(settings.status === "ready" ? settings.values : undefined).showWorktreeBadges
    ? <WorkspaceWorktreeBadge {...props} />
    : null;
}

function WorkspaceWorktreeBadge({ workspaceId, host }: PluginWorkspaceRowBadgeItemProps) {
  const { t } = useTranslation(sidebarText);
  const key = useWorkspaces({
    where: (w) => w.id === workspaceId && w.hostId === host.id,
    // The row's own title is Paseo's: its custom title, else its name (often the branch).
    groupBy: (w) => JSON.stringify([w.directory, w.title ?? w.name]),
  })[0]?.key;
  const [directory, rowTitle] = key ? JSON.parse(key) as [string, string | null] : [undefined, null];
  // Workspace folders only: Paseo's rows are workspaces, never single agents.
  const worktrees = useWorktrees({ agents: false });
  const info = typeof directory === "string" ? worktrees.get(worktreeKey(host.id, directory)) ?? null : null;
  const spec = worktreeBadge(info);
  if (!info || !spec) return null;
  const branch = spec.detached ? t("worktreeDetached", { head: spec.label }) : spec.label;
  const label = spec.folder ? t("worktreeLinked", { folder: spec.folder, branch }) : t("worktreeMain", { branch });
  const chip = showsFolderChip(spec);
  // A row already titled with its branch gets no badge: the same words twice say nothing, and an
  // icon alone would still cost the row a second line.
  if (!chip && !spec.detached && spec.label === rowTitle) return null;
  return (
    <WorkspaceRowBadge
      icon={spec.folder ? "FolderGit2" : "GitBranch"}
      // Branch only, in the row's quiet meta color: blue reads as a link or a running state.
      label={chip ? `${spec.folder} · ${branch}` : branch}
      tone="muted"
      accessibilityLabel={`${label}. ${t("worktreePath", { path: info.worktreePath })}`}
    />
  );
}

/**
 * Paseo's app checks every contribution id against /^[a-z][a-z0-9-]*$/ (packages/app/src/plugins/
 * evaluate.ts, 0.16.1 and 0.17.1 alike): no dots. A throw here fails the whole client entry, so
 * this optional badge is registered apart: if the host refuses it, the sidebar and panes still
 * load.
 */
export function registerWorktreeBadge(client: PluginClientContext): () => void {
  try {
    const remove = client.addWorkspaceRowBadgeItem({
      id: "worktree",
      title: sidebarText.message("worktreeBadgeItem"),
      icon: "FolderGit2",
      Component: WorktreeRowBadge,
    });
    return () => {
      void remove();
    };
  } catch (error) {
    console.warn("[atrium] worktree badge not registered", error);
    return () => {};
  }
}
