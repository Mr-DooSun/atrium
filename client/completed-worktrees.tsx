import { Component, useEffect, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  getPaseoClient, useTerminals, useTranslation, useWorkspace, type PluginSidebarViewProps, type WorkspaceRef,
} from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { ROW, type Palette } from "./look";
import { sidebarText } from "./sidebar-strings";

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
  useEffect(() => {
    let current = true;
    // The hook initially returns an empty collection even before its first snapshot.
    // Require a successful host read before treating it as proof of absence.
    async function verify() {
      try {
        const { entries } = await getPaseoClient(hostId).terminals.list();
        const ids = new Set<string>(JSON.parse(key));
        for (const terminal of entries) ids.add(terminal.workspaceId);
        if (current) onChange(hostId, ids);
      } catch {
        if (current) onChange(hostId, null);
      }
    }
    void verify();
    return () => { current = false; onChange(hostId, null); };
  }, [hostId, key, onChange]);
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

// Opening a retained folder is safe. Never turn an archived title into a second
// session archive action, which could remove a Paseo-managed worktree.
function RetainedFolder({ reference, view, p, hostLabel }: Omit<ListProps, "refs"> & { reference: WorkspaceRef }) {
  const row = useWorkspace(reference, w => ({ title: w.title ?? w.name, branch: w.branch }));
  if (!row) return null;
  const detail = [hostLabel(reference.hostId), row.branch].filter(Boolean).join(" · ");
  return <Pressable accessibilityRole="button" accessibilityState={{ selected: view.active.workspace?.key === reference.key }}
    onPress={() => view.navigation.openWorkspace(reference)}
    style={({ pressed }) => ({ marginLeft: 18, padding: 6, backgroundColor: pressed ? p.pressed : "transparent" })}>
    <Text numberOfLines={1} style={{ color: p.foreground, fontSize: 13 }}>{row.title}</Text>
    {!!detail && <Text numberOfLines={1} style={{ color: p.muted, fontSize: 11 }}>{detail}</Text>}
  </Pressable>;
}
