// The Agent Teams list's own pieces: the summary at the top, the map/list switch, a project's
// panel in map view and its team chips. The list (directory.tsx) decides what goes where.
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

/** A project in map view: its mark and name with quiet counts, a hairline, then the map and its teams.
 * Color stays on the mark; the panel itself is plain. */
export function ProjectPanel({ name, color, p, counts, children }: {
  name: string; color: string; p: Palette; counts: ReactNode; children: ReactNode;
}) {
  return <View testID="team-project-group" style={{ borderRadius: RADIUS.lg, borderWidth: 1, borderColor: p.guide, backgroundColor: p.panel, overflow: "hidden" }}>
    <View accessibilityRole="header" style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.sm, paddingHorizontal: SPACE.lg, paddingVertical: SPACE.md,
      borderBottomWidth: 1, borderBottomColor: p.guide }}>
      <ProjectMark name={name} color={color} />
      <Text numberOfLines={1} style={{ color: p.foreground, ...TYPE.body, fontWeight: "600", flexShrink: 1 }}>{name}</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.md, marginLeft: "auto" }}>{counts}</View>
    </View>
    <View style={{ padding: SPACE.md, gap: SPACE.md }}>{children}</View>
  </View>;
}

/** A count in a project's heading as plain words: a mark and the words, colored only when it needs the user. */
export function PanelCount({ label, color, icon }: { label: string; color: string; icon?: string }) {
  return <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.xs }}>
    {icon ? <Icon name={icon} size={12} color={color} /> : null}
    <Text numberOfLines={1} style={{ color, ...TYPE.meta, fontVariant: ["tabular-nums"] }}>{label}</Text>
  </View>;
}

/** A team under its project's map: its state, name and what needs the user; pressing opens it. */
export function TeamChip({ name, tone, waiting, done, p, onPress, disabled }: {
  name: string; tone: string; waiting: number; done: boolean; p: Palette; onPress(): void; disabled?: boolean;
}) {
  const { t } = useTranslation(teamText);
  const label = [name, waiting ? t("waitingCount", { n: waiting }) : "", done ? t("statusCompletionPending") : ""].filter(Boolean).join(" · ");
  return <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress}
    style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: SPACE.sm, minHeight: TOUCH_TARGET - SPACE.sm, maxWidth: "100%",
      paddingHorizontal: SPACE.md, borderRadius: RADIUS.md, borderWidth: 1, borderColor: waiting ? tint(p.warning, "66") : p.guide,
      backgroundColor: pressed ? p.pressed : p.background })}>
    <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: tone }} />
    <Text numberOfLines={1} style={{ color: p.foreground, ...TYPE.meta, fontWeight: "600", flexShrink: 1 }}>{name}</Text>
    {waiting > 0 && <CountPill label={t("waitingCount", { n: waiting })} color={p.warning} p={p} icon="MessageCircleQuestion" />}
    {done && !waiting && <CountPill label={t("statusCompletionPending")} color={p.success} p={p} icon="CircleCheck" />}
    <Icon name="ChevronRight" size={14} color={p.muted} />
  </Pressable>;
}
