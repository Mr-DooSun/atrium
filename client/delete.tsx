// Delete a session, or remove a Paseo project (its workspaces and sessions are archived). Both
// are asked first, say they can't be undone, and keep the dialog open with the reason on failure.
import { useCallback, useContext, useRef, useState } from "react";
import { Pressable } from "react-native";
import { useQueryClient } from "@tanstack/react-query";
import { useRpc, useTranslation, type AgentRef, type ProjectRef } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { deleteAgent, deleteProject } from "../shared/delete-rpc";
import { ArchiveModal, type ArchiveState } from "./archive";
import { deleteFailureText, deleteMayBePartial, sessionDeleteWarning } from "./delete-logic";
import { useDeleteScope } from "./delete-scope";
import { TITLE_LINE, type Palette } from "./look";
import { PROJECT_ORDER_KEY } from "./project-order";
import { refreshSidebarDirectory } from "./sidebar-directory";
import { sidebarText } from "./sidebar-strings";
import { OwnHostContext } from "./own-host";
import { getReadyAtriumRoute } from "./team/host-routes";

export interface DeleteState extends ArchiveState {
  error: string | null;
}

export type DeleteTarget =
  | { kind: "session"; agentId: string; hostId: string | null | undefined }
  | { kind: "project"; projectId: string; hostId: string | null | undefined };

export function useDelete(
  target: DeleteTarget | null,
  /** Where to go after a deleted session (its project); none for a deleted project. */
  project: ProjectRef | null,
  openProject: (ref: ProjectRef) => void,
  /** Instead of the project, for a session that belongs to none. */
  leave?: () => void,
): DeleteState {
  const removeAgent = useRpc(deleteAgent);
  const removeProject = useRpc(deleteProject);
  const ownHost = useContext(OwnHostContext);
  const queryClient = useQueryClient();
  const toast = useToast();
  const { t } = useTranslation(sidebarText);
  const key = target && JSON.stringify([target.hostId, target.kind, target.kind === "session" ? target.agentId : target.projectId]);
  const [requested, setRequested] = useState<string | null>(null);
  const confirming = !!requested && requested === key;
  const activeKey = useRef<string | null>(null);
  activeKey.current = confirming ? key : null;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);

  const refresh = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: PROJECT_ORDER_KEY });
    void queryClient.invalidateQueries({ queryKey: ["atrium", "worktrees"] });
  }, [queryClient]);

  const confirm = useCallback(async () => {
    if (!target || !confirming || activeKey.current !== key || inFlight.current) return;
    if (!target.hostId || (project && project.hostId !== target.hostId)) {
      setError(t("deleteFailed"));
      return;
    }
    inFlight.current = true;
    setPending(true);
    setError(null);
    try {
      // Delete runs on the Atrium of the target's host. Another host's goes through its own
      // verified installation; without one the server answers other-host and the dialog says so.
      const route = target.hostId !== ownHost ? getReadyAtriumRoute(target.hostId) : null;
      const result =
        target.kind === "session"
          ? await (route ? route.deleteAgent : removeAgent)({ agentId: target.agentId, hostId: target.hostId })
          : await (route ? route.deleteProject : removeProject)({ projectId: target.projectId, hostId: target.hostId });
      if (result.ok) {
        refresh();
        setRequested(null);
        const kept = target.kind === "session" ? (result.keptWorkspaces ?? 0) : 0;
        if (kept > 0) toast.show(t("deleteSessionKept", { n: kept }));
        else toast.show(t(target.kind === "session" ? "deleteSessionDone" : "deleteWorkspaceDone"));
        if (target.kind === "session") {
          if (project) openProject(project);
          else leave?.();
        }
      } else {
        if (deleteMayBePartial(result.code)) refresh();
        setError(deleteFailureText(result, t));
      }
    } catch (failure: unknown) {
      // A lost reply may follow a successful or partial delete.
      refresh();
      setError(failure instanceof Error && failure.message ? failure.message : t("deleteFailed"));
    } finally {
      inFlight.current = false;
      setPending(false);
      refreshSidebarDirectory(target.hostId);
    }
  }, [target, confirming, key, removeAgent, removeProject, ownHost, refresh, toast, project, openProject, leave, t]);

  return {
    confirming,
    pending,
    error,
    begin: useCallback(() => {
      if (!target) return;
      setError(null);
      setRequested(key);
    }, [target, key]),
    cancel: useCallback(() => setRequested(null), []),
    confirm,
  };
}

/** Trailing hover button, beside archive. */
export function DeleteButton({ onPress, p }: { onPress(): void; p: Palette }) {
  const [hovered, setHovered] = useState(false);
  const { t } = useTranslation(sidebarText);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t("deleteSession")}
      hitSlop={6}
      onPress={onPress}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      style={{
        width: 20,
        height: TITLE_LINE,
        borderRadius: 5,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: hovered ? p.pressed : "transparent",
      }}
    >
      <Icon name="Trash2" size={13} color={hovered ? p.danger : p.muted} />
    </Pressable>
  );
}

/** Mounted only in an open dialog: every row holds a dialog, and the count scans all sessions. */
function DeleteSessionWarning({ agent }: { agent: AgentRef }) {
  const { t } = useTranslation(sidebarText);
  const { descendants, emptied } = useDeleteScope(agent);
  return <>{sessionDeleteWarning(descendants, emptied)
    .map((line) => t(line.key, line.n === undefined ? undefined : { n: line.n }))
    .join("\n")}</>;
}

export function DeleteSessionModal({
  title,
  agent,
  state,
  p,
}: {
  title: string;
  agent: AgentRef;
  state: DeleteState;
  p: Palette;
}) {
  const { t } = useTranslation(sidebarText);
  return (
    <ArchiveModal
      state={state}
      title={title}
      warning={state.confirming ? <DeleteSessionWarning agent={agent} /> : t("deleteSessionBody")}
      error={state.error}
      confirmHidden={false}
      danger
      p={p}
      labels={{
        heading: t("deleteSessionTitle"),
        icon: "Trash2",
        confirm: t("deleteConfirm"),
        pending: t("deleting"),
        cancel: t("cancel"),
      }}
    />
  );
}

export function DeleteWorkspaceModal({ name, state, p }: { name: string; state: DeleteState; p: Palette }) {
  const { t } = useTranslation(sidebarText);
  return (
    <ArchiveModal
      state={state}
      title={name}
      warning={t("deleteWorkspaceBody")}
      error={state.error}
      confirmHidden={false}
      danger
      p={p}
      labels={{
        heading: t("deleteWorkspaceTitle"),
        icon: "Trash2",
        confirm: t("deleteConfirm"),
        pending: t("deleting"),
        cancel: t("cancel"),
      }}
    />
  );
}
