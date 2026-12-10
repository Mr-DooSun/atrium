import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useTranslation } from "@getpaseo/plugin/client";
import type { AiSelection, TeamComposition, TeamRolePermissions } from "../../shared/team/model";
import type { Palette } from "../theme";
import type { TeamProviderCatalog } from "./ai-select";
import { isTeamAiSelectionAvailable, selectedTeamModel } from "./ai-selection";
import { Note, TeamSection } from "./controls";
import { teamText } from "./strings";

/** The proposal is a reviewable roster, not a second editable form. Show actual profile IDs
 * alongside friendly names (several accounts may have the same provider display label). */
function profileName(catalog: TeamProviderCatalog, id: string): string {
  const provider = catalog.providers.find(entry => entry.id === id);
  return provider && provider.label !== id ? `${provider.label} (${id})` : id;
}

function ProposalRole({ title, ai, instructions, permissions, leader = false, catalog, p }: {
  title: string; ai: AiSelection; instructions: string; permissions?: TeamRolePermissions;
  leader?: boolean; catalog: TeamProviderCatalog; p: Palette;
}) {
  const { t } = useTranslation(teamText);
  const [expanded, setExpanded] = useState(false);
  const provider = catalog.providers.find(entry => entry.id === ai.providerId);
  const model = provider && selectedTeamModel(provider, ai.modelId);
  const modelLabel = model?.label ?? ai.modelId ?? t("providerDefault");
  const available = catalog.state !== "ready" || isTeamAiSelectionAvailable(catalog.providers, ai);
  const reasoning = model?.thinkingOptions.find(entry => entry.id === ai.thinkingOptionId)?.label ?? ai.thinkingOptionId;
  const mode = provider?.modes.find(entry => entry.id === ai.modeId)?.label ?? ai.modeId;
  return <View style={{ backgroundColor: p.background, borderWidth: 1, borderColor: leader ? p.running : p.guide, borderRadius: 10, overflow: "hidden", minWidth: 0 }}>
    <Pressable accessibilityRole="button" accessibilityLabel={`${title} · ${expanded ? t("directoryHideDetails") : t("directoryDetails")}`}
      accessibilityState={{ expanded }} onPress={() => setExpanded(value => !value)}
      style={({ pressed }) => ({ padding: 12, gap: 6, minHeight: 44, backgroundColor: pressed ? p.pressed : p.background })}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
          <Text style={{ color: p.foreground, fontSize: 15, lineHeight: 20, fontWeight: "700" }}>{title}</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
            <Text style={{ color: p.foreground, fontSize: 12, fontWeight: "600", flexShrink: 1, paddingHorizontal: 7, paddingVertical: 3, borderRadius: 5, backgroundColor: p.hover }}>{modelLabel}</Text>
            <Text selectable style={{ color: p.muted, fontSize: 12, lineHeight: 17, flexShrink: 1 }}>{profileName(catalog, ai.providerId)}</Text>
          </View>
        </View>
        <Text accessibilityElementsHidden style={{ color: p.muted, fontSize: 16 }}>{expanded ? "▾" : "▸"}</Text>
      </View>
      {!expanded && !!instructions.trim() && <Text numberOfLines={2} style={{ color: p.muted, fontSize: 13, lineHeight: 19 }}>{instructions}</Text>}
      {!available && <Note error p={p}>{t("selectedUnavailable")}</Note>}
    </Pressable>
    {expanded && <View style={{ padding: 12, gap: 8, borderTopWidth: 1, borderTopColor: p.guide }}>
      {!!instructions.trim() && <Text selectable style={{ color: p.foreground, fontSize: 13, lineHeight: 20 }}>{instructions}</Text>}
      <Note p={p}>{`${t("reasoning")} · ${reasoning ?? t("providerDefault")}`}</Note>
      <Note p={p}>{`${t("mode")} · ${mode ?? t("providerDefault")}`}</Note>
      {permissions && <>
        <Note p={p}>{`${t("canDelegate")} · ${t(permissions.canDelegate ? "permissionAllowed" : "permissionDenied")}`}</Note>
        <Note p={p}>{`${t("canCreateWorktree")} · ${t(permissions.canCreateWorktree ? "permissionAllowed" : "permissionDenied")}`}</Note>
      </>}
    </View>}
  </View>;
}

export function TeamProposalOverview({ composition, catalog, p }: {
  composition: TeamComposition; catalog: TeamProviderCatalog; p: Palette;
}) {
  const { t } = useTranslation(teamText);
  const [goalExpanded, setGoalExpanded] = useState(false);
  const profileCounts = new Map<string, number>();
  for (const ai of [composition.leaderAi, ...composition.roles.map(role => role.ai)]) {
    profileCounts.set(ai.providerId, (profileCounts.get(ai.providerId) ?? 0) + 1);
  }
  const limits = [
    { label: t("maxConcurrent"), value: composition.limits.concurrentMembers },
    { label: t("maxTotal"), value: composition.limits.totalMembers },
    { label: t("maxDepth"), value: composition.limits.delegationDepth },
  ];
  return <View testID="team-proposal-overview" style={{ gap: 16 }}>
    <View style={{ borderWidth: 1, borderColor: p.guide, borderRadius: 10, backgroundColor: p.hover, padding: 14, gap: 10 }}>
      <View style={{ gap: 4 }}>
        <Note p={p}>{t("goal")}</Note>
        <Text style={{ color: p.foreground, fontSize: 19, fontWeight: "700", lineHeight: 26 }}>{composition.name}</Text>
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel={t(goalExpanded ? "directoryHideDetails" : "directoryDetails")}
        accessibilityState={{ expanded: goalExpanded }} onPress={() => setGoalExpanded(value => !value)} style={{ gap: 4, minHeight: 44 }}>
        <Text selectable={goalExpanded} numberOfLines={goalExpanded ? undefined : 3} style={{ color: p.foreground, fontSize: 14, lineHeight: 21 }}>{composition.goal}</Text>
        <Text style={{ color: p.muted, fontSize: 12, lineHeight: 18 }}>{t(goalExpanded ? "directoryHideDetails" : "directoryDetails")} {goalExpanded ? "▾" : "▸"}</Text>
      </Pressable>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {[...profileCounts].map(([id, count]) => <View key={id} style={{ borderRadius: 6, backgroundColor: p.background, borderWidth: 1, borderColor: p.guide, paddingHorizontal: 8, paddingVertical: 5, maxWidth: "100%" }}>
          <Text style={{ color: p.foreground, fontSize: 12, lineHeight: 17 }}>{profileName(catalog, id)} · {count}</Text>
        </View>)}
      </View>
    </View>
    <TeamSection p={p} title={t("leader")}>
      <ProposalRole leader title={t("leader")} ai={composition.leaderAi} instructions={composition.leaderInstructions} catalog={catalog} p={p} />
    </TeamSection>
    <TeamSection p={p} title={`${t("roles")} · ${composition.roles.length}`}>
      {composition.roles.map(role => <ProposalRole key={role.id} title={role.name} ai={role.ai} instructions={role.instructions} permissions={role.permissions} catalog={catalog} p={p} />)}
      {composition.roles.length === 0 && <Note p={p}>{t("noRoles")}</Note>}
    </TeamSection>
    <TeamSection p={p} title={t("limits")}>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {limits.map(({ label, value }) => <View key={label} style={{ flexBasis: 120, flexGrow: 1, minWidth: 0, gap: 4, padding: 10, borderWidth: 1, borderColor: p.guide, borderRadius: 8, backgroundColor: p.hover }}>
          <Text style={{ color: p.foreground, fontSize: 15, fontWeight: "600" }}>{value ?? t("unlimited")}</Text>
          <Text style={{ color: p.muted, fontSize: 12, lineHeight: 17 }}>{label}</Text>
        </View>)}
      </View>
    </TeamSection>
  </View>;
}
