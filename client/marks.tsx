// Row marks shared by the tree and the free chat section.
import type { ReactNode } from "react";
import { Animated, Text, View } from "react-native";
import type { PluginAgentSnapshot, PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import { useTranslation } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { WorktreeInfo } from "../shared/project-rpc";
import type { HostAttention } from "./host-attention";
import { SPACE, RADIUS, TYPE } from "./tokens";
import { ROW, TITLE_LINE, backgroundColor, showsFolderChip, worktreeColor, type Bucket, type Palette, type WorktreeBadgeSpec } from "./look";
import { providerMark } from "./provider-icons";
import { sidebarText } from "./sidebar-strings";
import { useSpin } from "./motion";
import { backgroundCount } from "./subagent-rows-logic";
import { useMotionAllowed } from "./reduced-motion";

// ── Status mark: same geometry as Paseo's own sidebar ──────────────────

const RING = { width: 12, height: 12, borderRadius: 6, borderWidth: 1.5 } as const;
const CORE = { width: 6, height: 6, borderRadius: 3 } as const;

/** Running: a dot with a quarter arc turning on a faint track, one turn per 900ms. With reduce
 * motion, or while the screen is hidden, the arc stands still (the same shape still reads as running). */
export function StatusRing({ color }: { color: string }) {
  const { ref, transform } = useSpin(useMotionAllowed(), 900);
  return (
    <View style={{ width: 14, height: 14, alignItems: "center", justifyContent: "center" }}>
      <View style={{ ...RING, position: "absolute", borderColor: color, opacity: 0.3 }} />
      <Animated.View ref={ref} style={{ position: "absolute", width: 12, height: 12, transform }}>
        <View style={{ ...RING, borderColor: "transparent", borderTopColor: color, opacity: 0.9 }} />
      </Animated.View>
      <View style={{ ...CORE, backgroundColor: color }} />
    </View>
  );
}

/** Waiting for other agents: the running ring's circle, empty and still. */
export function EmptyRing({ color }: { color: string }) {
  return (
    <View style={{ width: 14, height: 14, alignItems: "center", justifyContent: "center" }}>
      <View style={{ ...RING, position: "absolute", borderColor: color, opacity: 0.6 }} />
    </View>
  );
}

const TERMINAL_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round"><rect x="1.25" y="1.75" width="11.5" height="10.5" rx="2.5" stroke-width="1.5"/><path d="M4.2 5 6 7 4.2 9M7.6 9h2" stroke-width="1.3"/></svg>';

/** Background work: a terminal in the ring's size and line, but square and in a color of its own. A
 * still ring with a dot read as the running ring at a glance. */
export function BackgroundMark({ p }: { p: Palette }) {
  return <Icon icon={{ svg: TERMINAL_SVG }} size={14} color={backgroundColor(p)} />;
}

const STATUS_LABEL = {
  needs_input: "statusNeedsInput",
  failed: "statusFailed",
  running: "statusRunning",
  waiting: "statusWaiting",
  attention: "statusAttention",
  done: "statusDone",
} as const satisfies Record<Bucket, string>;

export function StatusMark({ bucket, p, onAgents = false }: {
  bucket: Bucket;
  p: Palette;
  /** `waiting` on other agents only: nothing here to stop, so the empty ring. */
  onAgents?: boolean;
}) {
  // Read out like Paseo's own sidebar does ("waiting for review" and so on), not left silent.
  const { t } = useTranslation(sidebarText);
  let mark: ReactNode;
  if (bucket === "running") mark = <StatusRing color={p.running} />;
  // Still, and not the turning ring: no turn is running, only work left behind.
  else if (bucket === "waiting") mark = onAgents
    ? <EmptyRing color={p.muted} />
    : <BackgroundMark p={p} />;
  else if (bucket === "needs_input") mark = <Icon name="CircleAlert" size={12} color={p.warning} />;
  else {
    const color = bucket === "failed" ? p.danger : bucket === "attention" ? p.success : p.idle;
    mark = (
      <View
        style={{
          width: 6,
          height: 6,
          borderRadius: 3,
          backgroundColor: color,
          opacity: bucket === "done" ? 0.3 : 1,
        }}
      />
    );
  }
  return (
    <View
      accessible
      accessibilityLabel={t(STATUS_LABEL[bucket])}
      style={{ width: 16, height: TITLE_LINE, alignItems: "center", justifyContent: "center" }}
    >
      {mark}
    </View>
  );
}

/** A session's own state and its background work are separate facts, so both show when both have
 * something to say. An idle session with background work shows only that: a second, idle dot would
 * say nothing and push the mark out of the column the other rows' marks stand in. */
export function SessionMarks({ bucket, background, finished = false, onAgents, p }: {
  bucket: Bucket;
  /** How many background tasks the session has. */
  background: number;
  /** Finished and not yet viewed, which a workspace's `waiting` hides. */
  finished?: boolean;
  onAgents?: boolean;
  p: Palette;
}) {
  const { t } = useTranslation(sidebarText);
  const state = background > 0 && bucket === "waiting" ? (finished ? "attention" : "done") : bucket;
  return (
    <>
      {background > 0 ? (
        <View accessible accessibilityLabel={t("soloBackground", { n: background })}
          style={{ width: 16, height: TITLE_LINE, alignItems: "center", justifyContent: "center" }}>
          <BackgroundMark p={p} />
        </View>
      ) : null}
      {background > 0 && state === "done" ? null : <StatusMark bucket={state} onAgents={onAgents} p={p} />}
    </>
  );
}

/** The filter row provides the full accessible label for these visual marks. */
export function HostAttentionMarks({ attention, p }: { attention: HostAttention; p: Palette }) {
  if (!attention.reply && !attention.finished && !attention.issues.length) return null;
  const count = (icon: string, color: string, n: number, testID: string) => (
    <View testID={testID} style={{ flexDirection: "row", alignItems: "center", gap: SPACE.xxs }}>
      <Icon name={icon} size={12} color={color} />
      <Text style={{ ...TYPE.caption, color, fontVariant: ["tabular-nums"] }}>{n}</Text>
    </View>
  );
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      style={{ flexDirection: "row", flexShrink: 0, alignItems: "center", gap: SPACE.xs }}>
      {attention.reply > 0 ? count("MessageCircleQuestion", p.warning, attention.reply, "host-reply-count") : null}
      {attention.finished > 0 ? count("CircleCheck", p.success, attention.finished, "host-finished-count") : null}
      {attention.issues.length ? <Icon name="CircleHelp" size={12} color={p.muted} /> : null}
    </View>
  );
}

export function isAgentTurnActive(status: PluginAgentSnapshot["status"]) {
  return status === "running" || status === "initializing";
}

export function agentBucket(
  a: Pick<PluginAgentSnapshot, "status" | "requiresAttention" | "attentionReason"> & { backgroundWork?: { count?: number } | undefined },
  hasPendingPermission = false,
): Bucket {
  if (a.status === "error" || a.attentionReason === "error") return "failed";
  if (hasPendingPermission || (a.requiresAttention && a.attentionReason === "permission")) return "needs_input";
  if (isAgentTurnActive(a.status)) return "running";
  if (a.requiresAttention && a.attentionReason === "finished") return "attention";
  if (backgroundCount(a) > 0) return "waiting";
  return "done";
}

/** A workspace's indicator as a bucket. `waiting` is idle, but waiting on background work or other
 * agents; hosts that predate it report `running` for that. */
export function workspaceBucket(indicator: PluginWorkspaceSnapshot["indicator"]): Bucket {
  return indicator;
}

/** A turn is running, or work it started still is: not offered for archiving or deletion. */
export function isBusyBucket(bucket: Bucket): boolean {
  return bucket === "running" || bucket === "waiting";
}

/** The same for one session, asked of the session itself: its bucket names a permission request or
 * an unread finish before the background work that is still left. */
export function isAgentBusy(a: Pick<PluginAgentSnapshot, "status" | "backgroundWork">): boolean {
  return isAgentTurnActive(a.status) || backgroundCount(a) > 0;
}

/** Why a row cannot be archived now, for its menu; null when it can. Closing a team ends what its
 * sessions left running (the dialog names it), so only a running turn holds that back. */
export function archiveWait({ turn, background = 0, workspace = null, closesTeam = false }: {
  /** A turn runs in the session or in one below it. */
  turn: boolean;
  /** The session's own background tasks. */
  background?: number;
  /** The state of a workspace that goes with the row. */
  workspace?: Bucket | null;
  closesTeam?: boolean;
}): { key: "archiveWaitTurn" | "archiveWaitBackground" | "archiveWaitWorkspace"; n: number } | null {
  if (turn) return { key: "archiveWaitTurn", n: 0 };
  if (closesTeam) return null;
  if (background > 0) return { key: "archiveWaitBackground", n: background };
  return workspace && isBusyBucket(workspace) ? { key: "archiveWaitWorkspace", n: 0 } : null;
}

/** The provider's own mark, as on Paseo's agent tabs; a generic bot for unknown providers. */
export function ProviderMark({ provider, p }: { provider: string; p: Palette }) {
  const mark = providerMark(provider);
  return (
    <View
      accessible
      accessibilityLabel={provider}
      style={{ width: 16, height: TITLE_LINE, alignItems: "center", justifyContent: "center" }}
    >
      {mark ? (
        <Icon icon={{ svg: mark.svg }} size={15} color={mark.color ?? p.muted} />
      ) : (
        <Icon name="Bot" size={14} color={p.muted} />
      )}
    </View>
  );
}

/** States worth surfacing on a folded row, most urgent first. "done" is never surfaced. */
export const URGENT: readonly Bucket[] = ["needs_input", "failed", "running", "waiting", "attention"];

/** The most urgent of several states; "done" when none is urgent. */
export function mostUrgent(...buckets: readonly (Bucket | null | undefined)[]): Bucket {
  for (const level of URGENT) if (buckets.includes(level)) return level;
  return "done";
}

// ── Worktree badge ─────────────────────────────────────────────────────

type GitWorktree = Extract<WorktreeInfo, { kind: "git" }>;

/**
 * The branch a session works on and, for a linked worktree, the worktree's folder, in the color
 * every session of that worktree shares. `spec` comes from `worktreeBadge`. The accessibility label
 * includes the full branch and path.
 */
export function WorktreeBadge({ info, spec, p, hideFolder = false }: { info: GitWorktree; spec: WorktreeBadgeSpec; p: Palette; hideFolder?: boolean }) {
  const { t } = useTranslation(sidebarText);
  const linked = spec.tone === "linked";
  // The worktree color marks the icon (and the lane bar); words stay muted so they never read as a status.
  const color = linked ? worktreeColor(p, info.worktreePath) : p.muted;
  const text = p.muted;
  const branch = spec.detached ? t("worktreeDetached", { head: spec.label }) : spec.label;
  const label = spec.folder ? t("worktreeLinked", { folder: spec.folder, branch }) : t("worktreeMain", { branch });
  // react-native-web drops `title` and the plugin SDK has no tooltip, so the full path is only
  // in the accessibility label.
  const full = `${label}. ${t("worktreePath", { path: info.worktreePath })}`;
  return (
    <View
      accessible
      accessibilityLabel={full}
      // The folder chip gives way before the branch.
      style={{ flexDirection: "row", alignItems: "center", gap: 4, minWidth: 0, maxWidth: "100%", overflow: "hidden" }}
    >
      <View style={{ flexShrink: 0 }}>
        <Icon name={linked ? "FolderGit2" : "GitBranch"} size={12} color={color} />
      </View>
      {spec.detached ? (
        // The hash tells detached rows apart, so it never shrinks; the word before it may be cut.
        <>
          <Text numberOfLines={1} style={{ flexShrink: 0, color: text, ...TYPE.meta }}>
            {spec.label}
          </Text>
          <Text numberOfLines={1} style={{ flexShrink: 4, minWidth: 0, color: text, ...TYPE.meta, opacity: 0.8 }}>
            {t("worktreeDetached", { head: "" }).trim()}
          </Text>
        </>
      ) : (
        <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, color: text, ...TYPE.meta }}>
          {spec.label}
        </Text>
      )}
      {!hideFolder && showsFolderChip(spec) ? (
        <Text
          numberOfLines={1}
          style={{
            flexShrink: 4,
            minWidth: 24,
            maxWidth: 112,
            color: text,
            ...TYPE.caption,
            paddingHorizontal: SPACE.xs,
            borderRadius: RADIUS.sm,
            borderWidth: 1,
            borderColor: p.guide,
          }}
        >
          {spec.folder}
        </Text>
      ) : null}
    </View>
  );
}

/**
 * A thin bar on a row's left edge, in its worktree's color, so sessions of one worktree line up
 * (grey for the main checkout, drawn only in a run there).
 * Where the row drawn above or below is in the same checkout, the bar reaches the row's edge (and
 * across the gap below), so a run of rows reads as one unbroken line instead of dashes.
 */
export function WorktreeBar({
  info,
  spec,
  lane,
  p,
}: {
  info: GitWorktree;
  spec: WorktreeBadgeSpec;
  lane: { joinAbove: boolean; joinBelow: boolean } | null;
  p: Palette;
}) {
  const up = lane?.joinAbove ?? false;
  const down = lane?.joinBelow ?? false;
  return (
    <View
      pointerEvents="none"
      style={{
        position: "absolute",
        left: 2,
        top: up ? 0 : 6,
        bottom: down ? -ROW.gap : 6,
        width: 3,
        borderTopLeftRadius: up ? 0 : 2,
        borderTopRightRadius: up ? 0 : 2,
        borderBottomLeftRadius: down ? 0 : 2,
        borderBottomRightRadius: down ? 0 : 2,
        // A linked worktree in its own color; the main checkout off its default branch in grey.
        backgroundColor: spec.tone === "linked" ? worktreeColor(p, info.worktreePath) : p.muted,
        opacity: 0.8,
      }}
    />
  );
}
