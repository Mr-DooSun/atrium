import { registerTeamHost } from "./client/team/host-routes";
import { withErrorDetails } from "./client/view-error-details";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { NestedSidebar } from "./client/nested-sidebar";
import { sidebarText } from "./client/sidebar-strings";
import { SidebarSettings } from "./client/sidebar-settings";
import { ExternalProgramsSettings } from "./client/team/external-programs";
import { teamText } from "./client/team/strings";
import { registerPanes } from "./client/panes";
import { registerTeam } from "./client/team";
import { registerWorktreeBadge } from "./client/worktree-badge-item";
import { devLabel } from "./client/dev-label";
import { registerSidebarAutoSelect } from "./client/sidebar-auto-select";

export default function contribute(client: PluginClientContext) {
  const removeSidebar = client.addSidebarView({
    id: "atrium",
    title: devLabel ?? "Atrium",
    description: sidebarText.message("viewDescription"),
    Component: devLabel ? withErrorDetails(NestedSidebar) : NestedSidebar,
  });
  // A fresh install shows the agent tree without a trip to Settings; once per device.
  const removeAutoSelect = registerSidebarAutoSelect(client);
  const removePanes = registerPanes(client);
  const removeSidebarSettings = client.addSettingsScreen({
    id: "sidebar",
    title: sidebarText.message("sidebarSettings"),
    icon: "ListTree",
    Component: SidebarSettings,
  });
  const removeExternalPrograms = client.addSettingsScreen({
    id: "external-programs",
    title: teamText.message("extTitle"),
    icon: "Plug",
    Component: ExternalProgramsSettings,
  });
  const removeTeam = registerTeam(client);
  const removeTeamHost = registerTeamHost(client);
  // Paseo's own sidebar rows get the worktree badge too; a toggle in its Show menu.
  const removeWorktreeBadge = registerWorktreeBadge(client);
  return () => {
    removeAutoSelect();
    void removeSidebar();
    void removeSidebarSettings();
    void removeExternalPrograms();
    removePanes();
    removeTeamHost();
    removeTeam();
    removeWorktreeBadge();
  };
}
