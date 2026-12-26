import { Component, useEffect, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  getPaseoClient, useHosts, usePaseo, useTerminals, useTranslation, useWorkspace, type PluginSidebarViewProps, type WorkspaceRef,
} from "@getpaseo/plugin/client";
import { Icon, Modal, useToast } from "@getpaseo/plugin/client/ui";
import { ROW, type Palette } from "./look";
import { sidebarText } from "./sidebar-strings";
import { ArchiveButton } from "./archive";
import { refreshSidebarDirectory } from "./sidebar-directory";

type TerminalProps = {
  hostId: string;
  onChange(hostId: string, workspaces: ReadonlySet<string> | null): void;
};

// Terminal discovery may be unavailable on one connection. In that case leave
// its rows in the normal tree without affecting the other hosts.
export class WorkspaceTerminalObserver extends Component<TerminalProps, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? null : <TerminalList {...this.props} />; }
}

function TerminalList({ hostId, onChange }: TerminalProps) {
  const groups = useTerminals({ hosts: [hostId], groupBy: t => t.workspace.id });
  const key = JSON.stringify(groups.map(group => group.key).sort());
  const online = useHosts().some(host => host.serverId === hostId && host.status === "online");
  const known = useRef<ReadonlySet<string> | null>(null);
  // Only a host that leaves the sidebar has its answer dropped.
  useEffect(() => () => { known.current = null; onChange(hostId, null); }, [hostId, onChange]);
  useEffect(() => {
    let current = true;
    const publish = (ids: ReadonlySet<string> | null) => { known.current = ids; onChange(hostId, ids); };
    // While the host is asked again its last answer stays, so completed rows do not jump back into the
    // tree. A terminal that just opened counts at once; one that closed counts until the host confirms.
    const open: string[] = JSON.parse(key);
    if (known.current && open.some(id => !known.current?.has(id))) publish(new Set([...known.current, ...open]));
    // Asked again once the host is back: terminals may have changed meanwhile.
    if (!online) return;
    // The hook initially returns an empty collection even before its first snapshot.
    // Require a successful host read before treating it as proof of absence.
    async function verify() {
      try {
        const { entries } = await getPaseoClient(hostId).terminals.list();
        const ids = new Set<string>(open);
        for (const terminal of entries) ids.add(terminal.workspaceId);
        if (current) publish(ids);
      } catch {
        if (current) publish(null);
      }
    }
    void verify();
    return () => { current = false; };
  }, [hostId, key, online, onChange]);
  return null;
}

interface ListProps {
  refs: readonly WorkspaceRef[];
  view: PluginSidebarViewProps;
  hostLabel(hostId: string): string | null;
  p: Palette;
}

export function CompletedWorkspaces({ refs, ...props }: ListProps) {
  const [open, setOpen] = useState(false);
  const { t } = useTranslation(sidebarText);
  if (!refs.length) return null;
  const label = t("completedWorkspaces", { n: refs.length });
  return <View>
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ expanded: open }}
      onPress={() => setOpen(value => !value)}
      style={{ minHeight: ROW.minHeight, paddingHorizontal: 8, flexDirection: "row", alignItems: "center", gap: 6 }}>
      <Icon name={open ? "ChevronDown" : "ChevronRight"} size={14} color={props.p.muted} />
      <Text style={{ color: props.p.muted, fontSize: 12 }}>{label}</Text>
    </Pressable>
    {open && refs.map(ref => <RetainedFolder key={ref.key} reference={ref} {...props} />)}
  </View>;
}

/** What archiving a completed workspace does, one line per consequence. A worktree loses its
 * folder (Paseo force-removes it) but keeps its branch; any other workspace keeps its folder. */
export function completedArchiveNotes(row: { kind: string; branch: string | null; changes: number }, t: (key: "archiveWorktree" | "archiveWorktreeChanges" | "completedArchiveBranch" | "workspaceBarArchive", values?: Record<string, string>) => string): { lines: string[]; danger: boolean } {
  if (row.kind !== "worktree") return { lines: [t("workspaceBarArchive")], danger: false };
  const lines = [t(row.changes > 0 ? "archiveWorktreeChanges" : "archiveWorktree")];
  if (row.branch) lines.push(t("completedArchiveBranch", { branch: row.branch }));
  return { lines, danger: row.changes > 0 };
}

// Opening a retained folder is safe, and so is archiving it from here: the row is only in
// this list once every session that ran in it is archived and no terminal is open there.
// Archiving is what takes it out of Paseo's own sidebar too, so it is offered, always behind
// a confirmation that says whether the folder goes. Never an archived title turned into a
// second session archive: that could remove a worktree the user did not pick.
function RetainedFolder({ reference, view, p, hostLabel }: Omit<ListProps, "refs"> & { reference: WorkspaceRef }) {
  const row = useWorkspace(reference, w => ({ title: w.title ?? w.name, branch: w.branch, kind: w.kind,
    changes: (w.diffStat?.additions ?? 0) + (w.diffStat?.deletions ?? 0), archiving: !!w.archivingAt }));
  const paseo = usePaseo();
  const toast = useToast();
  const { t } = useTranslation(sidebarText);
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const inFlight = useRef(false);
  if (!row) return null;
  const detail = [hostLabel(reference.hostId), row.branch].filter(Boolean).join(" · ");
  const notes = completedArchiveNotes(row, t);
  const archive = async () => {
    if (inFlight.current || row.archiving) return;
    inFlight.current = true;
    setPending(true);
    try {
      const result = await paseo.workspaces.ref(reference).archive();
      if (result.error) throw new Error(result.error);
      setConfirming(false);
      toast.show(t("archiveDone"));
    } catch (error: unknown) {
      toast.error(error instanceof Error && error.message ? error.message : t("archiveFailed"));
    } finally {
      inFlight.current = false;
      setPending(false);
      refreshSidebarDirectory(reference.hostId);
    }
  };
  return <View style={{ marginLeft: 18, flexDirection: "row", alignItems: "center" }}>
    <Pressable accessibilityRole="button" accessibilityState={{ selected: view.active.workspace?.key === reference.key }}
      onPress={() => view.navigation.openWorkspace(reference)}
      style={({ pressed }) => ({ flex: 1, minWidth: 0, padding: 6, backgroundColor: pressed ? p.pressed : "transparent" })}>
      <Text numberOfLines={1} style={{ color: p.foreground, fontSize: 13 }}>{row.title}</Text>
      {!!detail && <Text numberOfLines={1} style={{ color: p.muted, fontSize: 11 }}>{detail}</Text>}
    </Pressable>
    {!row.archiving && <View style={{ paddingHorizontal: 4 }}><ArchiveButton p={p} onPress={() => setConfirming(true)} /></View>}
    <Modal title={t("completedArchiveTitle")} icon={<Icon name="Archive" size={16} color={notes.danger ? p.danger : p.foreground} />}
      open={confirming} onOpenChange={open => { if (!open && !inFlight.current) setConfirming(false); }}>
      <Modal.Content>
        <Text numberOfLines={2} style={{ color: p.foreground, fontSize: 14, fontWeight: "600" }}>{row.title}</Text>
        <Text style={{ color: notes.danger ? p.danger : p.muted, fontSize: 13, lineHeight: 19 }}>
          {notes.lines.map(line => `• ${line}`).join("\n")}
        </Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8, marginTop: 4 }}>
          <Pressable accessibilityRole="button" accessibilityLabel={t("cancel")} disabled={pending} onPress={() => setConfirming(false)}
            style={({ pressed }) => ({ paddingHorizontal: 16, paddingVertical: 8, borderRadius: 8, borderWidth: 1, borderColor: p.guide,
              backgroundColor: pressed ? p.pressed : "transparent" })}>
            <Text style={{ color: p.foreground, fontSize: 13 }}>{t("cancel")}</Text>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={t("archive")} disabled={pending} onPress={() => void archive()}
            style={({ pressed }) => ({ paddingHorizontal: 16, paddingVertical: 8, borderRadius: 8,
              backgroundColor: notes.danger ? p.danger : p.foreground, opacity: pending ? 0.6 : pressed ? 0.85 : 1 })}>
            <Text style={{ color: notes.danger ? "#ffffff" : p.background, fontSize: 13, fontWeight: "600" }}>{pending ? t("archiving") : t("archive")}</Text>
          </Pressable>
        </View>
      </Modal.Content>
    </Modal>
  </View>;
}
