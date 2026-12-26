import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { getPaseoClient, useAgents, useTranslation } from "@getpaseo/plugin/client";
import type { PluginAgentSnapshot } from "@getpaseo/plugin";
import { Icon, Modal, ScrollView } from "@getpaseo/plugin/client/ui";
import { useHoldScreen, useScreenState } from "../screen-stack";
import { autoWorkKey, type AutoAgent, type AutoTeam } from "./auto-team-logic";
import type { TeamRecord } from "../../shared/team/model";
import type { Palette } from "../theme";
import { DISABLED_OPACITY, RADIUS, SPACE, TOUCH_TARGET, TYPE } from "../tokens";
import {
  backgroundCommand, backgroundElapsed, backgroundItemKey, canStopBackgroundItem, shownBackgroundCount, summarizeBackgroundCommand,
  summarizeBackgroundWork, takeBackgroundRows, type BackgroundAgent, type BackgroundFilter,
  type BackgroundItem, type BackgroundScope, type BackgroundSession, type PaseoBackgroundItem,
} from "./background-work-logic";
import { Action, Note, TeamCard } from "./controls";
import { teamSessions } from "./management-logic";
import { useTeamTouch } from "./menu";
import { teamText } from "./strings";

const PAGE_SIZE = 10;
const workStatus = { shell: "backgroundRunning", monitor: "backgroundMonitor" } as const;
const elapsedText = {
  seconds: "backgroundSeconds", minutes: "backgroundMinutes", hours: "backgroundHours", days: "backgroundDays",
} as const;

function ownsAgent(agent: Awaited<ReturnType<BackgroundAgent["refresh"]>>, scope: BackgroundScope): boolean {
  const snapshot = agent?.agent;
  if (!snapshot || snapshot.id !== scope.agentId || snapshot.workspaceId !== scope.workspaceId || snapshot.archivedAt) return false;
  const meta = snapshot.metadata?.["atrium.team.session"];
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return false;
  return meta.hostId === scope.hostId && meta.teamId === scope.teamId &&
    meta.projectId === scope.projectId && meta.sessionId === scope.sessionId;
}

/** Recheck provider identity and the exact background item after user confirmation. */
export async function stopConfirmedBackgroundWork(agent: BackgroundAgent, scope: BackgroundScope, selected: PaseoBackgroundItem, stillCurrent: () => boolean) {
  if (!canStopBackgroundItem(selected) || !stillCurrent() || !ownsAgent(await agent.refresh(), scope) || !stillCurrent()) {
    throw new Error("Background work unavailable");
  }
  const live = await agent.backgroundWork.list();
  const selectedKey = backgroundItemKey(selected);
  const match = live.find(item => backgroundItemKey(item) === selectedKey);
  if (!match || !canStopBackgroundItem(match) || !stillCurrent()) throw new Error("Background work changed");
  await agent.backgroundWork.stop(match);
}

type Snapshot = { items: PaseoBackgroundItem[] } | { failed: true };
type UpdateSnapshot = (key: string, snapshot?: Snapshot) => void;

/** Each session keeps its own subscription when other sessions come or go. */
function BackgroundSubscription({ session, attempt, update }: {
  session: BackgroundSession; attempt: number; update: UpdateSnapshot;
}) {
  const { key, scope: { hostId, agentId } } = session;
  useEffect(() => {
    let active = true;
    let unsubscribe: (() => void) | undefined;
    const fail = () => { if (active) update(key, { failed: true }); };
    try {
      unsubscribe = getPaseoClient(hostId).agents.ref(agentId).backgroundWork.subscribe(items => {
        if (active) update(key, { items });
      }, { onError: fail });
    } catch { fail(); }
    return () => {
      active = false;
      unsubscribe?.();
      update(key);
    };
  }, [key, hostId, agentId, attempt, update]);
  return null;
}

function BackgroundWorkRow({ rowKey, item, now, p, selected, locked, onSelect }: {
  rowKey: string; item: BackgroundItem; now: number; p: Palette; selected: boolean; locked: boolean; onSelect?: () => void;
}) {
  const { t } = useTranslation(teamText);
  const [expanded, setExpanded] = useScreenState(`background:row:${rowKey}`, false);
  const status = t(workStatus[item.kind]);
  const command = backgroundCommand(item, status);
  const summary = summarizeBackgroundCommand(command);
  const elapsed = backgroundElapsed(item, now);
  const age = elapsed ? t(elapsedText[elapsed.unit], { count: elapsed.count }) : "—";
  return <View style={{ borderTopWidth: 1, borderTopColor: p.guide, minWidth: 0 }}>
    <View style={{ flexDirection: "row", alignItems: "center", minWidth: 0 }}>
      {onSelect && canStopBackgroundItem(item) && <Pressable accessibilityRole="checkbox" accessibilityLabel={t("backgroundSelect", { task: summary })}
        accessibilityState={{ checked: selected, disabled: locked }} disabled={locked} onPress={onSelect}
        style={({ pressed }) => ({
          width: TOUCH_TARGET, height: TOUCH_TARGET, alignItems: "center", justifyContent: "center",
          borderRadius: RADIUS.sm, opacity: locked ? DISABLED_OPACITY : 1, backgroundColor: pressed ? p.pressed : "transparent",
        })}>
        <Icon name={selected ? "SquareCheck" : "Square"} size={16} color={selected ? p.running : p.muted} />
      </Pressable>}
      <Pressable accessibilityRole="button" accessibilityState={{ expanded }} aria-expanded={expanded}
        accessibilityLabel={t("backgroundTaskDetails", { task: summary, status, age })} onPress={() => setExpanded(open => !open)}
        style={({ pressed }) => ({
          flex: 1, minWidth: 0, minHeight: TOUCH_TARGET, flexDirection: "row", alignItems: "center",
          gap: SPACE.sm, paddingHorizontal: SPACE.xs, borderRadius: RADIUS.sm, backgroundColor: pressed ? p.pressed : "transparent",
        })}>
        <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: p.foreground, ...TYPE.body }}>{summary}</Text>
        <Text style={{ color: p.muted, ...TYPE.meta }}>{age}</Text>
        <Text style={{ color: p.foreground, ...TYPE.meta }}>{status}</Text>
        <Icon name={expanded ? "ChevronUp" : "ChevronDown"} size={14} color={p.muted} />
      </Pressable>
    </View>
    {expanded && <Text selectable style={{ color: p.foreground, ...TYPE.body, margin: SPACE.sm, minWidth: 0 }}>{command}</Text>}
  </View>;
}

type StopTarget = { key: string; session: BackgroundSession; item: BackgroundItem };
const stopKey = (sessionKey: string, itemKey: string) => JSON.stringify([sessionKey, itemKey]);

function BackgroundWorkList({ targets, p, disabled }: { targets: BackgroundSession[]; p: Palette; disabled: boolean }) {
  const { t } = useTranslation(teamText);
  const sheet = useTeamTouch();
  const [snapshots, setSnapshots] = useState(() => new Map<string, Snapshot>());
  const [attempts, setAttempts] = useState(() => new Map<string, number>());
  const [expanded, setExpanded] = useScreenState("background:open", false);
  const [focused, setFocused] = useState(false);
  const [filter, setFilter] = useScreenState<BackgroundFilter>("background:filter", "all");
  const [limit, setLimit] = useScreenState("background:limit", PAGE_SIZE);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [confirmation, setConfirmation] = useState<StopTarget[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useScreenState<{ stopped: number; skipped: number } | null>("background:result", null);
  const [now, setNow] = useState(Date.now);
  useHoldScreen(busy || confirmation !== null || selected.size > 0);
  const alive = useRef(false);
  const inFlight = useRef(false);
  const interrupted = useRef(disabled);
  if (disabled) interrupted.current = true;

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const updateSnapshot = useCallback<UpdateSnapshot>((key, snapshot) => {
    setSnapshots(current => {
      const next = new Map(current);
      if (snapshot) next.set(key, snapshot);
      else next.delete(key);
      return next;
    });
  }, []);

  const sessionItems = useMemo(() => targets.flatMap(target => {
    const snapshot = snapshots.get(target.key);
    return snapshot && "items" in snapshot ? [{ ...target, items: snapshot.items }] : [];
  }), [targets, snapshots]);
  const { summary, groups } = useMemo(() => summarizeBackgroundWork(sessionItems, "all"), [sessionItems]);

  const showList = expanded && summary !== null;
  useEffect(() => {
    if (!showList) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [showList]);

  const available = useMemo(() => new Map<string, StopTarget>(groups.flatMap(group => group.rows
    .filter(({ item }) => "teamId" in group.scope && canStopBackgroundItem(item))
    .map(({ key, item }) => {
      const id = stopKey(group.key, key);
      return [id, { key: id, session: group, item }];
    }))), [groups]);
  const currentAvailability = useRef(available);
  currentAvailability.current = available;
  useEffect(() => {
    setSelected(current => {
      const valid = new Set([...current].filter(key => available.has(key)));
      return valid.size === current.size ? current : valid;
    });
  }, [available]);
  const selectedTargets = [...available.values()].filter(({ key }) => selected.has(key));

  const confirmStop = async () => {
    if (!confirmation?.length || disabled || inFlight.current) return;
    inFlight.current = true;
    interrupted.current = false;
    setBusy(true);
    setResult(null);
    let stopped = 0;
    try {
      for (const target of confirmation) {
        if (!alive.current || interrupted.current) break;
        if (!currentAvailability.current.has(target.key)) continue;
        const { scope } = target.session;
        if (!("teamId" in scope)) continue;
        try {
          const agent = getPaseoClient(scope.hostId).agents.ref(scope.agentId);
          await stopConfirmedBackgroundWork(agent, scope, target.item,
            () => alive.current && !interrupted.current && currentAvailability.current.has(target.key));
          stopped++;
          updateSnapshotAfterStop(target);
        } catch {
          // Keep unconfirmed items visible so the user can try again.
        }
      }
    } finally {
      inFlight.current = false;
      if (alive.current) {
        setSelected(new Set());
        setResult({ stopped, skipped: confirmation.length - stopped });
        setConfirmation(null);
        setBusy(false);
      }
    }
  };

  function updateSnapshotAfterStop(target: StopTarget) {
    if (!alive.current) return;
    const sessionKey = target.session.key;
    setSnapshots(current => {
      const snapshot = current.get(sessionKey);
      if (!snapshot || !("items" in snapshot)) return current;
      const items = snapshot.items.filter(item => stopKey(sessionKey, backgroundItemKey(item)) !== target.key);
      return new Map(current).set(sessionKey, { items });
    });
  }

  const loading = targets.some(target => !snapshots.has(target.key));
  const failures = targets.filter(target => {
    const snapshot = snapshots.get(target.key);
    return snapshot && "failed" in snapshot;
  });
  const failed = failures.length > 0;
  const retryFailed = () => setAttempts(current => {
    const next = new Map(current);
    for (const { key } of failures) next.set(key, (current.get(key) ?? 0) + 1);
    return next;
  });
  const filtered = useMemo(() => showList ? filter === "all" ? groups : summarizeBackgroundWork(sessionItems, filter).groups : [],
    [showList, filter, groups, sessionItems]);
  const filteredCount = (filter === "all" ? summary?.total : summary?.[filter]) ?? 0;
  const visible = takeBackgroundRows(filtered, limit);
  const stopLabel = t("backgroundStopSelected", { count: selectedTargets.length });
  const summaryLabel = summary && t("backgroundWorkSummary", { running: summary.shell, monitors: summary.monitor });
  const resultLine = result && <Text accessibilityLiveRegion="polite" style={{ color: p.muted, ...TYPE.meta }}>
    {t("backgroundStopResult", result)}
  </Text>;

  return <>
    {targets.map(session => <BackgroundSubscription key={session.key}
      attempt={attempts.get(session.key) ?? 0} session={session} update={updateSnapshot} />)}
    {(summaryLabel || loading || failed || resultLine) && <View style={{ gap: SPACE.sm, minWidth: 0 }}>
      {summaryLabel && <Pressable accessibilityRole="button" accessibilityLabel={summaryLabel} accessibilityState={{ expanded }} aria-expanded={expanded}
        onPress={() => setExpanded(open => !open)} onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
        style={({ pressed }) => ({
          minHeight: TOUCH_TARGET, minWidth: 0, flexDirection: "row", alignItems: "center", gap: SPACE.sm,
          paddingHorizontal: SPACE.sm, borderWidth: 1, borderColor: focused ? p.running : p.guide, borderRadius: RADIUS.md,
          backgroundColor: pressed ? p.pressed : "transparent",
        })}>
        <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, color: p.foreground, ...TYPE.control }}>{summaryLabel}</Text>
        <Icon name={expanded ? "ChevronUp" : "ChevronDown"} size={16} color={p.muted} />
      </Pressable>}
      {(loading || failed) && <View style={{ gap: SPACE.xs }}>
        {loading && <Note p={p}>{t("backgroundLoading")}</Note>}
        {failed && <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.sm }}>
          <Note error p={p}>{t("backgroundUnavailable")}</Note>
          <Action label={t("retry")} p={p} disabled={busy} onPress={retryFailed} />
        </View>}
        {summary && <Note p={p}>{t("backgroundPartialCount")}</Note>}
      </View>}
      {!showList && resultLine}
      {showList && <TeamCard compact p={p}>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: SPACE.xs }}>
          {(["all", "shell", "monitor"] as const).map(kind => <Pressable key={kind}
            accessibilityRole="button" accessibilityState={{ selected: filter === kind }} aria-pressed={filter === kind}
            onPress={() => { setFilter(kind); setLimit(PAGE_SIZE); }}
            style={({ pressed }) => ({
              minHeight: sheet ? TOUCH_TARGET : 36, justifyContent: "center", paddingHorizontal: SPACE.sm, borderRadius: RADIUS.sm,
              backgroundColor: filter === kind || pressed ? p.pressed : "transparent",
            })}>
            <Text style={{ color: filter === kind ? p.foreground : p.muted, ...TYPE.control }}>
              {t(kind === "all" ? "backgroundAll" : workStatus[kind])}
            </Text>
          </Pressable>)}
        </View>
        {selectedTargets.length > 0 && <Action label={stopLabel} p={p} danger disabled={disabled || busy}
          onPress={() => setConfirmation(selectedTargets)} />}
        {resultLine}
        {filteredCount === 0 && <Note p={p}>{t("backgroundNoneInFilter")}</Note>}
        {visible.map(group => <View key={group.key} style={{ minWidth: 0 }}>
          <Text accessibilityRole="header" numberOfLines={1} ellipsizeMode="tail"
            style={{ color: p.foreground, ...TYPE.control, paddingVertical: SPACE.xs, minWidth: 0 }}>{group.title}</Text>
          {group.rows.map(({ key, item }) => {
            const id = stopKey(group.key, key);
            return <BackgroundWorkRow key={key} rowKey={id} item={item} now={now} p={p} selected={selected.has(id)} locked={disabled || busy}
              onSelect={!("teamId" in group.scope) ? undefined : () => setSelected(current => {
                const next = new Set(current);
                if (next.has(id)) next.delete(id);
                else if (currentAvailability.current.has(id)) next.add(id);
                return next;
              })} />;
          })}
        </View>)}
        {filteredCount > limit && <Action label={t("backgroundShowMore", { count: Math.min(PAGE_SIZE, filteredCount - limit) })}
          p={p} quiet onPress={() => setLimit(current => current + PAGE_SIZE)} />}
      </TeamCard>}
    </View>}
    {confirmation && <Modal title={t("backgroundStopSelected", { count: confirmation.length })} open
      onOpenChange={open => { if (!open && !inFlight.current) setConfirmation(null); }}>
      <Modal.Content scrollable={false}>
        <ScrollView style={{ flexShrink: 1, minHeight: 0 }} contentContainerStyle={{ gap: SPACE.sm }}>
          <Note p={p}>{t("backgroundBulkStopHint")}</Note>
          {confirmation.map(({ session, item, key }) => <View key={key} style={{ minWidth: 0, gap: SPACE.xxs }}>
            <Text style={{ color: p.muted, ...TYPE.meta }}>{session.title}</Text>
            <Text selectable style={{ color: p.foreground, ...TYPE.body }}>{backgroundCommand(item, t(workStatus[item.kind]))}</Text>
          </View>)}
        </ScrollView>
        <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: SPACE.sm }}>
          <Action label={t("cancel")} p={p} quiet disabled={busy} onPress={() => setConfirmation(null)} />
          <Action label={t("backgroundStopSelected", { count: confirmation.length })} p={p} danger
            disabled={disabled || busy} onPress={() => void confirmStop()} />
        </View>
      </Modal.Content>
    </Modal>}
  </>;
}

const liveSessions = (team: TeamRecord) => teamSessions(team).filter(({ session }) =>
  session.agentId && session.workspaceId && !["archived", "removed", "cancelled", "missing"].includes(session.status));

const hasBackgroundWork = (team: TeamRecord, sessions: ReturnType<typeof liveSessions>) => (a: PluginAgentSnapshot) =>
  a.ref.hostId === team.hostId && (a.backgroundWork?.count ?? 0) > 0 &&
  sessions.some(({ session }) => session.agentId === a.id && session.workspaceId === a.workspaceId);

const agentWorkspaceKey = (agentId: string, workspaceId: string) => JSON.stringify([agentId, workspaceId]);

type PaseoClient = ReturnType<typeof getPaseoClient>;
type CountList = { client: PaseoClient | null; failed: boolean; stop(): void };

function clientOf(key: string): PaseoClient | null {
  try { return getPaseoClient((JSON.parse(key) as [string, string])[0]); }
  catch { return null; } // The host is disconnected.
}

/** One session's background list. A function of its own, not a loop body: the phone runs a loop's
 * `const`s as one variable, so these callbacks must not close over the loop's binding. */
function openCountList(key: string, report: (key: string, count?: number) => void): CountList {
  const [, agentId] = JSON.parse(key) as [string, string];
  let active = true;
  let unsubscribe: (() => void) | undefined;
  const list: CountList = { client: clientOf(key), failed: false, stop() { active = false; unsubscribe?.(); } };
  const answer = (count?: number) => {
    if (!active) return;
    list.failed = count === undefined;
    report(key, count);
  };
  if (!list.client) answer();
  else try {
    unsubscribe = list.client.agents.ref(agentId).backgroundWork.subscribe(items => answer(shownBackgroundCount(items)),
      { onError: () => answer() });
  } catch { answer(); }
  return list;
}

/** Background processes can intentionally outlive an idle turn. */
/** Shells and monitors per session (keyed by `autoWorkKey`), from the same background list the
 * screens show. Only sessions whose snapshot already counts background work are asked, so most
 * sessions open no list at all. A session missing from the map has not answered (or failed). */
export function useShownBackgroundCounts(sessions: readonly Pick<AutoAgent, "hostId" | "id">[]): ReadonlyMap<string, number> {
  const keys = [...new Set(sessions.map(autoWorkKey))].sort();
  const joined = JSON.stringify(keys);
  const [counts, setCounts] = useState<ReadonlyMap<string, number>>(() => new Map());
  const [lists] = useState(() => new Map<string, CountList>());
  useEffect(() => {
    const wanted = new Set(JSON.parse(joined) as string[]);
    const report = (key: string, count?: number) => setCounts(previous => {
      if (previous.get(key) === count) return previous;
      const next = new Map(previous);
      if (count === undefined) next.delete(key); else next.set(key, count);
      return next;
    });
    // Keep the last answer of a session still asked; drop the others.
    setCounts(previous => [...previous.keys()].every(key => wanted.has(key))
      ? previous : new Map([...previous].filter(([key]) => wanted.has(key))));
    // A session that comes or goes opens or closes only its own list.
    for (const [key, list] of lists) if (!wanted.has(key)) { list.stop(); lists.delete(key); }
    for (const key of wanted) {
      const list = lists.get(key);
      // An open list follows its host's reconnects by itself. Open it again if it failed, or if
      // its host has a new client (null: disconnected now, so there is nothing newer to use).
      if (list && !list.failed && [null, list.client].includes(clientOf(key))) continue;
      list?.stop();
      lists.set(key, openCountList(key, report));
    }
  }, [joined, lists]);
  useEffect(() => () => {
    for (const list of lists.values()) list.stop();
    lists.clear();
  }, [lists]);
  return counts;
}

export function TeamBackgroundWorkCount({ team, p }: { team: TeamRecord; p: Palette }) {
  const { t } = useTranslation(teamText);
  const groups = useAgents({ where: hasBackgroundWork(team, liveSessions(team)), groupBy: a => String(a.backgroundWork.count) });
  const count = groups.reduce((total, group) => total + Number(group.key) * group.items.length, 0);
  return count > 0 ? <Text style={{ color: p.warning, ...TYPE.meta }}>{t("backgroundWork")} {count}</Text> : null;
}

function useSessionTitles(eligible: BackgroundSession[]) {
  const { t } = useTranslation(teamText);
  const titles = new Map<string, number>();
  const counts = new Map<string, number>();
  for (const { title } of eligible) counts.set(title, (counts.get(title) ?? 0) + 1);
  return eligible.map(session => {
    if (counts.get(session.title) === 1) return session;
    const count = (titles.get(session.title) ?? 0) + 1;
    titles.set(session.title, count);
    return { ...session, title: t("backgroundSessionNumber", { title: session.title, count }) };
  });
}

export function AutoBackgroundWork({ team, p }: { team: AutoTeam; p: Palette }) {
  const { t } = useTranslation(teamText);
  const sessions = [team.leader, ...team.members];
  const targets = useSessionTitles(sessions.filter(session => session.backgroundCount > 0).map(session => {
    const scope = { hostId: session.hostId, agentId: session.id, workspaceId: session.workspaceId };
    return { key: JSON.stringify(scope), scope, title: session.title || session.role || t("archiveUntitledSession") };
  }));
  return targets.length ? <BackgroundWorkList key={team.id} targets={targets} p={p} disabled /> : null;
}

export function TeamBackgroundWork({ team, p, disabled }: { team: TeamRecord; p: Palette; disabled: boolean }) {
  const { t } = useTranslation(teamText);
  const sessions = liveSessions(team);
  const agents = useAgents({
    where: hasBackgroundWork(team, sessions),
    groupBy: agent => agentWorkspaceKey(agent.id, agent.workspaceId),
  });
  const discovered = new Set(agents.map(group => group.key));
  const eligible = sessions.flatMap(({ session, kind }) => {
    const { agentId, workspaceId } = session;
    if (!agentId || !workspaceId) return [];
    const title = session.launchTitle ?? (kind === "member"
      ? team.composition.roles.find(role => role.id === session.roleId)?.name ?? t("role")
      : t(kind === "leader" ? "leader" : kind === "planner" ? "planner" : "previousLeader"));
    const scope = { hostId: team.hostId, projectId: team.projectId, teamId: team.id, sessionId: session.id, agentId, workspaceId };
    return [{ key: JSON.stringify(scope), scope, title }];
  });
  const targets = useSessionTitles(eligible).filter(({ scope }) => discovered.has(agentWorkspaceKey(scope.agentId, scope.workspaceId)));
  return <BackgroundWorkList key={JSON.stringify([team.hostId, team.projectId, team.id])} targets={targets} p={p} disabled={disabled} />;
}
