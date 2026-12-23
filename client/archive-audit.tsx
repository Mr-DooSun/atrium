import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { useHosts, useTranslation } from "@getpaseo/plugin/client";
import { Icon, Modal, useToast } from "@getpaseo/plugin/client/ui";
import type { z } from "zod";
import type { auditArchive } from "../shared/team/operations-rpc";
import type { Palette } from "./look";
import { RADIUS, SPACE, TYPE } from "./tokens";
import { sidebarText } from "./sidebar-strings";
import { sidebarHostName } from "./sidebar-visibility";
import { refreshSidebarDirectory } from "./sidebar-directory";
import { getReadyAtriumRoute } from "./team/host-routes";

type AuditResult = Extract<z.output<(typeof auditArchive)["output"]>, { status: "ready" }>;
type HostAudit =
  | { status: "checking" }
  | { status: "unavailable" }
  | { status: "failed" }
  | { status: "ready"; result: AuditResult };

type ReasonKey = "auditReasonDirty" | "auditReasonUnmerged" | "auditReasonPinned" | "auditReasonBusy" | "auditReasonInUse" |
  "auditReasonTeam" | "auditReasonUnknown" | "auditReasonFailed";

/** The words for why the sweep kept a workspace (server/team/workspace-sweep.ts SweepKeptReason). */
export function keptReasonKey(reason: string): ReasonKey {
  switch (reason) {
    case "dirty": return "auditReasonDirty";
    case "unmerged": return "auditReasonUnmerged";
    case "pinned": return "auditReasonPinned";
    case "busy": return "auditReasonBusy";
    case "in-use": return "auditReasonInUse";
    case "team-active": case "team-retained": return "auditReasonTeam";
    case "archive-failed": return "auditReasonFailed";
    default: return "auditReasonUnknown";
  }
}

/** What the repair would archive: open sessions a record ended and empty workspaces. */
export function repairable(result: AuditResult): number {
  return result.sessions.length + result.archivable.length;
}

/**
 * Compare, on every host, Atrium's team records with Paseo's sessions and the workspaces left
 * behind. Each host's own Atrium answers; a host whose Atrium is not reachable says so instead
 * of being guessed from this one.
 */
export function ArchiveAuditModal({ open, onClose, p }: { open: boolean; onClose(): void; p: Palette }) {
  const { t } = useTranslation(sidebarText);
  const hosts = useHosts();
  const toast = useToast();
  const online = hosts.filter(host => host.status === "online").map(host => host.serverId);
  const key = online.join("\u0000");
  const [audits, setAudits] = useState<Record<string, HostAudit>>({});
  const [fixing, setFixing] = useState<string | null>(null);
  const run = useRef(0);

  const check = useCallback(async (hostIds: readonly string[]) => {
    const attempt = ++run.current;
    setAudits(Object.fromEntries(hostIds.map(id => [id, { status: "checking" } as HostAudit])));
    await Promise.all(hostIds.map(async hostId => {
      const route = getReadyAtriumRoute(hostId);
      let next: HostAudit;
      if (!route) next = { status: "unavailable" };
      else {
        try {
          const result = await route.audit({ hostId });
          next = result.status === "ready" ? { status: "ready", result } : { status: "failed" };
        } catch { next = { status: "failed" }; }
      }
      if (run.current === attempt) setAudits(current => ({ ...current, [hostId]: next }));
    }));
  }, []);

  useEffect(() => {
    if (open) void check(key ? key.split("\u0000") : []);
    else run.current++;
  }, [open, key, check]);

  const repair = async (hostId: string) => {
    const route = getReadyAtriumRoute(hostId);
    if (!route || fixing) return;
    setFixing(hostId);
    try {
      const result = await route.repair({ hostId });
      if (result.status !== "ready") throw new Error();
      toast.show(t("auditFixed", {
        n: String(result.archivedSessions.length + result.archived.length),
        m: String(result.skippedSessions.length),
      }));
    } catch {
      toast.error(t("archiveFailed"));
    } finally {
      setFixing(null);
      refreshSidebarDirectory(hostId);
      void check(key ? key.split("\u0000") : []);
    }
  };

  const section = (title: string, rows: { key: string; label: string; detail?: string }[]) => rows.length ? (
    <View style={{ gap: 2 }}>
      <Text style={{ ...TYPE.meta, color: p.muted, fontWeight: "600" }}>{title}</Text>
      {rows.map(row => (
        <Text key={row.key} numberOfLines={2} style={{ ...TYPE.meta, color: p.foreground }}>
          {"• " + row.label + (row.detail ? " — " + row.detail : "")}
        </Text>
      ))}
    </View>
  ) : null;

  return (
    <Modal title={t("auditOpen")} icon={<Icon name="Archive" size={16} color={p.foreground} />}
      open={open} onOpenChange={next => { if (!next && !fixing) onClose(); }}>
      <Modal.Content>
        <Text style={{ ...TYPE.meta, color: p.muted, lineHeight: 18 }}>{t("auditIntro")}</Text>
        <ScrollView style={{ maxHeight: 420 }} contentContainerStyle={{ gap: SPACE.md }}>
          {online.map(hostId => {
            const audit = audits[hostId] ?? { status: "checking" };
            const name = sidebarHostName(hosts, hostId, t("unnamedHost"));
            const result = audit.status === "ready" ? audit.result : null;
            const count = result ? repairable(result) : 0;
            return (
              <View key={hostId} style={{ gap: SPACE.sm, padding: SPACE.md, borderRadius: RADIUS.md, borderWidth: 1, borderColor: p.guide }}>
                <View style={{ flexDirection: "row", alignItems: "center", gap: SPACE.sm }}>
                  <Icon name="Server" size={14} color={p.muted} />
                  <Text numberOfLines={1} style={{ ...TYPE.body, flex: 1, color: p.foreground, fontWeight: "600" }}>{name}</Text>
                  {count > 0 ? (
                    <Pressable accessibilityRole="button" accessibilityLabel={t("auditFix", { n: String(count) }) + " · " + name}
                      disabled={fixing !== null} onPress={() => void repair(hostId)}
                      style={({ pressed }) => ({ paddingHorizontal: 12, paddingVertical: 6, borderRadius: RADIUS.md,
                        backgroundColor: p.foreground, opacity: fixing !== null ? 0.6 : pressed ? 0.85 : 1 })}>
                      <Text style={{ ...TYPE.meta, color: p.background, fontWeight: "600" }}>
                        {fixing === hostId ? t("auditFixing") : t("auditFix", { n: String(count) })}
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
                {audit.status === "checking" ? <Text style={{ ...TYPE.meta, color: p.muted }}>{t("auditChecking")}</Text> : null}
                {audit.status === "unavailable" ? <Text style={{ ...TYPE.meta, color: p.muted }}>{t("auditUnavailable")}</Text> : null}
                {audit.status === "failed" ? <Text style={{ ...TYPE.meta, color: p.danger }}>{t("auditFailed")}</Text> : null}
                {result && count === 0 && !result.kept.length && !result.closing.length
                  ? <Text style={{ ...TYPE.meta, color: p.muted }}>{t("auditClean")}</Text> : null}
                {result ? section(t("auditSessions", { n: String(result.sessions.length) }), result.sessions.map(row => ({
                  key: row.agentId, label: row.title ?? t("auditUntitled"), detail: row.title === row.teamName ? undefined : row.teamName,
                }))) : null}
                {result ? section(t("auditArchivable", { n: String(result.archivable.length) }), result.archivable.map(row => ({
                  key: row.id, label: row.name ?? t("auditUntitled"),
                }))) : null}
                {result ? section(t("auditClosing", { n: String(result.closing.length) }), result.closing.map(row => ({
                  key: row.teamId, label: row.teamName,
                }))) : null}
                {result ? section(t("auditKept", { n: String(result.kept.length) }), result.kept.map(row => ({
                  key: row.id, label: row.name ?? t("auditUntitled"), detail: t(keptReasonKey(row.reason)),
                }))) : null}
              </View>
            );
          })}
        </ScrollView>
        <View style={{ flexDirection: "row", justifyContent: "flex-end", gap: SPACE.sm }}>
          <Pressable accessibilityRole="button" accessibilityLabel={t("auditRecheck")} disabled={fixing !== null}
            onPress={() => void check(online)}
            style={({ pressed }) => ({ paddingHorizontal: 16, paddingVertical: 8, borderRadius: RADIUS.md, borderWidth: 1,
              borderColor: p.guide, backgroundColor: pressed ? p.pressed : "transparent" })}>
            <Text style={{ ...TYPE.meta, color: p.foreground }}>{t("auditRecheck")}</Text>
          </Pressable>
        </View>
      </Modal.Content>
    </Modal>
  );
}
