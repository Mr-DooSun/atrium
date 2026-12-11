import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { getPaseoClient, useAgents, useTranslation } from "@getpaseo/plugin/client";
import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { Modal } from "@getpaseo/plugin/client/ui";
import type { TeamRecord } from "../../shared/team/model";
import type { Palette } from "../theme";
import { Action, Note, TeamCard, TeamSection } from "./controls";
import { teamSessions } from "./management-logic";
import { teamText } from "./strings";

type Handle = ReturnType<ReturnType<typeof getPaseoClient>["agents"]["ref"]>;
type Item = Awaited<ReturnType<Handle["backgroundWork"]["list"]>>[number];
type Scope = { hostId: string; teamId: string; projectId: string; sessionId: string; agentId: string; workspaceId: string };

function ownsAgent(agent: Awaited<ReturnType<Handle["refresh"]>>, scope: Scope): boolean {
  const snapshot = agent?.agent;
  if (!snapshot || snapshot.id !== scope.agentId || snapshot.workspaceId !== scope.workspaceId || snapshot.archivedAt) return false;
  const meta = snapshot.metadata?.["atrium.team.session"];
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return false;
  return meta.hostId === scope.hostId && meta.teamId === scope.teamId &&
    meta.projectId === scope.projectId && meta.sessionId === scope.sessionId;
}

/** Recheck provider identity and the exact background item after user confirmation.
 * Never stop a whole agent or OS process group to clean an individual background task. */
export async function stopConfirmedBackgroundWork(agent: Handle, scope: Scope, selected: Item, stillCurrent: () => boolean) {
  if (!selected.canStop || !stillCurrent() || !ownsAgent(await agent.refresh(), scope)) throw new Error("Background work unavailable");
  const live = await agent.backgroundWork.list();
  const match = live.find(item => item.id === selected.id && item.startedAt === selected.startedAt && item.stopToken === selected.stopToken
    && item.kind === selected.kind && item.command === selected.command);
  if (!match?.canStop || !stillCurrent()) throw new Error("Background work changed");
  await agent.backgroundWork.stop(match);
}

function AgentBackgroundWork({ scope, title, p, disabled }: { scope: Scope; title: string; p: Palette; disabled: boolean }) {
  const { t } = useTranslation(teamText);
  const [items, setItems] = useState<Item[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [confirm, setConfirm] = useState<Item | null>(null);
  const [busy, setBusy] = useState(false);
  const alive = useRef(false);
  const inFlight = useRef(false);
  const locked = useRef(disabled);
  locked.current = disabled;
  useEffect(() => {
    alive.current = true;
    setLoading(true);
    setFailed(false);
    let released = false;
    let unsubscribe: (() => void) | undefined;
    const fail = () => { if (!released) { setFailed(true); setLoading(false); } };
    try {
      const agent = getPaseoClient(scope.hostId).agents.ref(scope.agentId);
      unsubscribe = agent.backgroundWork.subscribe(next => {
        if (!released) { setItems(next); setFailed(false); setLoading(false); }
      }, { onError: fail });
    } catch { fail(); }
    return () => { alive.current = false; released = true; unsubscribe?.(); };
  }, [scope.hostId, scope.agentId, attempt]);

  const command = (item: Item) => item.command || item.description || item.kind;
  const confirmStop = async () => {
    if (!confirm || disabled || failed || inFlight.current) return;
    const selected = confirm;
    inFlight.current = true;
    setBusy(true);
    try {
      const agent = getPaseoClient(scope.hostId).agents.ref(scope.agentId);
      await stopConfirmedBackgroundWork(agent, scope, selected, () => alive.current && !locked.current);
      if (alive.current) {
        setItems(current => current.filter(item => item.id !== selected.id || item.startedAt !== selected.startedAt || item.stopToken !== selected.stopToken));
        setConfirm(null);
      }
    } catch {
      if (alive.current) { setFailed(true); setConfirm(null); }
    } finally {
      inFlight.current = false;
      if (alive.current) setBusy(false);
    }
  };
  return <View style={{ gap: 8 }}>
    <Text style={{ color: p.foreground, fontSize: 13, fontWeight: "600" }}>{title}</Text>
    {loading && <Note p={p}>{t("backgroundLoading")}</Note>}
    {failed && <View style={{ gap: 6 }}><Note error p={p}>{t("backgroundUnavailable")}</Note>
      <Action label={t("retry")} compact p={p} disabled={busy || disabled} onPress={() => setAttempt(n => n + 1)} /></View>}
    {!loading && !failed && items.length === 0 && <Note p={p}>{t("backgroundNone")}</Note>}
    {!failed && items.map(item => <View key={JSON.stringify([item.id, item.startedAt])} style={{ borderTopWidth: 1, borderTopColor: p.guide, paddingTop: 8, gap: 5 }}>
      <Text selectable style={{ color: p.foreground, fontSize: 13 }}>{command(item)}</Text>
      <Note p={p}>{item.startedAt ? new Date(item.startedAt).toLocaleString() : item.kind}</Note>
      {item.canStop && <Action label={t("backgroundStop")} compact danger p={p} disabled={disabled || busy} onPress={() => setConfirm(item)} />}
    </View>)}
    <Modal title={t("backgroundStop")} open={confirm !== null} onOpenChange={open => { if (!open && !inFlight.current) setConfirm(null); }}>
      <Modal.Content>
        {confirm && <Note p={p}>{command(confirm)}</Note>}
        <Note p={p}>{t("backgroundStopHint")}</Note>
        <Action label={t("backgroundStop")} p={p} danger disabled={disabled || busy || failed} onPress={() => void confirmStop()} />
        <Action label={t("cancel")} p={p} disabled={busy} onPress={() => setConfirm(null)} />
      </Modal.Content>
    </Modal>
  </View>;
}

const liveSessions = (team: TeamRecord) => teamSessions(team).filter(({ session }) =>
  session.agentId && session.workspaceId && !["archived", "removed", "cancelled", "missing"].includes(session.status));

const hasBackgroundWork = (team: TeamRecord, sessions: ReturnType<typeof liveSessions>) => (a: PluginAgentSnapshot) =>
  a.ref.hostId === team.hostId && (a.backgroundWork?.count ?? 0) > 0 &&
  sessions.some(({ session }) => session.agentId === a.id && session.workspaceId === a.workspaceId);

/** A separate notice: background processes can intentionally outlive an idle turn. */
export function TeamBackgroundWorkCount({ team, p }: { team: TeamRecord; p: Palette }) {
  const { t } = useTranslation(teamText);
  const groups = useAgents({ where: hasBackgroundWork(team, liveSessions(team)), groupBy: a => String(a.backgroundWork.count) });
  const count = groups.reduce((total, group) => total + Number(group.key) * group.items.length, 0);
  return count > 0 ? <Text style={{ color: p.warning, fontSize: 12 }}>{t("backgroundWork")} {count}</Text> : null;
}

/** The daemon's live count is the discovery source, not process-name guesses or team status. */
export function TeamBackgroundWork({ team, p, disabled }: { team: TeamRecord; p: Palette; disabled: boolean }) {
  const { t } = useTranslation(teamText);
  const sessions = liveSessions(team);
  const refs = useAgents({ where: hasBackgroundWork(team, sessions) });
  const targets = sessions.filter(({ session }) => refs.some(ref => ref.id === session.agentId && ref.hostId === team.hostId));
  if (!targets.length) return null;
  return <TeamSection title={t("backgroundWork")} p={p}>
    <TeamCard compact p={p}>
      <Note p={p}>{t("backgroundWorkHint")}</Note>
      {targets.map(entry => {
        const { session, kind } = entry;
        const title = session.launchTitle ?? (entry.kind === "member" ? team.composition.roles.find(role => role.id === entry.session.roleId)?.name ?? t("role")
          : t(kind === "leader" ? "leader" : kind === "planner" ? "planner" : "previousLeader"));
        const scope: Scope = { hostId: team.hostId, projectId: team.projectId, teamId: team.id, sessionId: session.id, agentId: session.agentId!, workspaceId: session.workspaceId! };
        return <AgentBackgroundWork key={JSON.stringify(scope)} scope={scope} title={title} disabled={disabled} p={p} />;
      })}
    </TeamCard>
  </TeamSection>;
}
