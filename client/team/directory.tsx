import { useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { useProjects, useWorkspaces, useRpc, useTranslation, type PluginScreenProps } from "@getpaseo/plugin/client";
import { Icon, Modal, ScrollView } from "@getpaseo/plugin/client/ui";
import { teamClosedAt, teamListCategory, teamDisplayState } from "../../shared/team/view";
import { type TeamRecord } from "../../shared/team/model";
import { cleanTeamWorktree, deleteTeamRecord, inspectTeamWorktrees } from "../../shared/team/operations-rpc";
import { palette } from "../theme";
import { Action, Field, Note } from "./controls";
import { openTeamScreen } from "./open-bus";
import { TEAM_DISPLAY_STATUS, TEAM_WORKTREE_STATUS, TEAM_ACTIVITY, teamActivity } from "./status";
import { teamText } from "./strings";
import { TeamGeneratingIndicator } from "./activity-indicator";
import { StatusRing } from "../marks";
import { TeamBackgroundWork, TeamBackgroundWorkCount } from "./background-work";
import { proposalState } from "./form";
import { activeTeamMembers } from "./sidebar-logic";
import { useTeamRecords } from "./use-team-records";

const categories = ["all", "ended"] as const;
type Filter = typeof categories[number];
const categoryLabels = { all: "directoryCurrent", ended: "directoryEnded" } as const;
const inspectionLabels = { safe: "inspectionSafe", dirty: "inspectionDirty", unmerged: "inspectionUnmerged", "in-use": "inspectionInUse", unknown: "inspectionUnknown", deleted: "worktreeDeleted", "not-applicable": "inspectionNotApplicable" } as const;
type Inspection = keyof typeof inspectionLabels;
type InspectionRow = { id: string; kind: "primary" | "member"; state: Inspection; branch?: string; path?: string };
type Confirmation = { team: TeamRecord; worktree?: InspectionRow };
function canClean(team: TeamRecord, row: InspectionRow | undefined): row is InspectionRow {
  if (!row || teamListCategory(team) !== "ended") return false;
  if (row.kind === "primary") {
    return row.id === team.id && team.workspaceOwnership === "dedicated" &&
      team.primaryWorktreeCleanup?.status !== "deleted" &&
      (row.state === "safe" || (row.state === "deleted" && team.primaryWorktreeCleanup?.status === "cleaning"));
  }
  return team.worktrees.some(tree => tree.id === row.id && tree.status === "retained" &&
    (row.state === "safe" || row.state === "deleted"));
}

/** The directory is an index, not a document reader. Keep Markdown goals legible
 * and bounded even before native/web line clamping. The editor retains the original. */
function goalPreview(goal: string, name: string): string {
  const clean = (line: string) => line.trim().replace(/^#{1,6}\s+/, "").replace(/^[-*+]\s+/, "");
  const lines = goal.split(/\r?\n/).map(clean).filter(Boolean);
  const title = clean(name);
  const body = lines.filter(line => line !== title && !/^\d+\.\s/.test(line));
  const preview = (body.length ? body : lines).join(" ").replace(/\s+/g, " ");
  const chars = Array.from(preview);
  return chars.length > 180 ? chars.slice(0, 177).join("") + "…" : preview;
}

const inspectionKey = (kind: InspectionRow["kind"], id: string) => JSON.stringify([kind, id]);

export function TeamDirectoryScreen(props: PluginScreenProps) {
  return <Directory key={props.host.id + ":" + (props.params.projectId ?? "")} {...props} />;
}

function Directory(props: PluginScreenProps) {
  const { t } = useTranslation(teamText);
  const p = palette(props.theme.colors);
  const hostId = props.host.id;
  const records = useTeamRecords(hostId);
  const projects = useProjects({ where: project => project.ref.hostId === hostId, groupBy: project => JSON.stringify({ label: project.displayName, path: project.rootPath }) });
  const options = projects.flatMap(group => group.items.map(ref => ({ id: ref.id, ...JSON.parse(group.key) as { label: string; path: string } })));
  const distinctName = (option: typeof options[number]) => options.filter(item => item.label === option.label).length > 1 ? option.label + " · " + option.path : option.label;
  const projectName = (id: string) => { const option = options.find(item => item.id === id); return option ? distinctName(option) : t("directoryProjectUnavailable"); };
  const workspaceGroups = useWorkspaces({ where: workspace => workspace.ref.hostId === hostId,
    groupBy: workspace => JSON.stringify({ branch: workspace.branch, path: workspace.directory, kind: workspace.projectKind, projectId: workspace.projectId }) });
  const workspaceInfo = workspaceGroups.flatMap(group => group.items.map(ref => ({
    id: ref.id, ...JSON.parse(group.key) as { branch: string | null; path: string; kind: string; projectId: string },
  })));
  const [projectId, setProjectId] = useState(props.params.projectId ?? (options.length === 1 ? options[0].id : ""));
  const [creating, setCreating] = useState(false);
  const [projectQuery, setProjectQuery] = useState("");
  const visibleProjects = options.filter(option => distinctName(option).toLocaleLowerCase().includes(projectQuery.trim().toLocaleLowerCase()));
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [inspection, setInspection] = useState<{ id: string; revision: number; states: Record<string, InspectionRow> } | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [error, setError] = useState(false);
  const inspect = useRpc(inspectTeamWorktrees);
  const clean = useRpc(cleanTeamWorktree);
  const remove = useRpc(deleteTeamRecord);
  const locked = busy || records.status !== "ready";
  const matching = records.records.filter(team => team.hostId === hostId &&
    [team.composition.name, projectName(team.projectId)].some(value => value.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())));
  const inCategory = (team: TeamRecord, category: Filter) => category === "all" ? teamListCategory(team) !== "ended" : teamListCategory(team) === category;
  const visible = matching.filter(team => inCategory(team, filter));
  const run = async (task: () => Promise<void>) => {
    if (busyRef.current || locked) return;
    busyRef.current = true; setBusy(true); setError(false);
    try { await task(); } catch { setError(true); }
    finally { busyRef.current = false; setBusy(false); }
  };
  const viewTeam = (team: TeamRecord, clone = false) => openTeamScreen(hostId, team.projectId, team.workspaceId, team.id, undefined, undefined, clone);
  const confirmValid = !!confirmation && (!confirmation.worktree || canClean(confirmation.team, inspection?.states[inspectionKey(confirmation.worktree.kind, confirmation.worktree.id)]) && inspection?.states[inspectionKey(confirmation.worktree.kind, confirmation.worktree.id)]?.state === confirmation.worktree.state && inspection?.id === confirmation.team.id && inspection.revision === confirmation.team.revision) && records.records.some(team => team.id === confirmation.team.id && team.revision === confirmation.team.revision && teamListCategory(team) === "ended");
  const confirmAction = () => {
    if (!confirmation || !confirmValid) return;
    const { team, worktree } = confirmation;
    void run(async () => {
      const input = { hostId, id: team.id, expectedRevision: team.revision };
      const result = worktree ? await clean({ ...input, worktreeId: worktree.id, kind: worktree.kind }) : await remove(input);
      const matchingRecord = "team" in result && result.team.id === team.id &&
        result.team.hostId === hostId && result.team.projectId === team.projectId;
      if ("team" in result && matchingRecord) records.applyRecord(result.team);
      if (!worktree && result.status === "deleted") records.removeRecord(team.id);
      const success = (worktree && result.status === "saved" && matchingRecord) || (!worktree && result.status === "deleted");
      if (success) setConfirmation(null);
      else setError(true);
      setInspection(null);
      await records.refresh();
    });
  };
  const confirmLabel = confirmation?.worktree ? confirmation.worktree.state === "deleted" ? "directoryReconcile" : "directoryClean" : "directoryDelete";
  const heading = (value: string) => <Text style={{ color: p.foreground, fontWeight: "600", fontSize: 16 }}>{value}</Text>;
  return <ScrollView style={{ flex: 1, backgroundColor: p.background }} contentContainerStyle={{ padding: props.layout?.compact ? 16 : 32, gap: 24, maxWidth: 920, width: "100%", alignSelf: "center" }}>
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start", justifyContent: "space-between", gap: 16 }}>
      <View style={{ flexGrow: 1, flexShrink: 1, gap: 6, minWidth: 0 }}>
        <Text accessibilityRole="header" style={{ color: p.foreground, fontSize: 28, lineHeight: 36, fontWeight: "700", letterSpacing: -0.6 }}>{t("teamDirectory")}</Text>
        <Note p={p}>{t("directoryIntro")}</Note>
      </View>
      <Action p={p} primary label={t("newTeam")} onPress={() => { setProjectQuery(""); setCreating(true); }} disabled={locked} />
    </View>
    <View style={{ gap: 16 }}>
      <View accessibilityRole="tablist" style={{ flexDirection: "row", borderBottomWidth: 1, borderBottomColor: p.guide, gap: 20 }}>
        {categories.map(category => <Pressable key={category} accessibilityRole="tab" accessibilityLabel={t(categoryLabels[category]) + " (" + matching.filter(team => inCategory(team, category)).length + ")"} accessibilityState={{ selected: filter === category }}
          onPress={() => { setFilter(category); setExpandedId(null); setInspection(null); }} style={({ pressed }) => ({ minHeight: 44, justifyContent: "center", borderBottomWidth: 2, borderBottomColor: filter === category ? p.foreground : "transparent", opacity: pressed ? 0.7 : 1 })}>
          <Text style={{ color: filter === category ? p.foreground : p.muted, fontSize: 14, fontWeight: filter === category ? "600" : "400" }}>{t(categoryLabels[category])}  {matching.filter(team => inCategory(team, category)).length}</Text>
        </Pressable>)}
      </View>
      <Field p={p} label={t("directorySearch")} value={query} onChange={setQuery} />
    </View>
    {records.status === "loading" && <Note p={p}>{t("loadingTeams")}</Note>}
    {records.status === "error" && <Note p={p} error>{t("teamsLoadFailed")}</Note>}
    {(records.stream === "error" || records.stream === "closed") && <Note p={p}>{t("updatesUnavailable")}</Note>}
    {error && <Note p={p} error>{t("operationFailed")}</Note>}
    {(records.status === "error" || records.stream === "error" || records.stream === "closed") && <Action p={p} compact label={t("refreshTeams")} onPress={() => void records.refresh()} disabled={busy} />}
    {records.status === "ready" && !visible.length && <View style={{ alignItems: "center", paddingVertical: 44, paddingHorizontal: 16, gap: 12, borderWidth: 1, borderColor: p.guide, borderRadius: 14 }}>
      <View style={{ backgroundColor: p.hover, padding: 14, borderRadius: 16 }}><Icon name="Users" size={25} color={p.muted} /></View>
      <Text style={{ color: p.foreground, textAlign: "center", fontWeight: "500", fontSize: 15, lineHeight: 21 }}>{t(query.trim() ? "noTeams" : filter === "ended" ? "directoryEmptyHistory" : "directoryEmptyCurrent")}</Text>
    </View>}
    {visible.length > 0 && <View style={{ gap: 12 }}>
    {visible.map(team => {
      const ended = teamListCategory(team) === "ended";
      const members = activeTeamMembers(team);
      const primary = workspaceInfo.find(workspace => workspace.id === team.workspaceId && workspace.projectId === team.projectId);
      const closedAt = teamClosedAt(team);
      const states = inspection?.id === team.id && inspection.revision === team.revision ? inspection.states : null;
      const primaryRow = states?.[inspectionKey("primary", team.id)];
      const evidence = team.primaryWorktreeCleanup;
      const projectAvailable = options.some(option => option.id === team.projectId);
      const expanded = expandedId === team.id;
      const state = teamDisplayState(team);
      const proposal = proposalState(team);
      const activity = teamActivity(team);
      const statusLabel = t(activity === "generating" ? "statusGenerating" : proposal ?? (activity === "working" || activity === "reply" ? TEAM_ACTIVITY[activity].label : TEAM_DISPLAY_STATUS[state]));
      const tone = activity ? p[TEAM_ACTIVITY[activity].tone] : state === "closed" ? p.success : p.muted;
      return <View key={team.id} testID="team-directory-row" style={{ borderWidth: 1, borderColor: p.guide, borderRadius: 14, overflow: "hidden", backgroundColor: p.background }}>
        <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: 16, gap: 12 }}>
          <View style={{ width: 38, height: 38, borderRadius: 11, backgroundColor: p.hover, alignItems: "center", justifyContent: "center" }}>
            <Icon name={ended ? "Archive" : team.status === "draft" ? "FileText" : "Users"} size={18} color={tone} />
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel={[team.composition.name, projectName(team.projectId), statusLabel].join(" · ")} accessibilityState={{ disabled: !projectAvailable || busy }} disabled={!projectAvailable || busy}
            onPress={() => viewTeam(team)} style={({ pressed }) => ({ flex: 1, minWidth: 0, paddingVertical: 18, gap: 6, borderRadius: 10, backgroundColor: pressed ? p.pressed : "transparent" })}>
            <Text numberOfLines={1} style={{ color: p.foreground, fontWeight: "600", fontSize: 16, lineHeight: 22 }}>{team.composition.name}</Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
              <Text numberOfLines={1} style={{ color: p.muted, fontSize: 12, flexShrink: 1 }}>{projectName(team.projectId)}</Text>
              <Text style={{ color: p.muted, fontSize: 12 }}>·</Text>
              <Note p={p}>{t("directoryCounts", { total: String(ended ? team.members.length : members.n), running: String(members.running + (team.leader?.status === "running" ? 1 : 0)) })}</Note>
              {!ended && <TeamBackgroundWorkCount team={team} p={p} />}
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6, maxWidth: "100%", backgroundColor: p.hover, paddingVertical: 3, paddingHorizontal: 7, borderRadius: 6 }}>
                {activity === "generating" ? <TeamGeneratingIndicator color={tone} /> : activity === "working" ? <StatusRing color={tone} /> : <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: tone }} />}
                <Text style={{ color: p.muted, fontSize: 12, lineHeight: 16, flexShrink: 1 }}>{statusLabel}</Text>
              </View>
            </View>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={t(expanded ? "directoryHideDetails" : "directoryDetails") + " · " + team.composition.name} accessibilityState={{ expanded }}
            onPress={() => setExpandedId(expanded ? null : team.id)} style={({ pressed }) => ({ width: 44, height: 44, borderRadius: 8, backgroundColor: pressed ? p.pressed : "transparent", justifyContent: "center", alignItems: "center" })}>
            <Icon name={expanded ? "ChevronUp" : "ChevronDown"} size={17} color={p.muted} />
          </Pressable>
        </View>
        {expanded && <View style={{ backgroundColor: p.hover, borderTopWidth: 1, borderTopColor: p.guide, padding: 16, gap: 12 }}>
          {!ended && <TeamBackgroundWork team={team} p={p} disabled={locked} />}
          <Text numberOfLines={2} style={{ color: p.foreground, fontSize: 13, lineHeight: 18 }}>{goalPreview(team.composition.goal, team.composition.name)}</Text>
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            <Action compact p={p} label={t("cloneTeam")} disabled={!projectAvailable || locked} onPress={() => viewTeam(team, true)} />
          </View>
          <Note p={p}>{t("directoryCreated") + ": " + new Date(team.createdAt).toLocaleString()}</Note>
          {closedAt && <Note p={p}>{t("directoryClosed") + ": " + new Date(closedAt).toLocaleString()}</Note>}
          <Note p={p}>{t("directoryPrimary") + ": " + (evidence ? evidence.branch + " · " + evidence.path + " · " + t(evidence.status === "deleted" ? "worktreeDeleted" : "inspectionUnknown")
            : primary ? (primary.kind === "git" ? primary.branch ?? t("inspectionUnknown") : t("directoryNonGit")) + " · " + primary.path
            : primaryRow?.path ? (primaryRow.branch ?? t("inspectionUnknown")) + " · " + primaryRow.path
            : team.workspaceId ? t("inspectionUnknown") : t("workspaceUnassigned")) + (primaryRow ? " · " + t(inspectionLabels[primaryRow.state]) : "")}</Note>
          {canClean(team, primaryRow) && <Action p={p} danger label={t(primaryRow.state === "deleted" ? "directoryReconcile" : "directoryClean")} disabled={locked} onPress={() => setConfirmation({ team, worktree: primaryRow })} />}
          {!team.workspaceId && !team.worktrees.length && <Note p={p}>{t("noWorktrees")}</Note>}
          {team.worktrees.map(tree => {
            const row = states?.[inspectionKey("member", tree.id)];
            return <View key={tree.id} style={{ gap: 5 }}>
              <Note p={p}>{tree.branch + " · " + t(TEAM_WORKTREE_STATUS[tree.status]) + (states ? " · " + t(inspectionLabels[row?.state ?? "unknown"]) : "")}</Note>
              {tree.path && <Note p={p}>{tree.path}</Note>}
              {canClean(team, row) && <Action p={p} danger label={t(row.state === "deleted" ? "directoryReconcile" : "directoryClean")} disabled={locked}
                onPress={() => setConfirmation({ team, worktree: { ...row, branch: tree.branch, path: tree.path ?? undefined } })} />}
            </View>;
          })}
          {ended && <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Action p={p} label={t("directoryInspect")} disabled={locked} onPress={() => void run(async () => {
              setInspection(null);
              const result = await inspect({ hostId, id: team.id });
              if (result.status !== "ready") throw new Error("Inspection failed");
              setInspection({ id: team.id, revision: team.revision, states: Object.fromEntries(result.worktrees.map(tree => [inspectionKey(tree.kind, tree.id), tree])) });
            })} />
            <Action p={p} danger label={t("directoryDelete")} disabled={locked} onPress={() => setConfirmation({ team })} />
          </View>}
        </View>}
      </View>;
    })}
    </View>}
    <Modal title={t("newTeam")} open={creating} onOpenChange={setCreating}>
      <Modal.Content>
        <Note p={p}>{t("directoryChooseProject")}</Note>
        {options.length > 6 && <Field p={p} label={t("directoryProjectSearch")} value={projectQuery} onChange={setProjectQuery} />}
        <ScrollView style={{ maxHeight: 320, flexGrow: 0, flexShrink: 1 }} contentContainerStyle={{ gap: 6 }}>
          <View accessibilityRole="radiogroup" style={{ gap: 6 }}>
          {visibleProjects.map(option => <Pressable key={option.id} accessibilityRole="radio" accessibilityState={{ checked: option.id === projectId }} accessibilityLabel={distinctName(option)} onPress={() => setProjectId(option.id)}
            style={({ pressed }) => ({ flexDirection: "row", gap: 12, alignItems: "center", padding: 12, minHeight: 48, borderWidth: 1, borderColor: option.id === projectId ? p.running : p.guide, backgroundColor: pressed || option.id === projectId ? p.hover : p.background, borderRadius: 10 })}>
            <Icon name={option.id === projectId ? "CheckCircle2" : "Folder"} size={18} color={option.id === projectId ? p.running : p.muted} />
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text style={{ color: p.foreground, fontSize: 14, lineHeight: 20 }}>{option.label}</Text>
              {distinctName(option) !== option.label && <Note p={p}>{option.path}</Note>}
            </View>
          </Pressable>)}
          </View>
        </ScrollView>
        {!options.length && <Note p={p}>{t("scopeUnavailable")}</Note>}
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8, justifyContent: "flex-end" }}>
          <Action p={p} label={t("cancel")} onPress={() => setCreating(false)} />
          <Action p={p} primary label={t("createTeam")} disabled={!visibleProjects.some(option => option.id === projectId)} onPress={() => { setCreating(false); openTeamScreen(hostId, projectId); }} />
        </View>
      </Modal.Content>
    </Modal>
    <Modal title={t(confirmLabel)} open={!!confirmation} onOpenChange={open => { if (!open && !busyRef.current) setConfirmation(null); }}>
      <Modal.Content>
        {confirmation && heading(confirmation.team.composition.name)}
        {confirmation?.worktree && <Note p={p}>{[confirmation.worktree.branch, confirmation.worktree.path].filter(Boolean).join(" · ") || t("inspectionUnknown")}</Note>}
        <Note p={p}>{t(confirmation?.worktree?.state === "deleted" ? "directoryReconcileHint" : confirmation?.worktree ? "directoryCleanHint" : "directoryDeleteHint")}</Note>
        {!confirmValid && <Note p={p} error>{t("conflict")}</Note>}
        {error && <Note p={p} error>{t("operationFailed")}</Note>}
        <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 }}>
          <Action p={p} label={t("cancel")} disabled={busy} onPress={() => setConfirmation(null)} />
          <Action p={p} danger label={t(confirmLabel)} disabled={locked || !confirmValid} onPress={confirmAction} />
        </View>
      </Modal.Content>
    </Modal>
  </ScrollView>;
}
