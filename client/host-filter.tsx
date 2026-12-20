import { Pressable, Text, View } from "react-native";
import { useTranslation, type PluginHostSummary } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { AttentionIssue, HostAttention } from "./host-attention";
import { type Palette } from "./look";
import { HostAttentionMarks } from "./marks";
import { PopupMenu, usePopup } from "./popup-menu";
import { sidebarText } from "./sidebar-strings";
import { DISABLED_OPACITY, RADIUS, SPACE, TOUCH_TARGET, TYPE } from "./tokens";

const ISSUE_LABEL = {
  offline: "hostOffline",
  loading: "hostActivityLoading",
  "session-error": "hostSessionsError",
  "team-error": "hostTeamsError",
  "team-unavailable": "hostTeamsUnavailable",
  "team-not-installed": "hostTeamsNotInstalled",
} as const satisfies Record<AttentionIssue, string>;

const NO_ACTIVITY: HostAttention = { reply: 0, finished: 0, issues: [] };

export function HostFilter({ hosts, selectedHostId, onSelect, attention, compact = false, p }: {
  hosts: readonly PluginHostSummary[];
  selectedHostId: string | null;
  onSelect(hostId: string | null): void;
  /** Per-host reply/finished marks; left out where they would describe other rows than the list's. */
  attention?: { all: HostAttention; byHost: ReadonlyMap<string, HostAttention> };
  /** The host's touch layout: taller rows. */
  compact?: boolean;
  p: Palette;
}) {
  const { t } = useTranslation(sidebarText);
  const popup = usePopup();
  const open = popup.open;
  const title = t("hostFilterTitle");
  const allHosts = t("hostFilterAll");
  const labels = hosts.map((host) => host.label || host.serverId);
  const choices = [
    { id: null, name: allHosts, identifier: "", disabled: false, activity: attention?.all ?? NO_ACTIVITY },
    ...hosts.map(({ serverId, status }, index) => {
      const name = labels[index];
      const ambiguous = name === allHosts || labels.indexOf(name) !== labels.lastIndexOf(name);
      return { id: serverId, name, identifier: ambiguous ? serverId : "", disabled: status !== "online",
        activity: attention?.byHost.get(serverId) ?? NO_ACTIVITY };
    }),
  ];
  const selected = choices.find(({ id }) => id === selectedHostId) ?? choices[0];
  const issueText = (activity: HostAttention) => [...new Set(activity.issues)].map(issue => t(ISSUE_LABEL[issue])).join(", ");
  const accessibleChoice = ({ name, identifier, activity }: typeof selected) => [
    identifier ? `${name} · ${identifier}` : name,
    activity.reply ? t("hostReplyCount", { n: activity.reply }) : "",
    activity.finished ? t("hostFinishedCount", { n: activity.finished }) : "",
    issueText(activity),
  ].filter(Boolean).join(", ");
  return (
    <View ref={popup.ref} style={{ flex: 1, minWidth: 0 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${title}, ${accessibleChoice(selected)}`}
        accessibilityState={{ expanded: open }}
        aria-expanded={open}
        onPress={popup.show}
        style={({ pressed }) => ({
          minHeight: TOUCH_TARGET,
          borderRadius: RADIUS.md,
          flexDirection: "row",
          alignItems: "center",
          gap: SPACE.xs,
          paddingHorizontal: SPACE.sm,
          backgroundColor: pressed ? p.pressed : selectedHostId === null ? "transparent" : p.selected,
        })}
      >
        <Text numberOfLines={1} style={{ ...TYPE.control, flex: 1, minWidth: 0, color: p.foreground }}>
          {selected.identifier ? `${selected.name} · ${selected.identifier}` : selected.name}
        </Text>
        <HostAttentionMarks attention={selected.activity} p={p} />
        <Icon name="ChevronDown" size={14} color={p.muted} />
      </Pressable>
      <PopupMenu open={open} anchor={popup.anchor} onClose={popup.close} closeLabel={t("close")} label={title} role="radiogroup" align="start" width={240} p={p}>
        {choices.map((choice) => {
          const { id, name, identifier, disabled, activity } = choice;
          const status = issueText(activity);
          return (
            <Pressable
              key={id === null ? "all" : `host:${id}`}
              accessibilityRole="radio"
              accessibilityLabel={accessibleChoice(choice)}
              accessibilityState={{ checked: id === selectedHostId, disabled }}
              aria-checked={id === selectedHostId}
              disabled={disabled}
              onPress={disabled ? undefined : () => {
                onSelect(id);
                popup.close();
              }}
              style={({ pressed }) => ({
                minHeight: compact ? TOUCH_TARGET : 34,
                paddingHorizontal: SPACE.sm,
                paddingVertical: SPACE.xs,
                borderRadius: RADIUS.sm,
                flexDirection: "row",
                alignItems: "center",
                gap: SPACE.sm,
                opacity: disabled ? DISABLED_OPACITY : 1,
                backgroundColor: pressed ? p.pressed : id === selectedHostId ? p.selected : "transparent",
              })}
            >
              <Icon name={id === null ? "Layers" : "Server"} size={14} color={p.muted} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={{ ...TYPE.control, fontWeight: id === selectedHostId ? "600" : "400", color: p.foreground }}>{name}</Text>
                {identifier ? <Text numberOfLines={2} style={{ ...TYPE.caption, color: p.muted }}>{` · ${identifier}`}</Text> : null}
                {status ? <Text style={{ ...TYPE.caption, color: p.muted }}>{status}</Text> : null}
              </View>
              <HostAttentionMarks attention={activity} p={p} />
              <View style={{ width: 16 }}>
                {id === selectedHostId ? <Icon name="Check" size={16} color={p.foreground} /> : null}
              </View>
            </Pressable>
          );
        })}
      </PopupMenu>
    </View>
  );
}
