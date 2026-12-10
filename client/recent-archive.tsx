// "Recently archived" at the bottom of the sidebar. In Paseo, closing an agent's tab (Cmd+W
// included) archives the agent and stops it, with no undo. This section lists the last few
// archived sessions with a Restore button, so a tab closed by mistake is one press away.
import { useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { getPaseoClient, useAgents, useHosts, useRpc, useTranslation, type PluginSidebarViewProps } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { ROW, type Palette } from "./look";
import { previewTeamArchive } from "../shared/team/archive-rpc";
import { useOwnHost } from "./own-host";
import { teamText } from "./team/strings";
import type { TeamRecord } from "../shared/team/model";
import { sidebarText } from "./sidebar-strings";
import { restoreArchivedSession, TeamRestoreUnavailable, WorkspaceRestoreRequired } from "./restore-archive";
import {
  archivedAge,
  isJustArchived,
  recentArchived,
  type ArchivedCandidate,
  type RecentArchived,
} from "./recent-archive-logic";

/** How many archived agents each host is asked for; the newest are among them. */
const FETCH_LIMIT = 50;
const TICK_MS = 30_000;

type Candidates = ReadonlyMap<string, ReadonlyMap<string, ArchivedCandidate>>;

/**
 * The archived agents of every online host, newest first, kept live. Paseo's sidebar state leaves
 * archived agents out, so this asks each host's agent directory with `includeArchived`.
 */
function useArchivedCandidates(): { candidates: Candidates; forget(hostId: string, id: string): void } {
  const hosts = useHosts();
  const onlineHosts = JSON.stringify(hosts.filter((h) => h.status === "online").map((h) => h.serverId).sort());
  const [candidates, setCandidates] = useState<Candidates>(new Map());

  useEffect(() => {
    const lifetime = new AbortController();
    setCandidates(new Map());
    for (const hostId of JSON.parse(onlineHosts) as string[]) {
      const publish = (change: (previous: ReadonlyMap<string, ArchivedCandidate>) => ReadonlyMap<string, ArchivedCandidate>) => {
        if (lifetime.signal.aborted) return;
        setCandidates((current) => {
          const previous = current.get(hostId) ?? new Map<string, ArchivedCandidate>();
          const next = change(previous);
          if (next === previous) return current;
          const result = new Map(current);
          result.set(hostId, next);
          return result;
        });
      };
      const toCandidate = (agent: {
        id: string;
        title: string | null;
        archivedAt?: string | null;
        labels?: Record<string, string>;
        metadata?: unknown;
        background?: boolean;
        internal?: boolean;
      }): ArchivedCandidate => ({
        hostId,
        id: agent.id,
        title: agent.title,
        archivedAt: agent.archivedAt,
        labels: agent.labels,
        metadata: agent.metadata,
        background: agent.background,
        internal: agent.internal,
      });

      async function observe() {
        const { subscription } = await getPaseoClient(hostId).agents.list({
          filter: { statuses: ["closed"], includeArchived: true },
          sort: [{ key: "updated_at", direction: "desc" }],
          page: { limit: FETCH_LIMIT },
          subscribe: {},
          signal: lifetime.signal,
        });
        if (lifetime.signal.aborted) {
          await subscription.release();
          return;
        }
        subscription.subscribe({
          snapshot({ entries }) {
            const next = new Map<string, ArchivedCandidate>();
            for (const { agent } of entries) if (agent.archivedAt) next.set(agent.id, toCandidate(agent));
            publish(() => next);
          },
          update(message) {
            if (message.type !== "agent_update") return;
            const update = message.payload;
            publish((previous) => {
              if (update.kind === "remove" || !update.agent.archivedAt) {
                const id = update.kind === "remove" ? update.agentId : update.agent.id;
                if (!previous.has(id)) return previous;
                const next = new Map(previous);
                next.delete(id);
                return next;
              }
              const next = new Map(previous);
              next.set(update.agent.id, toCandidate(update.agent));
              return next;
            });
          },
          error() {
            publish(() => new Map());
          },
        });
      }
      void observe().catch(() => publish(() => new Map()));
    }
    return () => lifetime.abort();
  }, [onlineHosts]);

  const forget = (hostId: string, id: string) =>
    setCandidates((current) => {
      const byId = current.get(hostId);
      if (!byId?.has(id)) return current;
      const next = new Map(byId);
      next.delete(id);
      const result = new Map(current);
      result.set(hostId, next);
      return result;
    });
  return { candidates, forget };
}

/** The current time, moved on every `TICK_MS` so ages and the 24-hour window stay current. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export function RecentlyArchived({ view, p, teams = [] }: { view: PluginSidebarViewProps; p: Palette; teams?: readonly TeamRecord[] }) {
  const { t } = useTranslation(sidebarText);
  const hosts = useHosts();
  const { candidates, forget } = useArchivedCandidates();
  const now = useNow();
  const items = useMemo(() => {
    const all: ArchivedCandidate[] = [];
    for (const byId of candidates.values()) all.push(...byId.values());
    const owned = new Set(teams.flatMap(team => [team.leader, team.planner, ...team.previousLeaders, ...team.members].flatMap(session =>
      session?.agentId ? [JSON.stringify([team.hostId, session.agentId])] : [])));
    return recentArchived(all.filter(agent => !owned.has(JSON.stringify([agent.hostId, agent.id]))), now);
  }, [candidates, now, teams]);
  const [open, setOpen] = useState(false);
  // A session archived a moment ago was most likely a tab closed by mistake: show it unasked.
  const newest = items[0];
  const shownFor = useRef<string | null>(null);
  useEffect(() => {
    if (!newest || !isJustArchived(newest.archivedAt, Date.now())) return;
    const mark = `${newest.hostId}\u0000${newest.id}\u0000${newest.archivedAt}`;
    if (shownFor.current === mark) return;
    shownFor.current = mark;
    setOpen(true);
  }, [newest]);

  // After a restore the session opens once Paseo lists it again.
  const [opening, setOpening] = useState<{ hostId: string; id: string } | null>(null);
  const restored = useAgents({ where: (a) => opening !== null && a.hostId === opening.hostId && a.id === opening.id });
  useEffect(() => {
    const ref = restored[0];
    if (!opening || !ref) return;
    setOpening(null);
    view.navigation.openAgent(ref);
  }, [restored, opening, view.navigation]);

  if (items.length === 0) return null;
  const fresh = newest ? isJustArchived(newest.archivedAt, now) : false;
  return (
    <View style={{ marginTop: 8 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={t("recentlyArchived", { n: items.length })}
        onPress={() => setOpen((v) => !v)}
        style={({ pressed }) => ({
          minHeight: ROW.minHeight,
          paddingVertical: ROW.paddingVertical,
          paddingHorizontal: 8,
          borderRadius: 8,
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          backgroundColor: pressed ? p.pressed : "transparent",
        })}
      >
        <Icon name={open ? "ChevronDown" : "ChevronRight"} size={14} color={p.muted} />
        <Icon name="Archive" size={13} color={fresh ? p.warning : p.muted} />
        <Text numberOfLines={1} style={{ flex: 1, color: p.muted, fontSize: 13, textAlign: "left" }}>
          {t("recentlyArchived", { n: items.length })}
        </Text>
      </Pressable>
      {open
        ? items.map((item) => (
            <ArchivedRow
              key={`${item.hostId}\u0000${item.id}`}
              item={item}
              now={now}
              host={hosts.length > 1 ? hosts.find((h) => h.serverId === item.hostId)?.label || item.hostId : null}
              p={p}
              onRestored={() => {
                forget(item.hostId, item.id);
                setOpening({ hostId: item.hostId, id: item.id });
              }}
            />
          ))
        : null}
    </View>
  );
}

function ArchivedRow({
  item,
  now,
  host,
  p,
  onRestored,
}: {
  item: RecentArchived;
  now: number;
  host: string | null;
  p: Palette;
  onRestored(): void;
}) {
  const { t } = useTranslation(sidebarText);
  const toast = useToast();
  const { t: tt } = useTranslation(teamText);
  const ownHost = useOwnHost();
  const preview = useRpc(previewTeamArchive);
  const [pending, setPending] = useState(false);
  const age = archivedAge(item.archivedAt, now);
  const fresh = isJustArchived(item.archivedAt, now);
  const title = item.title?.trim() || t("archivedUntitled");
  const restore = async () => {
    if (pending) return;
    setPending(true);
    try {
      if (!ownHost) throw new Error("unavailable");
      if (ownHost === item.hostId) {
        const result = await preview({ hostId: item.hostId, kind: "agent", id: item.id });
        if (result.status !== "ready") throw new Error("unavailable");
        if (result.plan.kind !== "ordinary" || result.plan.blockedReason === "historical-session") throw new TeamRestoreUnavailable();
        if (result.plan.blockedReason) throw new Error("unavailable");
      }
    } catch (error) {
      toast.error(error instanceof TeamRestoreUnavailable ? tt("restoreTeamUnavailable") : t("restoreFailed")); setPending(false); return;
    }
    restoreArchivedSession(getPaseoClient(item.hostId), item.id, ownHost !== item.hostId)
      .then(() => {
        toast.show(t("restoreDone", { name: title }));
        onRestored();
      })
      .catch((error: unknown) => toast.error(error instanceof TeamRestoreUnavailable ? tt("restoreTeamUnavailable") : t(error instanceof WorkspaceRestoreRequired ? "restoreWorkspaceRequired" : "restoreFailed")))
      .finally(() => setPending(false));
  };
  return (
    <View style={{ minHeight: ROW.minHeight, flexDirection: "row", alignItems: "center", gap: 8, paddingLeft: 30, paddingRight: 4 }}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ color: fresh ? p.foreground : p.muted, fontSize: 13, textAlign: "left" }}>
          {title}
        </Text>
        <Text numberOfLines={1} style={{ color: fresh ? p.warning : p.muted, fontSize: 11, textAlign: "left" }}>
          {"n" in age ? t(age.key, { n: age.n }) : t(age.key)}
          {host ? ` · ${host}` : ""}
        </Text>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("restoreSession", { name: title })}
        disabled={pending}
        onPress={restore}
        hitSlop={4}
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "center",
          gap: 4,
          paddingHorizontal: 8,
          paddingVertical: 3,
          borderRadius: 6,
          backgroundColor: pressed ? p.pressed : p.hover,
          opacity: pending ? 0.6 : 1,
        })}
      >
        <Icon name="ArchiveRestore" size={12} color={p.foreground} />
        <Text style={{ color: p.foreground, fontSize: 12 }}>{pending ? t("restoring") : t("restore")}</Text>
      </Pressable>
    </View>
  );
}
