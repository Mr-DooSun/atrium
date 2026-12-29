// Build output of the current teams' working folders and the room left on the disk. Shows only:
// nothing to press deletes.
import { Pressable, Text, View } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { Palette } from "../theme";
import { RADIUS, SPACE, TOUCH_TARGET, TYPE } from "../tokens";
import { useScreenState } from "../screen-stack";
import { Note } from "./controls";
import { freesText, isLarge, isMeasuring, keptReason, outputBytes, summarizeDisk } from "./disk-usage-logic";
import { formatBytes } from "./temp-folder-logic";
import type { DiskHostView } from "./use-disk-usage";
import { teamText } from "./strings";

export function DiskUsageSection({ hostId, hostLabel, view, teamName, p }: {
  hostId: string; /** Set when several hosts are on screen. */ hostLabel: string | null; view: DiskHostView | null; teamName(id: string): string; p: Palette;
}) {
  const { t, locale } = useTranslation(teamText);
  const [open, setOpen] = useScreenState("disk-open-" + hostId, false);
  const usage = view?.usage;
  // A host without current teams has nothing to say, and neither has one whose Atrium cannot tell.
  if (!usage?.folders.length) return null;
  const { disk } = usage;
  const { total, large, folders } = summarizeDisk(usage);
  const size = (bytes: number) => formatBytes(bytes, locale)!;
  const frees = (item: Parameters<typeof freesText>[0], shown: string) => { const text = freesText(item, shown, size); return text && t(text.key, { size: text.size }); };
  const kept = { recent: "diskKeptRecent", busy: "diskKeptBusy", content: "diskKeptContent", linked: "diskKeptLinked", shared: "diskKeptShared", original: "diskKeptOriginal", unsettled: "diskKeptUnsettled", unknown: "diskKeptUnknown" } as const;
  const measuring = usage.folders.some(isMeasuring);
  const line = [disk && t("diskFree", { free: size(disk.free), total: size(disk.total) }),
    total === null ? measuring ? t("diskMeasuring") : t("diskUnknown") : [t("diskOutput", { size: size(total) }), frees(usage, size(total))].filter(Boolean).join(", "),
    large > 0 && t("diskLarge", { n: large })].filter(Boolean).join(" · ");
  const title = [t("diskTitle"), hostLabel].filter(Boolean).join(" · ");
  const color = disk?.low ? p.warning : p.muted;
  return <View testID="team-disk-usage" style={{ borderWidth: 1, borderColor: disk?.low ? p.warning : p.guide, borderRadius: RADIUS.lg, backgroundColor: p.panel, minWidth: 0 }}>
    <Pressable accessibilityRole="button" accessibilityLabel={[title, line, disk?.low && t("diskLow")].filter(Boolean).join(" · ")} aria-expanded={open} accessibilityState={{ expanded: open }}
      onPress={() => setOpen(!open)} style={({ pressed }) => ({ flexDirection: "row", alignItems: "center", gap: SPACE.md, minHeight: TOUCH_TARGET, paddingHorizontal: SPACE.md, paddingVertical: SPACE.sm,
        borderRadius: RADIUS.lg, backgroundColor: pressed ? p.pressed : "transparent" })}>
      <Icon name={disk?.low ? "TriangleAlert" : "HardDrive"} size={16} color={color} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={{ color: p.foreground, ...TYPE.control, fontWeight: "600" }}>{title}</Text>
        <Text style={{ color: p.muted, ...TYPE.meta }}>{line}</Text>
      </View>
      <Icon name={open ? "ChevronUp" : "ChevronDown"} size={14} color={p.muted} />
    </Pressable>
    {disk?.low && <View style={{ paddingHorizontal: SPACE.md, paddingBottom: SPACE.sm }}><Note p={p} error>{t("diskLow")}</Note></View>}
    {open && <View accessibilityRole="list" style={{ gap: SPACE.md, padding: SPACE.md, borderTopWidth: 1, borderTopColor: p.guide }}>
      {folders.map(folder => {
        const bytes = outputBytes(folder);
        const big = isLarge(folder);
        const state = bytes !== null ? size(bytes) : isMeasuring(folder) ? t("diskMeasuring") : t("diskUnknown");
        return <View key={folder.path} testID="team-disk-folder" style={{ gap: SPACE.xxs, minWidth: 0 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
            <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: p.foreground, ...TYPE.control }}>{[folder.teamIds.map(teamName).filter(Boolean).join(", "), folder.branch].filter(Boolean).join(" · ") || folder.path}</Text>
            {big && <Icon name="TriangleAlert" size={13} color={p.warning} />}
            <Text style={{ color: big ? p.foreground : p.muted, ...TYPE.control, fontWeight: big ? "600" : "400" }}>{state}</Text>
          </View>
          {!!folder.directories?.length && <Text style={{ color: p.muted, ...TYPE.meta }}>{folder.directories.map(item => {
            const notes = [frees(item, size(item.bytes)), item.kind === "dependencies" && t("diskDependencies")].filter(Boolean).join(", ");
            return item.path + " " + size(item.bytes) + (notes && " (" + notes + ")");
          }).join(", ")}</Text>}
          {folder.directories?.map(item => item.kept && <Text key={item.path} style={{ color: p.muted, ...TYPE.meta }}>{t("diskKept", { path: item.path, reason: t(kept[keptReason(item.kept)]) })}</Text>)}
          {folder.removed?.map(item => <Text key={item.path + item.at} style={{ color: p.muted, ...TYPE.meta }}>{t("diskRemoved", { path: item.path, size: size(item.bytes), time: new Date(item.at).toLocaleString(locale) })}</Text>)}
          <Text selectable numberOfLines={1} style={{ color: p.muted, ...TYPE.meta }}>{folder.path}</Text>
          {folder.measuredAt && <Text style={{ color: p.muted, ...TYPE.meta }}>{t("diskMeasuredAt", { time: new Date(folder.measuredAt).toLocaleString(locale) })}</Text>}
        </View>;
      })}
      <Note p={p}>{t("diskHint")}</Note>
    </View>}
  </View>;
}
