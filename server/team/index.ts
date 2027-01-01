import { previewTeamArchive, executeTeamArchive, type TeamArchiveTarget, type TeamArchivePlan } from "../../shared/team/archive-rpc";
import { decodeGoalImages } from "./attachments";
import { calculateTeamArchive } from "./archive";
import { readCliSessions, readSession, rememberedCliSessions, verifySessions, withCliSessions } from "../cli-sessions";
import { agentFamily } from "../../shared/agent-family";
import type { PluginHandlerContext, PluginServerContext, PluginSubscriptionContext } from "@getpaseo/plugin/server";
import { cloneTeam, createTeam, getTeam, listTeams, previewTeamOrigin, saveTeamDraft, teamChanges, teamSnapshots, type TeamGetResult, type TeamListResult, type TeamMutationResult, type TeamRpcErrorCode } from "../../shared/team/rpc";
import { MAX_TEAM_ORIGIN_CONTEXT, type TeamCollection, type TeamRecord } from "../../shared/team/model";
import { ownHostId } from "../core/host-id";
import { createTeamStore, teamStorePath, TeamStoreError } from "./store";
import { approveTeam, inspectTeamClosure, inspectTeamWorktrees, cleanTeamWorktree, deleteTeamRecord, sweepWorkspaces, auditArchive, repairArchive, refreshTeam, releaseTeamMessage, sendTeamMessage, startTeamPlanner, teamCommand, teamSessionCommand, updateTeamComposition, type TeamOperationResult } from "../../shared/team/operations-rpc";
import { createTeamOperations, operationFailure, serializeTeamOperation, TeamOperationError, sessionEntries } from "./operations";
import { createTeamSessionAdapter, plannedAgentId, TeamSdkError } from "./sessions";
import { attachProfileQuotas, readProviderCatalog } from "./provider-catalog";
import { cachedProviderUsage } from "./provider-usage";
import { briefingNote } from "./briefing";
import { clearLimits } from "./external-limits";
import { externalTeamPolicy } from "./external-policy";
import { createLimitRunner, registerLimits } from "./limit-runner";
import { registerTeamAgentTools } from "./tools";
import { registerExternalPrograms } from "./external-programs";
import { continueExternalStart, registerExternalTeams } from "./external";
import { withClientRecords } from "./client-records";
import { countExternalReport } from "./external-store";
import { planningSender, teamChangeSender } from "./feeds";
import { answerTeamPlanner, teamPlanningSnapshots } from "../../shared/team/planning-rpc";
import { completedTurnContainsMessage, findTeamMessage } from "./turn-message";
import { createSweepQueue, sweepEmptyWorkspaces } from "./workspace-sweep";
import { keepOwnPaseo, lasting } from "./lasting";
import { hostContext, remoteCleanupOverrides, resolveTeamHost, type TeamHost } from "./team-host";
import { createRemoteTeamWatcher } from "./remote-watch";
import { remoteSessionChanged, remoteTeamGuide } from "./tools";
import { archiveRecordedSessions, auditArchiveState } from "./archive-audit";
import { cleanTeamTempFolder, listTeamTempFolders } from "../../shared/team/temp-rpc";
import { readTeamDiskUsage } from "../../shared/team/disk-rpc";
import { createDiskUsage, FREE_CHECK_INTERVAL_MS, teamPlaces } from "./disk-usage";
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { createTempCleaner, type TempCleaner } from "./temp-cleaner";
import { createTempReclaimer, type TempReclaimer } from "./temp-reclaim";
import { cargoOptions, createReclaimWatch, withRemovedEnvironments } from "./temp-reclaim-watch";
import { createCargoCleaner, withCargoTargets, type CargoCleaner } from "./cargo-cleaner";
import { createTempFolders, teamTempBase, teamTempEnv, type TempFolders } from "./temp-folder";
import { workspaceBranch } from "./workspace-branch";
import { allAgents, allWorkspaces, finalizeTeamClosure, inspectRecordedClosure, inspectRecordedWorktrees, cleanRecordedWorktree, cleanMergedWorktrees, canDeleteRecordedTeam } from "./cleanup";

/** Records for a host live on this daemon's disk under that host's ID, a host without Atrium included. */
function storeFor(hostId: string) {
  const home = process.env.PASEO_HOME;
  if (!home) throw new TeamStoreError("storage-unavailable");
  return createTeamStore(teamStorePath(home, hostId), hostId);
}

/** Resolve the serving daemon or a host it is connected to; never trust a caller-provided path. */
export async function teamStoreFor(context: PluginHandlerContext, expectedHostId?: string) {
  return storeFor((await resolveTeamHost(context, expectedHostId)).hostId);
}

/** The team host and a handler context whose `paseo` reaches it. */
async function onHost(context: PluginHandlerContext, hostId: string) {
  const host = await resolveTeamHost(context, hostId);
  return { host, ctx: hostContext(context, host) };
}

/** Another host's files and Git cannot be read from here; cleanup keeps what it cannot check. */
const cleanupOverrides = (host: TeamHost) => host.remote ? { overrides: remoteCleanupOverrides(host.hostId) } : {};

// Hooks fire only for this daemon's agents; remote teams are polled instead. The poll for a host
// starts with the first team operation for it, on a connection that outlives that request.
let remoteWatcher: ReturnType<typeof createRemoteTeamWatcher> | null = null;
const remoteContexts = new Map<string, PluginHandlerContext>();

/** This daemon's team folders and their cleanup, made on first use. Null where the feature is off. */
type TeamTemp = { folders: TempFolders; cleaner: TempCleaner; reclaimer: TempReclaimer; cargo(hostId: string): CargoCleaner; stopCargo(): void };
let teamTemp: Promise<TeamTemp | null> | null = null;
function openTeamTemp(): Promise<TeamTemp | null> {
  teamTemp ??= (async () => {
    const base = await teamTempBase();
    const home = process.env.PASEO_HOME;
    if (!base || !home) return null;
    const folders = createTempFolders(base, await realpath(home));
    const cleaner = createTempCleaner(folders);
    const targets = new Map<string, CargoCleaner>();
    return { folders, cleaner, reclaimer: createTempReclaimer(folders, cleaner.exclusive),
      cargo(hostId) {
        let cargo = targets.get(hostId);
        if (!cargo) targets.set(hostId, cargo = createCargoCleaner(teamStorePath(home, hostId).replace(/\.json$/, ".cargo-targets.json")));
        return cargo;
      },
      stopCargo() { for (const cargo of targets.values()) cargo.stop(); } };
  })();
  const opened = teamTemp;
  opened.catch(() => { if (teamTemp === opened) teamTemp = null; });
  return opened;
}
/** Also for tests, which choose another directory between runs. */
export function closeTeamTemp(): void {
  void teamTemp?.then(temp => { temp?.reclaimer.stop(); temp?.cleaner.stop(); temp?.stopCargo(); }, () => {});
  teamTemp = null;
}

/** A location must exist on the serving daemon and the selected workspace must belong to the exact project. */
export async function validateTeamScope(context: PluginHandlerContext, projectId: string, workspaceId: string | null): Promise<void> {
  const { paseo } = context;
  try {
    const { projects } = await paseo.projects.list();
    if (!projects.some(project => project.projectId === projectId)) throw new TeamStoreError("project-missing");
    if (workspaceId === null) return;
    const workspace = await paseo.workspaces.ref(workspaceId).refresh();
    if (!workspace || workspace.id !== workspaceId || workspace.archivingAt || workspace.background || workspace.internal || ("archivedAt" in workspace && workspace.archivedAt != null)) {
      throw new TeamStoreError("workspace-missing");
    }
    if (workspace.projectId !== projectId) throw new TeamStoreError("workspace-project-mismatch");
  } catch (error) {
    if (error instanceof TeamStoreError) throw error;
    throw new TeamStoreError("scope-unavailable");
  }
}

/** Validate origin before reading its timeline. No future operation depends on this source. */
export async function validateTeamOrigin(context: PluginHandlerContext, projectId: string, agentId: string) {
  try {
    const agent = (await context.paseo.agents.ref(agentId).refresh())?.agent;
    if (!agent || agent.id !== agentId || !agent.workspaceId || agent.archivedAt || agent.background || agent.internal) {
      throw new TeamStoreError("scope-unavailable");
    }
    await validateTeamScope(context, projectId, agent.workspaceId);
    return agent;
  } catch (error) {
    if (error instanceof TeamStoreError) throw error;
    throw new TeamStoreError("scope-unavailable");
  }
}

export async function readTeamOriginPreview(context: PluginHandlerContext, projectId: string, agentId: string): Promise<string> {
  await validateTeamOrigin(context, projectId, agentId);
  try {
    const page = await context.paseo.agents.ref(agentId).timeline.refetch({
      direction: "tail", limit: 100, projection: "canonical",
    });
    if (page.agentId !== agentId || page.error || page.gap || page.staleCursor) throw new TeamStoreError("scope-unavailable");
    return page.entries
      .map(entry => entry.item)
      .filter(item => item.type === "user_message" || item.type === "assistant_message")
      .slice(-10)
      .map(item => (item.type === "user_message" ? "User: " : "Assistant: ") + item.text)
      .join("\n\n")
      .slice(-MAX_TEAM_ORIGIN_CONTEXT);
  } catch (error) {
    if (error instanceof TeamStoreError) throw error;
    throw new TeamStoreError("scope-unavailable");
  }
}

function failure(error: unknown): { status: "error"; code: TeamRpcErrorCode } {
  // Raw SDK and filesystem errors may contain local paths or input data. Never return them.
  return { status: "error", code: error instanceof TeamStoreError ? error.code : "invalid-team" };
}

async function cleanupOptions(context: PluginHandlerContext, hostId: string, teamId: string) {
  const { host } = await onHost(context, hostId);
  const store = storeFor(host.hostId);
  const adapter = createTeamSessionAdapter(host.paseo, hostId, host.remote ? { getOwnHostId: async () => hostId } : {});
  return { store, adapter, paseo: host.paseo, hostId, teamId, ...cleanupOverrides(host) };
}

export async function teamOperationsFor(context: PluginHandlerContext, expectedHostId?: string, requireIdleArchive = false) {
  const host = await resolveTeamHost(context, expectedHostId);
  const hostId = host.hostId;
  const local = context;
  context = hostContext(context, host);
  const store = storeFor(hostId);
  const rawAdapter = createTeamSessionAdapter(host.paseo, hostId, host.remote ? {
    getOwnHostId: async () => hostId,
    remote: {
      guide: kind => remoteTeamGuide(kind, () => teamOperationsFor(local, hostId)),
      systemPrompt: (kind, sessionId) => kind === "planner" ? undefined : briefingNote({ kind, sessionId }, true),
    },
  } : { tempFolder: async teamId => (await openTeamTemp())?.folders.live(hostId, teamId) ?? null });
  if (host.remote && remoteWatcher) {
    remoteContexts.set(hostId, lasting(local));
    remoteWatcher.watch(hostId);
  }
  const adapter = requireIdleArchive ? { ...rawAdapter, archive: (target: Parameters<typeof rawAdapter.archive>[0]) => rawAdapter.archive(target, true) } : rawAdapter;
  // Runs later and on its own; neither closing nor cancelling waits for it.
  const cleanTempLater = (teamId: string) => {
    if (host.remote) return;
    void openTeamTemp().then(async temp => temp?.cleaner.schedule(await cleanupOptions(lasting(local), hostId, teamId))).catch(() => {});
  };
  return { store, operations: createTeamOperations({
    hostId, store, adapter,
    // Another host's files are out of reach, so its teams get no folder and no path of this one.
    ...(host.remote ? {} : { prepareTempFolder: async (teamId: string, first: boolean) => (await openTeamTemp())?.folders.ensure(hostId, teamId, first) }),
    afterCancel: cleanTempLater,
    beforeReport: countExternalReport,
    async readProviderCatalog(team) {
      await validateTeamScope(context, team.projectId, team.workspaceId);
      if (!team.workspaceId) throw new TeamSdkError("workspace-unavailable");
      const workspace = await context.paseo.workspaces.ref(team.workspaceId).refresh();
      if (!workspace?.workspaceDirectory || workspace.id !== team.workspaceId || workspace.projectId !== team.projectId ||
          workspace.archivingAt || workspace.internal || workspace.background) throw new TeamSdkError("workspace-unavailable");
      const catalog = await readProviderCatalog(context.paseo, workspace.workspaceDirectory);
      // Usage figures are this daemon's own accounts; another host's quotas are unknown here.
      return host.remote ? catalog : attachProfileQuotas(catalog, await cachedProviderUsage());
    },
    async finalizeClosure(teamId, force = false) {
      const options = { store, adapter, paseo: context.paseo, hostId, teamId, force, ...cleanupOverrides(host) };
      const team = await finalizeTeamClosure(options);
      if (team.status !== "closed") return team;
      // However it was closed: a session of a closed team is never continued.
      if (!host.remote) await clearLimits(hostId, teamId).catch(() => {});
      // Merged, clean worktrees go with the team; Paseo's own sidebar would otherwise keep
      // listing them. Paseo takes seconds to archive each worktree, and the team is already
      // closed, so the reply does not wait: the cleanup queues behind this operation under the
      // same team lock and the record stream reports the deleted worktrees. This request's own
      // connection can be gone by then. A failed sweep leaves them for the team directory's cleanup.
      void serializeTeamOperation(hostId, teamId, async () => cleanMergedWorktrees(await cleanupOptions(lasting(local), hostId, teamId))).catch(() => {});
      cleanTempLater(teamId);
      return team;
    },
    validateScope: (projectId, workspaceId) => validateTeamScope(context, projectId, workspaceId),
    inlineGoalImages: host.remote,
    confirmCompletedMessage: (target, turnId, messageId) => completedTurnContainsMessage(context.paseo, hostId, target, turnId, messageId),
    findMessage: (target, message) => findTeamMessage(context.paseo, plannedAgentId(hostId, target.teamId, target.sessionId), message),
  }) };
}

export function registerTeam(pluginServer: PluginServerContext) {
  const forgetOwnPaseo = keepOwnPaseo(pluginServer);
  const server = withClientRecords(pluginServer);
  async function perform(hostId: string, context: PluginHandlerContext, operation: (operations: ReturnType<typeof createTeamOperations>) => Promise<TeamOperationResult>): Promise<TeamOperationResult> {
    try { return await operation((await teamOperationsFor(context, hostId)).operations); }
    catch (error) { return operationFailure(error); }
  }
  const removeHooks = registerTeamAgentTools(server, teamOperationsFor, async (_context, { hostId, teamId }) => {
    // Hooks fire only for this daemon's sessions, and live() answers only for its own folders.
    const folder = await (await openTeamTemp())?.folders.live(hostId, teamId);
    return folder ? teamTempEnv(folder) : null;
  }, (team, tools) => withRemovedEnvironments(tools, async () => (await openTeamTemp())?.reclaimer.missing(team.hostId, team.id) ?? 0,
    async () => (await (await openTeamTemp())?.cargo(team.hostId).removed({ teamId: team.id }) ?? [])
      // Old news after a day: whoever needed it has built it again.
      .filter(item => Date.now() - Date.parse(item.at) < 24 * 60 * 60_000).map(item => item.path)));
  const limits = createLimitRunner({
    hostId: ownHostId,
    team: context => teamOperationsFor(context as PluginHandlerContext),
    policy: externalTeamPolicy,
    async catalog({ paseo }, team) {
      const workspace = await paseo.workspaces.ref(team.workspaceId!).refresh();
      if (!workspace?.workspaceDirectory) throw new TeamSdkError("workspace-unavailable");
      return readProviderCatalog(paseo, workspace.workspaceDirectory);
    },
    usage: cachedProviderUsage,
    continueStart: (context, hostId, teamId) => continueExternalStart(context as PluginHandlerContext, hostId, teamId),
  });
  const removeLimits = registerLimits(pluginServer, limits);
  const watcher = createRemoteTeamWatcher({
    teams: async hostId => (await storeFor(hostId).list()).teams,
    paseo: async hostId => {
      const context = remoteContexts.get(hostId);
      if (!context) throw new TeamStoreError("host-unavailable");
      return (await resolveTeamHost(context, hostId)).paseo;
    },
    changed: async (hostId, agent, turnId, reply, signal) => {
      const context = remoteContexts.get(hostId);
      if (!context) return null;
      const paseo = (await resolveTeamHost(context, hostId)).paseo;
      const observed = { id: agent.id, workspaceId: agent.workspaceId ?? null, metadata: (agent.metadata ?? {}) as Record<string, unknown> };
      return remoteSessionChanged(observed, paseo, () => teamOperationsFor(context, hostId), turnId, reply, signal);
    },
  });
  remoteWatcher = watcher;
  /** Every session, those in a workspace with no project included. When the CLI that lists those
   * fails, the SDK's own list still plans for the sessions it knows; the others stay unavailable. */
  async function everyAgent(context: PluginHandlerContext, remote = false) {
    // The CLI lists this daemon's sessions; another host's come from its SDK list only.
    if (remote) return allAgents(context.paseo);
    const [listed, sessions] = await Promise.all([allAgents(context.paseo), readCliSessions().catch(() => null)]);
    return sessions ? withCliSessions(context.paseo, listed, sessions).catch(() => listed) : listed;
  }
  async function archivePlan(local: PluginHandlerContext, input: TeamArchiveTarget): Promise<TeamArchivePlan> {
    const { host, ctx: context } = await onHost(local, input.hostId);
    const [collection, agents, workspaces] = await Promise.all([storeFor(host.hostId).list(), everyAgent(context, host.remote), allWorkspaces(context.paseo)]);
    return planFrom(context, input, collection.teams, agents, workspaces);
  }
  /**
   * The plan the dialog shows. The CLI's list is the slow part and only adds sessions with no
   * project, so its last answer is used when the SDK itself lists the target. A team's dialog names
   * the sessions that go with it, so that is always read anew. A blocked plan may owe that to a
   * remembered session that is gone, and is worked out again from a new list. archivePlan always
   * reads everything again before anything is archived.
   */
  async function previewPlan(local: PluginHandlerContext, input: TeamArchiveTarget): Promise<TeamArchivePlan> {
    const { host, ctx: context } = await onHost(local, input.hostId);
    const sessions = host.remote || input.kind === "team" ? null : rememberedCliSessions();
    if (!sessions) return archivePlan(local, input);
    const [collection, listed, workspaces] = await Promise.all([storeFor(host.hostId).list(), allAgents(context.paseo), allWorkspaces(context.paseo)]);
    if (input.kind === "agent" && !listed.some(agent => agent.id === input.id)) return archivePlan(local, input);
    const agents = await withCliSessions(context.paseo, listed, sessions).catch(() => null);
    const plan = agents && await planFrom(context, input, collection.teams, agents, workspaces);
    return plan?.kind === "ordinary" && !plan.blockedReason ? plan : archivePlan(local, input);
  }
  async function planFrom(context: PluginHandlerContext, input: TeamArchiveTarget, teams: readonly TeamRecord[],
    agents: Awaited<ReturnType<typeof allAgents>>, workspaces: Awaited<ReturnType<typeof allWorkspaces>>): Promise<TeamArchivePlan> {
    const plan = (from: typeof agents) => calculateTeamArchive(input, teams, from, workspaces);
    // The first plan names every session the archive would touch, a whole team's included. Read
    // those and plan again; one that joined in between is unverified, so the plan says busy.
    const named = plan(agents);
    return plan(await verifySessions(context.paseo, agents, [...named.agentIds, ...named.extraAgentIds]));
  }
  server.handle(previewTeamArchive, async (input, context) => {
    try { return { status: "ready" as const, plan: await previewPlan(context, input) }; }
    catch (error) { return failure(error); }
  });
  /** Sessions opened under the team's sessions go first, leaf-first: Paseo's archive cascades
   * down the parent chain and a team session with live children refuses to archive. The plan was
   * just re-verified; each one is re-read so nothing that started working since is archived. */
  async function archiveExtraSessions(local: PluginHandlerContext, hostId: string, plan: TeamArchivePlan) {
    if (!plan.extraAgentIds.length) return;
    const { host, ctx: context } = await onHost(local, hostId);
    const wanted = new Set(plan.extraAgentIds);
    const agents = await everyAgent(context, host.remote);
    const family = agentFamily(plan.agentIds, agents, hostId);
    if (family.collision) throw new TeamOperationError("request-conflict");
    const order = family.members.map(agent => agent.id).filter(id => wanted.has(id));
    if (order.length !== wanted.size) throw new TeamOperationError("request-conflict");
    for (const id of order) {
      const handle = context.paseo.agents.ref(id);
      const agent = (await handle.refresh())?.agent ?? await readSession(context.paseo, id);
      if (!agent || agent.id !== id) throw new TeamOperationError("request-conflict");
      if (agent.archivedAt) continue;
      if (!["idle", "closed", "error"].includes(agent.status) || agent.activeTurn || agent.pendingPermissions?.length) throw new TeamOperationError("request-conflict");
      // Earlier leaf archives can take time. Re-check the remaining cascade before
      // each operation, including children that arrived since the approved plan.
      const snapshot = await everyAgent(context, host.remote);
      const latest = agentFamily(plan.agentIds, snapshot, hostId);
      if (latest.collision || !latest.members.some(agent => agent.id === id) ||
          agentFamily([id], snapshot, hostId).members.some(child => child.id !== id && !child.archivedAt))
        throw new TeamOperationError("request-conflict");
      await handle.archive();
    }
  }
  async function executeArchive(context: PluginHandlerContext, target: TeamArchiveTarget, plan: TeamArchivePlan) {
    try {
      const latest = await archivePlan(context, target);
      if (latest.blockedReason) return { status: "error" as const, code: latest.blockedReason };
      const same = (other: TeamArchivePlan) => JSON.stringify(other) === JSON.stringify(plan);
      if (!same(latest)) return { status: "error" as const, code: "request-conflict" };
      if (latest.kind === "ordinary") return { status: "ordinary" as const };
      if (!latest.teamId || latest.revision === null) return { status: "error" as const, code: "invalid-team" };
      const { operations, store } = await teamOperationsFor(context, target.hostId, true);
      const team = await store.get(latest.teamId);
      if (!team) return { status: "error" as const, code: "not-found" };
      // Run the latest membership and busy-state check under the owner's team operation lock.
      const precondition = async (current: typeof team) => {
        if (!same(await archivePlan(context, target))) throw new TeamOperationError("request-conflict");
        const { host } = await onHost(context, target.hostId);
        const adapter = createTeamSessionAdapter(host.paseo, target.hostId, host.remote ? { getOwnHostId: async () => target.hostId } : {});
        // No partial start on a known identity mismatch. The finalizer repeats its own checks.
        for (const { kind, session } of sessionEntries(current)) {
          if (latest.kind === "member" && session.id !== latest.sessionId) continue;
          const id = plannedAgentId(current.hostId, current.id, session.id);
          if (!latest.agentIds.includes(id)) continue;
          if (!session.workspaceId) throw new TeamOperationError("workspace-unavailable");
          const actual = await adapter.reconcileSession({ teamId: current.id, projectId: current.projectId,
            sessionId: session.id, kind, workspaceId: session.workspaceId, ai: session.ai,
            ...("roleId" in session ? { roleId: session.roleId } : {}), ...(session.parentAgentId ? { parentAgentId: session.parentAgentId } : {}) }, true);
          if (!actual || actual.agentId !== id || !["idle", "failed"].includes(actual.status)) throw new TeamOperationError("request-conflict");
        }
        await archiveExtraSessions(context, target.hostId, latest);
      };
      const result = latest.kind === "close"
        ? await operations.command(team.id, latest.revision, team.status === "draft" ? "cancel" : "close", precondition)
        : await operations.sessionCommand(team.id, latest.sessionId!, "archive", latest.revision, precondition);
      if (result.status !== "saved") return { status: "error" as const, code: result.status === "error" ? result.code : result.status === "conflict" ? "request-conflict" : "not-found" };
      const done = latest.kind === "close" ? ["closed", "cancelled"].includes(result.team.status) :
        [...result.team.members, ...result.team.previousLeaders].some(session => session.id === latest.sessionId && session.status === "archived");
      return { status: done ? "completed" as const : "pending" as const, team: result.team };
    } catch (error) { return failure(error); }
  }
  server.handle(executeTeamArchive, ({ plan, ...target }, context) => executeArchive(context, target, plan));
  registerExternalPrograms(pluginServer);
  const external = registerExternalTeams(pluginServer, { operations: teamOperationsFor, archivePlan, archive: executeArchive, wakeLimits: context => limits.wake(context) });
  async function reconcileKnownTeams(context: PluginHandlerContext, hostId: string) {
    const { store, operations } = await teamOperationsFor(context, hostId);
    for (const team of (await store.list()).teams) {
      if (["active", "paused", "starting", "completion-pending", "closing"].includes(team.status) || (team.status === "draft" && team.planner)) {
        // List/reconnect reconciles observations and resumes previously authorized closure.
        // It never creates a leader or admits queued work. One team's failure skips only that team.
        await operations.refreshTeam(team.id, false).catch(() => {});
      }
    }
    await cleanLeftTempFolders(context, hostId).catch(() => {});
    await external.resume(context, hostId).catch(() => {});
  }
  /** The cleaner works, and tries again, long after whoever asked for it got an answer. */
  async function tempOptions(context: PluginHandlerContext, hostId: string) {
    const { store, adapter, paseo } = await cleanupOptions(lasting(context), hostId, "");
    return (teamId: string) => ({ store, adapter, paseo, hostId, teamId });
  }
  /** Folders of ended teams that are still there, such as after a restart. Starts at most. */
  async function cleanLeftTempFolders(context: PluginHandlerContext, hostId: string) {
    if ((await resolveTeamHost(context, hostId)).remote) return;
    const temp = await openTeamTemp();
    if (temp) await temp.cleaner.kick((await storeFor(hostId).list()).teams, await tempOptions(context, hostId));
  }
  const reconciling = new Map<string, { again: PluginHandlerContext | null }>();
  /** Check the unfinished teams against their sessions without making the caller wait: each check
   * asks Paseo about every session and waits for that team's lock, which takes seconds on a busy
   * host. Changes reach the client through the record stream. The sidebar and an open screen ask
   * together, so there is one run per host, and requests during it share one more run after it. */
  function reconcileInBackground(request: PluginHandlerContext, hostId: string) {
    const context = lasting(request);
    const running = reconciling.get(hostId);
    if (running) { running.again = context; return; }
    const run: { again: PluginHandlerContext | null } = { again: context };
    reconciling.set(hostId, run);
    void (async () => {
      while (run.again) {
        const next = run.again;
        run.again = null;
        await reconcileKnownTeams(next, hostId).catch(() => {});
      }
      reconciling.delete(hostId);
    })();
  }
  server.handle(startTeamPlanner, ({ hostId, id, expectedRevision }, context) =>
    perform(hostId, context, operations => operations.startPlanner(id, expectedRevision)));
  server.handle(approveTeam, ({ hostId, id, expectedRevision }, context) =>
    perform(hostId, context, operations => operations.approve(id, expectedRevision)));
  server.handle(updateTeamComposition, ({ hostId, id, expectedRevision, composition }, context) =>
    perform(hostId, context, operations => operations.updateComposition(id, expectedRevision, composition)));
  server.handle(teamCommand, ({ hostId, id, expectedRevision, command }, context) =>
    perform(hostId, context, async operations => {
      const result = await operations.command(id, expectedRevision, command);
      if (result.status === "saved" && (command === "resume" || command === "replace-leader")) await external.takenUp(id).catch(() => {});
      return result;
    }));
  server.handle(teamSessionCommand, ({ hostId, id, sessionId, command, expectedRevision }, context) =>
    perform(hostId, context, operations => operations.sessionCommand(id, sessionId, command, expectedRevision)));
  server.handle(sendTeamMessage, ({ hostId, id, sessionId, message, messageId, expectedRevision }, context) =>
    perform(hostId, context, operations => operations.send(id, sessionId, message, messageId, expectedRevision)));
  server.handle(releaseTeamMessage, ({ hostId, id, sessionId, messageId, digest, expectedRevision }, context) =>
    perform(hostId, context, operations => operations.releaseMessage(id, sessionId, { id: messageId, digest }, expectedRevision)));
  server.handle(refreshTeam, ({ hostId, id }, context) =>
    perform(hostId, context, operations => operations.refreshTeam(id)));
  server.handle(inspectTeamClosure, async ({ hostId, id }, context) => {
    try {
      const options = await cleanupOptions(context, hostId, id);
      return await serializeTeamOperation(hostId, id, async () => {
        const team = await options.store.get(id);
        if (!team) return { status: "not-found" as const };
        return { status: "ready" as const, hostId, id, revision: team.revision, issues: await inspectRecordedClosure(options, team) };
      });
    } catch (error) {
      const result = operationFailure(error);
      return result.status === "error" ? result : { status: "error" as const, code: "invalid-team" as const };
    }
  });
  server.handle(inspectTeamWorktrees, async ({ hostId, id }, context) => {
    try {
      const options = await cleanupOptions(context, hostId, id);
      const team = await options.store.get(id);
      if (!team) return { status: "not-found" as const };
      return { status: "ready" as const, worktrees: await inspectRecordedWorktrees(options, team) };
    } catch (error) { return failure(error); }
  });
  server.handle(cleanTeamWorktree, async ({ hostId, id, expectedRevision, worktreeId, kind, allowUnmerged }, context): Promise<TeamOperationResult> => {
    try {
      const options = await cleanupOptions(context, hostId, id);
      return await serializeTeamOperation(hostId, id, async () => {
        const team = await options.store.get(id);
        if (!team) return { status: "not-found" as const };
        if (team.revision !== expectedRevision) return { status: "conflict" as const, team };
        return { status: "saved" as const, team: await cleanRecordedWorktree(options, team, worktreeId, kind ?? "member", allowUnmerged === true) };
      });
    } catch (error) { return operationFailure(error); }
  });
  server.handle(deleteTeamRecord, async ({ hostId, id, expectedRevision }, context) => {
    try {
      const options = await cleanupOptions(context, hostId, id);
      const { host } = await onHost(context, hostId);
      const temp = host.remote ? null : await openTeamTemp();
      return await serializeTeamOperation(hostId, id, async () => {
        // The folder's path comes from this record's ID, so nothing could find it afterwards. Only a
        // folder this daemon owns counts, and the disk decides, not what the owner file says.
        const left = async () => !!temp && (await temp.folders.read(hostId, id)).status === "ours" && !await temp.folders.gone(hostId, id);
        const result = await options.store.deleteRecord(id, expectedRevision, async team => !await left() && await canDeleteRecordedTeam(options, team));
        if (result.status === "deleted") await temp?.folders.forget(hostId, id).catch(() => {});
        return result;
      });
    } catch (error) { return failure(error); }
  });
  server.handle(listTeamTempFolders, async ({ hostId }, context) => {
    try {
      const host = await resolveTeamHost(context, hostId);
      if (host.remote) return { status: "remote" as const };
      const temp = await openTeamTemp();
      if (!temp) return { status: "ready" as const, folders: [] };
      const { teams } = await storeFor(host.hostId).list();
      const folders = await Promise.all(teams.map(team => temp.cleaner.describe(team).catch(() => null)));
      return { status: "ready" as const, folders: folders.filter(folder => folder !== null) };
    } catch (error) { return failure(error); }
  });
  server.handle(cleanTeamTempFolder, async ({ hostId, id, confirmNoRemote, resumeInterrupted }, context) => {
    try {
      const host = await resolveTeamHost(context, hostId);
      if (host.remote) return { status: "remote" as const };
      const team = await storeFor(host.hostId).get(id);
      const temp = await openTeamTemp();
      if (!team || !temp || !await temp.cleaner.describe(team)) return { status: "not-found" as const };
      if (team.status !== "closed" && team.status !== "cancelled") return { status: "not-ended" as const };
      const options = (await tempOptions(context, hostId))(id);
      void temp.cleaner.clean(options, { confirmNoRemote, resumeInterrupted });
      const folder = await temp.cleaner.describe(team);
      // The client stops watching at any other state, and the run was only just queued.
      return folder ? { status: "started" as const, folder: { ...folder, state: "cleaning", noRemoteToken: null, interruptedToken: null } } : { status: "not-found" as const };
    } catch (error) { return failure(error); }
  });
  const disk = createDiskUsage({ notify: async ({ free }) => {
    const { status } = await pluginServer.notifications.send({
      title: "Low disk space", key: "atrium-low-disk",
      body: `${(free / 1e9).toFixed(1)} GB free where your agent teams work. Open Agent Teams to see which working folders hold the most build output.`,
    });
    // "suppressed" and "rate_limited" raise nothing; "deduplicated" means it went out just before.
    return status === "sent" || status === "deduplicated";
  } });
  let diskTimer: ReturnType<typeof setInterval> | null = null;
  /** Free space is watched once a session has run here: only then can a team fill the disk. */
  async function watchDisk(context: Pick<PluginHandlerContext, "paseo">): Promise<void> {
    if (diskTimer) return;
    const check = async () => {
      const hostId = await ownHostId(context.paseo);
      if (!hostId) return;
      const { teams } = await storeFor(hostId).list();
      // A team without a worktree of its own still counts, by the disk that holds the user's home.
      const places = await teamPlaces(teams, async () => ({ path: homedir(), branch: null }));
      await disk.check(places.map(place => place.path));
    };
    diskTimer = setInterval(() => { void check().catch(() => {}); }, FREE_CHECK_INTERVAL_MS);
    diskTimer.unref();
    await check().catch(() => {});
  }
  const reclaim = createReclaimWatch(openTeamTemp, storeFor, async (paseo, hostId) => {
    const temp = await openTeamTemp();
    if (!temp) return;
    const options = cargoOptions({ paseo, hostId, store: storeFor(hostId), adapter: createTeamSessionAdapter(paseo, hostId) }, temp.folders);
    await temp.cleaner.exclusive(hostId, () => temp.cargo(hostId).check(options));
  });
  let externalResumed = false;
  const removeDiskHook = server.addHook("agent.turn.before", async (_event, context) => {
    void watchDisk(context); reclaim.start(context);
    if (externalResumed) return;
    externalResumed = true;
    void ownHostId(context.paseo).then(hostId => hostId ? external.resume(context, hostId) : undefined).catch(() => {});
  });
  server.handle(readTeamDiskUsage, async ({ hostId }, context) => {
    try {
      const host = await resolveTeamHost(context, hostId);
      if (host.remote) return { status: "remote" as const };
      const { teams } = await storeFor(host.hostId).list();
      const places = await teamPlaces(teams, async team => {
        const workspace = await host.paseo.workspaces.ref(team.workspaceId!).refresh();
        return workspace?.workspaceDirectory ? { path: workspace.workspaceDirectory, branch: await workspaceBranch(workspace) } : null;
      });
      const usage = await disk.read(places);
      const cargo = (await openTeamTemp().catch(() => null))?.cargo(host.hostId);
      return { status: "ready" as const, usage: cargo ? await withCargoTargets(usage, cargo) : usage };
    } catch (error) { return failure(error); }
  });
  server.handle(listTeams, async ({ hostId }, context): Promise<TeamListResult> => {
    limits.wake(context);
    try {
      const collection = await (await teamStoreFor(context, hostId)).list();
      reconcileInBackground(context, hostId);
      return { status: "ready", collection };
    } catch (error) { return failure(error); }
  });
  server.handle(getTeam, async ({ hostId, id }, context): Promise<TeamGetResult> => {
    try {
      const team = await (await teamStoreFor(context, hostId)).get(id);
      return team ? { status: "ready", team } : { status: "not-found" };
    } catch (error) { return failure(error); }
  });
  server.handle(createTeam, async ({ hostId, id, projectId, composition, origin, images, plannerQuestions }, local) => {
    try {
      const { ctx: context } = await onHost(local, hostId);
      const store = await teamStoreFor(local, hostId);
      const decoded = decodeGoalImages(images);
      if (!decoded) throw new TeamStoreError("invalid-attachment");
      await validateTeamScope(context, projectId, null);
      if (origin) await validateTeamOrigin(context, projectId, origin.agentId);
      return await store.create({ id, projectId, composition, ...(origin ? { origin } : {}),
        ...(plannerQuestions ? { planning: { questions: plannerQuestions } } : {}), workspaceId: null }, decoded);
    } catch (error) { return failure(error); }
  });
  server.handle(cloneTeam, async ({ hostId, ...input }, local) => {
    try {
      const { ctx: context } = await onHost(local, hostId);
      const store = await teamStoreFor(local, hostId);
      await validateTeamScope(context, input.projectId, null);
      return await store.clone(input);
    } catch (error) { return failure(error); }
  });
  server.handle(previewTeamOrigin, async ({ hostId, projectId, agentId }, local) => {
    try {
      const { ctx: context } = await onHost(local, hostId);
      return { status: "ready" as const, context: await readTeamOriginPreview(context, projectId, agentId) };
    } catch (error) { return failure(error); }
  });
  server.handle(saveTeamDraft, async ({ hostId, id, expectedRevision, composition, plannerQuestions }, local): Promise<TeamMutationResult> => {
    try {
      const { ctx: context } = await onHost(local, hostId);
      const store = await teamStoreFor(local, hostId);
      const current = await store.get(id);
      if (!current) return { status: "not-found" };
      if (current.revision !== expectedRevision) return { status: "conflict", team: current };
      if (current.status !== "draft") throw new TeamStoreError("not-draft");
      await validateTeamScope(context, current.projectId, current.workspaceId);
      return await store.saveDraft(id, expectedRevision, composition, plannerQuestions);
    } catch (error) { return failure(error); }
  });
  /** Tells `send` the host's teams now and after every write, until the subscription ends. */
  async function follow(context: PluginSubscriptionContext<{ status: "error"; code: TeamRpcErrorCode }>, hostId: string | undefined,
    send: (collection: TeamCollection) => void, check?: string) {
    const { signal, push } = context;
    try {
      const store = await teamStoreFor(context, hostId);
      await store.subscribe(collection => { if (!signal.aborted) send(collection); }, signal);
      // After subscribing, so every change the check makes is sent.
      if (check !== undefined && !signal.aborted) reconcileInBackground(context, check);
    } catch (error) {
      if (!signal.aborted) void push(failure(error)).catch(() => {});
    }
  }
  // These handlers return synchronously: Paseo keeps a subscription open until its signal aborts.
  server.handle(teamSnapshots, ({ hostId }, context) => {
    void follow(context, hostId, collection => { void context.push({ status: "ready", collection }).catch(() => {}); }, hostId);
  });
  server.handle(teamChanges, ({ hostId }, context) => {
    void follow(context, hostId, teamChangeSender(context.push), hostId);
  });
  server.handle(teamPlanningSnapshots, ({ hostId }, context) => {
    void follow(context, hostId, planningSender(context.push));
  });
  server.handle(answerTeamPlanner, ({ hostId, id, roundId, reply }, context) =>
    perform(hostId, context, operations => operations.answerPlanner(id, roundId, reply)));
  /** Empty workspaces go after their sessions; closed teams' worktrees through the team's own
   * cleanup, under its lock, so the record stays true. */
  async function sweep(context: PluginHandlerContext, hostId: string, options: { only?: ReadonlySet<string>; dryRun?: boolean }) {
    // Sweeping reads each worktree's files and Git, which another host's are not.
    if ((await resolveTeamHost(context, hostId)).remote) throw new TeamStoreError("host-mismatch");
    const store = await teamStoreFor(context, hostId);
    const result = await sweepEmptyWorkspaces(context.paseo, (await store.list()).teams, options);
    if (!options.dryRun) {
      for (const teamId of result.teams) {
        try {
          const cleanup = await cleanupOptions(context, hostId, teamId);
          await serializeTeamOperation(hostId, teamId, () => cleanMergedWorktrees(cleanup));
        } catch { /* The team directory still offers cleanup. */ }
      }
      await cleanLeftTempFolders(context, hostId).catch(() => {});
    }
    return result;
  }
  server.handle(sweepWorkspaces, async ({ hostId, dryRun }, context) => {
    try { return { status: "ready" as const, ...await sweep(context, hostId, { dryRun }) }; }
    catch (error) { return failure(error); }
  });
  server.handle(auditArchive, async ({ hostId }, local) => {
    try {
      // The audit inspects loose worktrees' files and Git, which another host's are not.
      const { host, ctx: context } = await onHost(local, hostId);
      if (host.remote) throw new TeamStoreError("host-mismatch");
      const store = storeFor(host.hostId);
      return { status: "ready" as const, ...await auditArchiveState(context.paseo, (await store.list()).teams) };
    } catch (error) { return failure(error); }
  });
  server.handle(repairArchive, async ({ hostId }, context) => {
    try {
      if ((await resolveTeamHost(context, hostId)).remote) throw new TeamStoreError("host-mismatch");
      const store = await teamStoreFor(context, hostId);
      const sessions = await archiveRecordedSessions(context.paseo, (await store.list()).teams, hostId);
      const { archived, kept } = await sweep(context, hostId, {});
      return { status: "ready" as const, ...sessions, archived, kept };
    } catch (error) { return failure(error); }
  });
  const queue = createSweepQueue<PluginHandlerContext>(async (context, only) => {
    const hostId = await ownHostId(context.paseo);
    if (hostId) await sweep(context, hostId, { only });
  });
  const removeSweepHook = server.addHook("agent.archive.after", async ({ agent }, context) => {
    await queue.add(agent.workspaceId, context as PluginHandlerContext);
  });
  return () => {
    removeDiskHook(); disk.stop(); reclaim.stop(); external.stop();
    if (diskTimer) clearInterval(diskTimer);
    removeSweepHook(); queue.stop(); removeHooks(); removeLimits(); watcher.stop();
    if (remoteWatcher === watcher) remoteWatcher = null;
    remoteContexts.clear();
    closeTeamTemp();
    for (const run of reconciling.values()) run.again = null;
    forgetOwnPaseo();
  };
}
