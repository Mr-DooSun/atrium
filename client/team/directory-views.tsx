// The Agent Teams directory's summary, view switch, and project cards.
import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { Palette } from "../theme";
import { RADIUS, SPACE, TOUCH_TARGET, TYPE } from "../tokens";
import { readableOn } from "../panes/layout";
import { projectInitial } from "../project-tile";
import type { DirectoryTotals } from "./directory-logic";
import { teamText } from "./strings";
import { MONO } from "./map-look";
import { TeamGeneratingIndicator } from "./activity-indicator";

export type DirectoryView = "map" | "list";

/** A soft tint of a palette color: the color at low alpha (palette colors are #rrggbb). */
export const tint = (color: string, alpha: string) => /^#[0-9a-f]{6}$/i.test(color) ? color + alpha : color;

/** A count with a mark, shaped like a pill. Pressable ones filter the list. */
function StatChip({ icon, label, n, color, p, active = false, onPress }: {
  icon: string; label: string; n: number; color: string; p: Palette; active?: boolean; onPress?: () => void;
}) {
  const body = <>
    <Icon name={icon} size={13} color={color} />
    <Text numberOfLines={1} style={{ color: p.foreground, ...TYPE.meta, fontWeight: "600" }}>{label}</Text>
    <Text style={{ color, ...TYPE.meta, fontWeight: "700", fontVariant: ["tabular-nums"] }}>{n}</Text>
  </>;
  const style = (pressed: boolean) => ({
    flexDirection: "row" as const, alignItems: "center" as const, gap: SPACE.xs, minHeight: 32,
    paddingHorizontal: SPACE.md, borderRadius: 999, borderWidth: 1,
    borderColor: active ? color : tint(color, "55"), backgroundColor: pressed || active ? tint(color, "33") : tint(color, "1a"),
  });
  if (!onPress) return <View accessible accessibilityLabel={label + " " + n} style={style(false)}>{body}</View>;
  return <Pressable accessibilityRole="button" accessibilityLabel={label + " " + n} accessibilityState={{ selected: active }} onPress={onPress}
    hitSlop={SPACE.xs} style={({ pressed }) => style(pressed)}>{body}</Pressable>;
}

/**
 * What the current teams are doing, at a glance: running sessions, sessions waiting for the user's
 * answer and teams whose lead reported done. Zero counts stay out; the waiting chip filters the
 * list to the teams that wait.
 */
export function DirectorySummary({ totals, p, waitingOnly, onWaitingOnly }: {
  totals: DirectoryTotals; p: Palette; waitingOnly: boolean; onWaitingOnly(next: boolean): void;
}) {
  const { t } = useTranslation(teamText);
  if (!totals.running && !totals.waiting && !totals.done && !waitingOnly) return null;
  return <View testID="team-directory-summary" style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE.sm }}>
    {(totals.waiting > 0 || waitingOnly) && <StatChip icon="MessageCircleQuestion" label={t("summaryWaiting")} n={totals.waiting} color={p.warning} p={p}
      active={waitingOnly} onPress={() => onWaitingOnly(!waitingOnly)} />}
    {totals.running > 0 && <StatChip icon="Activity" label={t("summaryRunning")} n={totals.running} color={p.running} p={p} />}
    {totals.done > 0 && <StatChip icon="CircleCheck" label={t("statusCompletionPending")} n={totals.done} color={p.success} p={p} />}
  </View>;
}

/** Map or list, kept on the device. */
export function DirectoryViewToggle({ view, p, onChange }: { view: DirectoryView; p: Palette; onChange(view: DirectoryView): void }) {
  const { t } = useTranslation(teamText);
  const option = (value: DirectoryView, icon: string, label: string) => {
    const on = view === value;
    return <Pressable key={value} accessibilityRole="tab" accessibilityLabel={label} accessibilityState={{ selected: on }} onPress={() => onChange(value)}
      style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: SPACE.xs, minHeight: 32, paddingHorizontal: SPACE.md,
        borderRadius: RADIUS.sm, backgroundColor: on ? p.selected : pressed ? p.pressed : "transparent" })}>
      <Icon name={icon} size={14} color={on ? p.foreground : p.muted} />
      <Text style={{ color: on ? p.foreground : p.muted, ...TYPE.meta, fontWeight: on ? "600" : "400" }}>{label}</Text>
    </Pressable>;
  };
  return <View accessibilityRole="tablist" testID="team-directory-view" style={{ flexDirection: "row", gap: SPACE.xxs, padding: SPACE.xxs,
    borderRadius: RADIUS.md, borderWidth: 1, borderColor: p.guide, backgroundColor: p.hover }}>
    {option("map", "Network", t("viewMap"))}
    {option("list", "LayoutList", t("viewList"))}
  </View>;
}

/** The project's mark: its initial on its color, as in the sidebar. */
export function ProjectMark({ name, color }: { name: string; color: string }) {
  return <View accessible={false} style={{ width: 20, height: 20, borderRadius: 5, backgroundColor: color, alignItems: "center", justifyContent: "center" }}>
    <Text selectable={false} style={{ color: readableOn(color), fontSize: 11, lineHeight: 20, fontWeight: "700" }}>{projectInitial(name)}</Text>
  </View>;
}

/** A small count in a project's heading or a card: "2 waiting". */
export function CountPill({ label, color, p, icon }: { label: string; color: string; p: Palette; icon?: string }) {
  return <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.xxs, paddingHorizontal: SPACE.sm, minHeight: 22,
    borderRadius: 999, backgroundColor: tint(color, "26") }}>
    {icon ? <Icon name={icon} size={12} color={color} /> : <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: color }} />}
    <Text numberOfLines={1} style={{ color: color === p.muted ? p.muted : color, ...TYPE.caption, fontWeight: "600" }}>{label}</Text>
  </View>;
}

export function ProjectPanel({ name, color, p, children }: {
  name: string; color: string; p: Palette; children: ReactNode;
}) {
  return <View testID="team-project-group" style={{ gap: SPACE.md }}>
    <View accessibilityRole="header" style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm, minWidth: 0 }}>
      <ProjectMark name={name} color={color} />
      <Text numberOfLines={1} style={{ color: p.foreground, ...TYPE.heading, flexShrink: 1 }}>{name}</Text>
    </View>
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE.md }}>{children}</View>
  </View>;
}

/** A count in a project's heading: the number in monospace, then its words; colored only when it needs the user. */
export function PanelCount({ n, label, color, p, icon }: { n: number; label: string; color: string; p: Palette; icon?: string }) {
  return <View accessible accessibilityLabel={label + " " + n} style={{ flexDirection: "row", alignItems: "center", gap: SPACE.xs }}>
    {icon ? <Icon name={icon} size={12} color={color} /> : null}
    <Text style={{ color: color === p.muted ? p.foreground : color, ...TYPE.meta, fontFamily: MONO, fontWeight: "600" }}>{n}</Text>
    <Text numberOfLines={1} style={{ color, ...TYPE.meta }}>{label}</Text>
  </View>;
}

/** The team's setup state stays readable alongside its live activity. */
export function TeamDirectoryCard({ name, statusLabel, tone, icon, activityLabel, waiting, members, providers, p, onPress, disabled, generating, animate, compact }: {
  name: string; statusLabel: string; tone: string; icon?: string; activityLabel?: string;
  waiting: number; members: number; providers: ReactNode; p: Palette; onPress(): void;
  disabled: boolean; generating: boolean; animate: boolean; compact: boolean;
}) {
  const { t } = useTranslation(teamText);
  const waitingLabel = waiting ? t("waitingCount", { n: waiting }) : "";
  const memberLabel = members ? t("directoryMembers", { n: members }) : "";
  const label = [name, statusLabel, activityLabel, waitingLabel, memberLabel].filter(Boolean).join(" · ");
  return <Pressable testID="team-map-card" accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
      flexBasis: compact ? "100%" : 248, flexGrow: 1, flexShrink: 1, maxWidth: compact ? "100%" : 360,
      minWidth: 0, minHeight: 92, padding: SPACE.md, gap: SPACE.md, justifyContent: "space-between",
      borderRadius: RADIUS.lg, borderWidth: 1, borderColor: pressed || hovered ? tone : p.guide,
      backgroundColor: pressed ? p.pressed : hovered ? p.hover : p.panel, opacity: disabled ? 0.5 : 1,
    })}>
    <View style={{ flexDirection: "row", alignItems: "flex-start", gap: SPACE.sm }}>
      <Text numberOfLines={2} style={{ flex: 1, minWidth: 0, color: p.foreground, ...TYPE.body, fontWeight: "600" }}>{name}</Text>
      {providers}
      <Icon name="ChevronRight" size={15} color={p.muted} />
    </View>
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.xs }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.xs, maxWidth: "100%", paddingHorizontal: SPACE.sm,
        minHeight: 24, borderRadius: RADIUS.sm, backgroundColor: tint(tone, "20") }}>
        {generating ? <TeamGeneratingIndicator color={tone} animate={animate} /> : icon ? <Icon name={icon} size={13} color={tone} /> : null}
        <Text style={{ flexShrink: 1, color: p.foreground, ...TYPE.meta, fontWeight: "600" }}>{statusLabel}</Text>
      </View>
      {activityLabel && <Text style={{ flexShrink: 1, color: p.muted, ...TYPE.meta, marginHorizontal: SPACE.xs }}>{activityLabel}</Text>}
      {waitingLabel ? <CountPill label={waitingLabel} color={p.warning} p={p} icon="MessageCircleQuestion" /> : null}
      {memberLabel ? <Text style={{ flexShrink: 1, color: p.muted, ...TYPE.meta, marginLeft: "auto" }}>{memberLabel}</Text> : null}
    </View>
  </Pressable>;
}
