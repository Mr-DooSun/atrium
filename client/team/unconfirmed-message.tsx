import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { useRpc, useTranslation, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, Modal } from "@getpaseo/plugin/client/ui";
import { releaseTeamMessage, type TeamOperationResult } from "../../shared/team/operations-rpc";
import { unconfirmedMessage, type TeamRecord } from "../../shared/team/model";
import type { Palette } from "../theme";
import { useHoldScreen } from "../screen-stack";
import { RADIUS, SPACE, TYPE } from "../tokens";
import { Action, Note } from "./controls";
import { teamSessions } from "./management-logic";
import { teamText } from "./strings";

/** Messages Atrium cannot tell apart from delivered or lost, with what the user can do: look at the
 * conversation, then stop waiting. On the page itself, so a narrow screen has it without a detour. */
export function UnconfirmedMessages({ team, p, navigation, disabled, run }: {
  team: TeamRecord; p: Palette; navigation?: PluginScreenProps["navigation"]; disabled: boolean;
  run(action: () => Promise<TeamOperationResult>): Promise<void>;
}) {
  const { t } = useTranslation(teamText);
  const release = useRpc(releaseTeamMessage);
  const [asked, setAsked] = useState<{ sessionId: string; messageId: string; digest: string; expectedRevision: number } | null>(null);
  const ended = ["closing", "closed", "cancelled"].includes(team.status);
  const waiting = ended ? [] : teamSessions(team).flatMap(entry => {
    const message = unconfirmedMessage(entry.session);
    const title = entry.kind === "member" ? team.composition.roles.find(role => role.id === entry.session.roleId)?.name ?? t("role")
      : t(entry.kind === "previous-leader" ? "previousLeader" : entry.kind);
    return message ? [{ session: entry.session, title, message }] : [];
  });
  // The message asked about may settle, or another take its place, while the dialog is open: it closes.
  // Any other change of the team leaves it open, and the host refuses the revision it was opened with.
  const current = asked && waiting.find(({ session, message }) => session.id === asked.sessionId && message.id === asked.messageId && message.digest === asked.digest);
  useHoldScreen(!!current);
  const outdated = asked !== null && !current;
  useEffect(() => { if (outdated) setAsked(null); }, [outdated]);
  const confirm = () => {
    if (!asked || !current || disabled) return;
    setAsked(null);
    void run(() => release({ hostId: team.hostId, id: team.id, ...asked }));
  };
  const open = (agentId: string) => { setAsked(null); navigation?.openAgent({ agentId, serverId: team.hostId }); };
  return <>
    {waiting.map(({ session, title, message }) => <View key={session.id} testID="team-unconfirmed-message" accessibilityRole="alert"
      style={{ gap: SPACE.sm, padding: SPACE.md, borderWidth: 1, borderColor: p.warning, borderRadius: RADIUS.lg, backgroundColor: p.hover, minWidth: 0 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
        <Icon name="AlertCircle" size={16} color={p.warning} />
        <Text style={{ flex: 1, minWidth: 0, color: p.foreground, ...TYPE.body, fontWeight: "600" }}>{t("unconfirmedTitle")}</Text>
      </View>
      <Note p={p}>{t("unconfirmedHint", { session: title })}</Note>
      <Text selectable style={{ color: p.muted, ...TYPE.meta }}>{t("unconfirmedMessageId") + " · " + message.id}</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE.sm }}>
        {navigation && session.agentId && <Action label={t("openConversation")} p={p} onPress={() => open(session.agentId!)} />}
        <Action label={t("releaseMessage")} p={p} disabled={disabled} onPress={() => setAsked({ sessionId: session.id, messageId: message.id, digest: message.digest, expectedRevision: team.revision })} />
      </View>
    </View>)}
    <Modal title={t("releaseMessageTitle")} open={!!current} onOpenChange={next => { if (!next) setAsked(null); }}>
      <Modal.Content>
        <Note p={p}>{t("releaseMessageHint")}</Note>
        <Note p={p}>{t("releaseMessageEffect")}</Note>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: SPACE.sm, marginTop: SPACE.sm }}>
          <Action label={t("releaseMessage")} p={p} danger disabled={disabled || !current} onPress={confirm} />
          {navigation && current?.session.agentId && <Action label={t("openConversation")} p={p} onPress={() => open(current.session.agentId!)} />}
          <Action label={t("cancel")} p={p} quiet onPress={() => setAsked(null)} />
        </View>
      </Modal.Content>
    </Modal>
  </>;
}
