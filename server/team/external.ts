// Teams run by other programs on this computer: docs/external-team-api.md. A program is told apart by
// the token the user gave it; Paseo says nothing about who calls. What takes long is only accepted by
// a request (`pending`, `cancel` and `close` of the stored record) and carried out by `advance`, one
// run per team at a time. Whoever asks next continues what a restart cut off.
import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import type { z } from "zod";
import type { TeamArchivePlan, TeamArchiveTarget } from "../../shared/team/archive-rpc";
import {
  EXTERNAL_CONTRACT_VERSIONS, EXTERNAL_ERRORS, ExternalCloseInputSchema, ExternalCreateInputSchema, ExternalInfoInputSchema,
  ExternalMessageInputSchema, ExternalTeamInputSchema, externalInfo, externalTeamCancel, externalTeamClose, externalTeamCreate,
  externalTeamMessage, externalTeamStatus, MAX_EXTERNAL_INPUT_BYTES, MAX_OPEN_EXTERNAL_TEAMS,
  type ExternalAi, type ExternalCheckout, type ExternalCreateInput, type ExternalErrorCode, type ExternalFailure, type ExternalInfo,
  type ExternalTeam,
} from "../../shared/team/external-rpc";
import type { AiSelection, TeamComposition, TeamRecord } from "../../shared/team/model";
import { ownHostId } from "../core/host-id";
import { clearLimits, limitFeatures, limitHolds, readLimit } from "./external-limits";
import {
  contentDigest, ExternalStoreError, externalTeamId, listExternalRecords, programOf, readExternalRecord, readPrograms,
  serializeExternal, updateExternalRecord, writeExternalRecord, type ExternalProgram, type ExternalRecord,
} from "./external-store";
import { externalState, externalTeamView, leadIdle, readLiveSessions, reportId, teamRests, teamWorks, worksOnClose, type LiveSessions } from "./external-view";
import type { createTeamOperations } from "./operations";
import { readProviderCatalog, validateCatalogSelection, withCatalogDefaultMode, type CatalogProvider } from "./provider-catalog";
import { TeamSdkError, teamWorkspaceInterruption } from "./sessions";
import { TeamStoreError, type TeamStore } from "./store";
import { findTeamMessage } from "./turn-message";

type Context = PluginHandlerContext;
type Operations = ReturnType<typeof createTeamOperations>;

export interface ExternalDependencies {
  operations(context: Context, hostId: string): Promise<{ store: TeamStore; operations: Operations }>;
  archivePlan(context: Context, target: TeamArchiveTarget): Promise<TeamArchivePlan>;
  archive(context: Context, target: TeamArchiveTarget, plan: TeamArchivePlan): Promise<{ status: string; code?: string }>;
}

class Refusal extends Error {
  constructor(readonly code: ExternalErrorCode, readonly fields?: string[]) { super(code); }
}
function refuse(code: ExternalErrorCode, fields?: string[]): never { throw new Refusal(code, fields); }

function log(what: string, error: unknown): void {
  console.warn(`[atrium] external team: ${what}:`, error instanceof Error ? error.message : String(error));
}
const internalCode = (error: unknown) => error instanceof TeamStoreError || error instanceof TeamSdkError ? error.code : "";

/** What an internal code means to the other program. */
export function externalCode(code: string): ExternalErrorCode {
  switch (code) {
    case "provider-unavailable": return "profile-unavailable";
    case "invalid-model": case "mode-required": return "model-unavailable";
    case "project-missing": return "project-not-found";
    case "agent-unavailable": case "session-unavailable": return "lead-unavailable";
    case "workspace-unavailable": case "workspace-missing": case "workspace-project-mismatch": case "ownership-mismatch": return "workspace-failed";
    case "storage-corrupt": case "storage-unavailable": return "storage-error";
    case "host-unavailable": case "scope-unavailable": case "sdk-failed": case "cli-failed": return "host-unavailable";
    case "message-unconfirmed": return "lead-busy";
    default: return "internal";
  }
}

function failure(error: unknown): ExternalFailure {
  const refusal = error instanceof Refusal ? error : null;
  const code = refusal?.code ?? (error instanceof ExternalStoreError ? "storage-error" : externalCode(internalCode(error)));
  // The answer names only the kind of failure; the reason stays in this plugin's log.
  if (!refusal) log("request failed", error);
  return { status: "error", code, retryable: EXTERNAL_ERRORS[code], ...(refusal?.fields ? { fields: refusal.fields } : {}) };
}

/** Where the input is wrong, never what it says. */
function invalidFields(error: z.ZodError): string[] {
  const place = (path: readonly PropertyKey[]) =>
    path.map((part, index) => typeof part === "number" ? `[${part}]` : (index ? "." : "") + String(part)).join("");
  const fields = error.issues.flatMap(issue => issue.code === "unrecognized_keys"
    ? issue.keys.map(key => place([...issue.path, key])) : [place(issue.path)]);
  return [...new Set(fields)].slice(0, 20).map(field => field.slice(0, 200));
}

const now = () => new Date().toISOString();
const INTERRUPTION_WAITS = 10;
const INTERRUPTION_WAIT_MS = 2_000;

/** The daemon gives up on a plugin after 30 seconds, so every wait here ends well before. */
async function within<T, F>(work: Promise<T>, ms: number, otherwise: F): Promise<T | F> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([work, new Promise<F>(resolve => { timer = setTimeout(() => resolve(otherwise), ms); })]); }
  finally { clearTimeout(timer); }
}

/** Before sessions are stopped on purpose. A damaged limit file must not keep them at work. */
const forgetLimits = (hostId: string, teamId: string) =>
  clearLimits(hostId, teamId).catch(error => log("could not clear its limits", error));

/** Changes what is stored about a team, always from its latest state. */
function update(teamId: string, change: (record: ExternalRecord) => ExternalRecord): Promise<ExternalRecord> {
  return updateExternalRecord(teamId, change).then(record => record ?? refuse("record-lost"));
}

const selection = ({ profile, model, reasoning, mode }: ExternalAi): AiSelection =>
  ({ providerId: profile, modelId: model ?? null, thinkingOptionId: reasoning ?? null, modeId: mode ?? null });

/** What the request names must be there now; the first that is not is named by its place. A mode left
 * out becomes the one that asks nobody, as for every new lead and role. */
function checkedSelection(catalog: readonly CatalogProvider[], ai: ExternalAi, field: string): AiSelection {
  const settled = withCatalogDefaultMode(catalog, selection(ai));
  try { validateCatalogSelection(catalog, settled); }
  catch (error) { refuse(externalCode(internalCode(error)), [field]); }
  return settled;
}

function checkedComposition(catalog: readonly CatalogProvider[], input: ExternalCreateInput): TeamComposition {
  input.profiles.forEach(({ id, ...settings }, index) => checkedSelection(catalog, { profile: id, ...settings }, `profiles[${index}]`));
  const lead = checkedSelection(catalog, input.lead.ai, "lead.ai");
  return {
    name: input.name.trim(), nameSource: "user", goal: input.goal, plannerAi: lead, leaderAi: lead, leaderAiSource: "user",
    leaderInstructions: input.lead.instructions ?? "",
    limits: { concurrentMembers: input.members.concurrent, totalMembers: input.members.total, delegationDepth: input.members.delegationDepth ?? 1 },
    roles: input.roles.map((role, index) => ({
      id: role.id, name: role.name.trim(), instructions: role.instructions, ai: checkedSelection(catalog, role.ai, `roles[${index}].ai`),
      permissions: { canDelegate: role.canDelegate ?? false, canCreateWorktree: role.canCreateWorktree ?? false },
      staffing: role.staffing ?? "single",
    })),
  };
}

async function findProject(context: Context, wanted: ExternalCreateInput["project"]) {
  const { projects } = await context.paseo.projects.list().catch(() => refuse("host-unavailable"));
  if ("id" in wanted) return projects.find(project => project.projectId === wanted.id) ?? refuse("project-not-found");
  const real = (path: string) => realpath(path).catch(() => null);
  const path = await real(wanted.path);
  for (const project of path ? projects : []) {
    if (project.projectRootPath && await real(project.projectRootPath) === path) return project;
  }
  return refuse("project-not-found");
}

async function primaryCheckout(context: Context, team: TeamRecord): Promise<ExternalCheckout | null> {
  const cleaned = team.primaryWorktreeCleanup;
  if (cleaned) return { branch: cleaned.branch, path: cleaned.path, state: cleaned.status === "deleted" ? "removed" : "present" };
  if (!team.workspaceId) return null;
  let workspace;
  try { workspace = await context.paseo.workspaces.ref(team.workspaceId).refresh(); }
  catch { return null; }
  return workspace?.workspaceDirectory
    ? { branch: workspace.gitRuntime?.currentBranch ?? null, path: workspace.workspaceDirectory, state: "present" }
    : { branch: null, path: null, state: "removed" };
}

async function lastWords(context: Context, agentId: string): Promise<string | null> {
  try {
    const page = await context.paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: 50, projection: "canonical" });
    return page.entries.flatMap(({ item }) => item.type === "assistant_message" ? [item.text] : []).at(-1) ?? null;
  } catch { return null; }
}

/** Whether the team as it is may be closed at all. wanted: the report the caller has read. */
function closeRefusal(record: ExternalRecord, team: TeamRecord | null, wanted: string | null): ExternalErrorCode | null {
  if (record.cancel?.stopped && team && ["paused", "starting"].includes(team.status)) return null;
  if (record.cancel || team?.status !== "completion-pending") return "not-finished";
  return wanted === reportId(record, team) ? null : "report-changed";
}

let continueStart: ((context: Context, hostId: string, teamId: string) => Promise<boolean>) | null = null;
/** For a lead that was held up in its very first turn and works again. Call it outside the team's own
 * operation queue and after its limit is cleared. False, and nothing is done, while the lead is still
 * failed or missing: starting then would put a new lead in its place. */
export function continueExternalStart(context: Context, hostId: string, teamId: string): Promise<boolean> {
  return continueStart ? continueStart(context, hostId, teamId) : Promise.resolve(false);
}

export function registerExternalTeams(server: PluginServerContext, deps: ExternalDependencies) {
  type Run = { retryStart: boolean; result: Promise<ExternalErrorCode | null> };
  const waiting = new Map<string, Run>();
  /** For what may go on after its request was answered. Since 0.23 Paseo closes a request's own
   * connection with the answer and gives the plugin one of its own; 0.22 has a single one for all. */
  const lasting = (context: Context): Context => {
    const { paseo } = server as Partial<Pick<Context, "paseo">>;
    return paseo ? { ...context, paseo } : context;
  };

  /** Carries out what was accepted for this team. A request made before a run starts is part of that
   * run. Resolves to why a close was turned down, if it was. */
  function advance(context: Context, hostId: string, teamId: string, retryStart = false): Promise<ExternalErrorCode | null> {
    const queued = waiting.get(teamId);
    if (queued) { queued.retryStart ||= retryStart; return queued.result; }
    const own = lasting(context);
    const run: Run = { retryStart, result: Promise.resolve(null) };
    waiting.set(teamId, run);
    run.result = serializeExternal("advance:" + teamId, () => {
      waiting.delete(teamId);
      return step(own, hostId, teamId, run.retryStart);
    });
    // Most callers do not wait for it.
    run.result.catch(error => log("could not continue", error));
    return run.result;
  }

  async function step(context: Context, hostId: string, teamId: string, retryStart: boolean): Promise<ExternalErrorCode | null> {
    const record = await readExternalRecord(teamId);
    if (!record || record.endedAt) return null;
    const { store, operations } = await deps.operations(lasting(context), hostId);
    const team = await store.get(teamId);
    if (record.cancel && !record.cancel.stopped) await stop(context, record, team, store, operations);
    else if (record.close) return close(context, record, team, operations);
    else if (!record.cancel) await start(record, team, store, operations, retryStart);
    return null;
  }

  async function start(record: ExternalRecord, team: TeamRecord | null, store: TeamStore, operations: Operations, retry: boolean): Promise<void> {
    const { teamId } = record;
    const settled = async () => {
      if (record.pending || record.startProblem) await update(teamId, current => ({ ...current, pending: null, startProblem: null }));
    };
    if (team && !["draft", "starting"].includes(team.status)) return settled();
    // A failed start costs a new lead each time, so only the caller asks for another one.
    if (record.startProblem && !retry) return;
    if (await readLimit(record.hostId, teamId)) return;
    try {
      if (!team) {
        // No team and nothing to make one from: the user deleted it.
        if (!record.pending) return;
        const made = await store.create({ id: teamId, projectId: record.projectId, workspaceId: null, composition: record.pending });
        if (made.status === "not-found") return;
        team = made.team;
      }
      await settled();
      for (let conflicts = 0, waits = 0; conflicts < 3;) {
        if ((await readExternalRecord(teamId))?.cancel) return;
        // Approving again would put a new lead in place of one a limit stopped in its first turn.
        if (await readLimit(record.hostId, teamId)) return;
        const result = await operations.approve(teamId, team.revision);
        if (result.status === "error") {
          const interruption = result.code === "sdk-failed" ? teamWorkspaceInterruption(record.hostId, teamId) : null;
          // The first request may still be under way, and a workspace it finishes is found by its ID.
          if (interruption === "conflict" && waits++ < INTERRUPTION_WAITS) { await delay(INTERRUPTION_WAIT_MS); continue; }
          return await failStart(teamId, store, result.code, interruption !== null);
        }
        if (result.status !== "conflict") return;
        conflicts++;
        team = result.team;
        if (!["draft", "starting"].includes(team.status)) return;
      }
      await failStart(teamId, store, "sdk-failed");
    } catch (error) {
      log("could not start", error);
      await failStart(teamId, store, internalCode(error));
    }
  }
  async function failStart(teamId: string, store: TeamStore, internal: string, interrupted = false): Promise<void> {
    const status = (await store.get(teamId))?.status;
    if (status && !["draft", "starting"].includes(status)) return;
    const code = interrupted ? "start-interrupted" : externalCode(internal);
    // Starting again puts a new lead in place of a failed one.
    const retryable = code === "lead-unavailable" || EXTERNAL_ERRORS[code];
    await update(teamId, current => ({ ...current, startProblem: { code, retryable } }));
  }

  async function stop(context: Context, record: ExternalRecord, team: TeamRecord | null, store: TeamStore, operations: Operations): Promise<void> {
    const { teamId, hostId } = record;
    const stopped = (current: ExternalRecord): ExternalRecord => current.cancel ? { ...current, cancel: { ...current.cancel, stopped: true } } : current;
    await forgetLimits(hostId, teamId);
    if (!team) {
      if (record.pending) await update(teamId, current => ({ ...stopped(current), pending: null, endedAt: now() }));
      return;
    }
    if (team.status === "draft") await operations.command(teamId, team.revision, "cancel");
    else if (team.status === "starting") {
      if (team.leader?.agentId) await operations.sessionCommand(teamId, team.leader.id, "stop");
    } else if (["active", "completion-pending", "paused"].includes(team.status)) {
      // A pause that could not stop one session has still stopped the others, and says so with an
      // error. What counts is what Paseo tells about them afterwards.
      for (let attempt = 0; attempt < 3; attempt++) {
        const result = await operations.command(teamId, team.revision, "pause");
        if (result.status !== "conflict") break;
        team = result.team;
      }
    }
    const latest = await store.get(teamId);
    const rests = !latest || ["closing", "closed", "cancelled"].includes(latest.status) ||
      ["paused", "starting"].includes(latest.status) && teamRests(latest, await readLiveSessions(context.paseo, latest));
    if (rests) await update(teamId, stopped);
  }

  async function close(context: Context, record: ExternalRecord, team: TeamRecord | null, operations: Operations): Promise<ExternalErrorCode | null> {
    const { teamId } = record;
    if (!team || ["closed", "cancelled"].includes(team.status)) return null;
    if (team.status === "closing") { await operations.refreshTeam(teamId, false); return null; }
    let refused: ExternalErrorCode | null = "internal";
    try { refused = await closeNow(context, record, team, operations); }
    // The request is over once it is turned down; the caller sees the team as it was and may ask again.
    finally { if (refused) await update(teamId, current => ({ ...current, close: null })); }
    return refused;
  }
  async function closeNow(context: Context, record: ExternalRecord, team: TeamRecord, operations: Operations): Promise<ExternalErrorCode | null> {
    const { teamId, hostId } = record;
    const refused = closeRefusal(record, team, record.close!.reportId);
    if (refused) return refused;
    const target: TeamArchiveTarget = { hostId, kind: "team", id: teamId };
    const plan = await deps.archivePlan(context, target);
    if (plan.blockedReason === "foreign-descendants") return "other-sessions";
    if (plan.blockedReason === "busy" && record.cancel) {
      // The plan also waits for a message marked as on its way. These sessions were stopped on the
      // caller's word, so only one that really works counts.
      if (worksOnClose(record, team, await readLiveSessions(context.paseo, team))) return "sessions-working";
      if (plan.extraAgentIds.length) return "other-sessions";
      await forgetLimits(hostId, teamId);
      const result = await operations.command(teamId, team.revision, "close");
      return result.status === "saved" ? null : "sessions-working";
    }
    if (plan.blockedReason) return plan.blockedReason === "busy" ? "sessions-working" : "internal";
    await forgetLimits(hostId, teamId);
    const result = await deps.archive(context, target, plan);
    if (result.status !== "error") return null;
    if (result.code === "foreign-descendants") return "other-sessions";
    // Something moved between the plan and the lock, usually a session that went to work.
    return ["busy", "request-conflict", "invalid-state"].includes(result.code ?? "") ? "sessions-working" : externalCode(result.code ?? "");
  }

  /** Paseo's own answers where they come in time; otherwise what the record says. */
  async function view(context: Context, record: ExternalRecord): Promise<ExternalTeam> {
    const { hostId, teamId } = record;
    const { store, operations } = await deps.operations(lasting(context), hostId);
    let team = await store.get(teamId);
    if (!team && !record.pending && !record.endedAt) refuse("team-removed");
    if (team && !["draft", "closed", "cancelled"].includes(team.status)) {
      await within(operations.refreshTeam(teamId), 6_000, null);
      team = await store.get(teamId);
      record = await readExternalRecord(teamId) ?? record;
    }
    // A person took the team up again after it was cancelled: that decision stands.
    if (record.cancel?.stopped && team && ["active", "completion-pending"].includes(team.status))
      record = await update(teamId, current => ({ ...current, cancel: null }));
    const state = externalState(record, team);
    const nobody: LiveSessions = new Map();
    const [sessions, projects, workspace, limit] = await Promise.all([
      team ? within(readLiveSessions(context.paseo, team), 3_000, nobody) : nobody,
      within(context.paseo.projects.list().catch(() => null), 3_000, null),
      team ? within(primaryCheckout(context, team), 3_000, null) : null,
      state === "closed" ? null : readLimit(hostId, teamId),
    ]);
    const mayClose = state === "cancelled" || state === "completion-pending" && !!team && !worksOnClose(record, team, sessions);
    const [leadText, otherSessions] = await Promise.all([
      state === "active" && team?.leader?.agentId && leadIdle(team, sessions) ? within(lastWords(context, team.leader.agentId), 3_000, null) : null,
      mayClose ? within(deps.archivePlan(lasting(context), { hostId, kind: "team", id: teamId })
        .then(plan => plan.blockedReason === "foreign-descendants", () => false), 3_000, false) : false,
    ]);
    const projectPath = projects?.projects.find(project => project.projectId === record.projectId)?.projectRootPath ?? null;
    return externalTeamView({ record, team, sessions, projectPath, workspace, limit, leadText, otherSessions });
  }

  type Caller = { program: ExternalProgram; hostId: string; context: Context };
  const hostOf = async (context: Context): Promise<string> => await ownHostId(context.paseo) ?? refuse("host-unavailable");
  function tokenOf(input: unknown): string {
    const token = input && typeof input === "object" ? (input as { token?: unknown }).token : undefined;
    return typeof token === "string" ? token : "";
  }
  function handle<S extends z.ZodType>(contract: typeof externalTeamCreate, schema: S, run: (input: z.output<S>, caller: Caller) => Promise<object>): void {
    server.handle(contract, async (input, context) => {
      try {
        // Nothing else is said to a caller whose token is not good.
        const programs = await readPrograms();
        if (!programs.enabled) refuse("disabled");
        const program = programOf(programs, tokenOf(input)) ?? refuse("unauthorized");
        if (Buffer.byteLength(JSON.stringify(input), "utf8") > MAX_EXTERNAL_INPUT_BYTES) refuse("invalid-input", []);
        const parsed = schema.safeParse(input);
        if (!parsed.success) return failure(new Refusal("invalid-input", invalidFields(parsed.error)));
        return { status: "ok", ...await run(parsed.data, { program, context, hostId: await hostOf(context) }) };
      } catch (error) { return failure(error); }
    });
  }
  /** The request's own team. One this program did not make does not exist for it. */
  async function own({ program, hostId, context }: Caller, requestId: string): Promise<ExternalRecord> {
    const teamId = externalTeamId(hostId, program.id, requestId);
    const record = await readExternalRecord(teamId);
    if (record) return record;
    const { store } = await deps.operations(lasting(context), hostId);
    return refuse(await store.get(teamId) ? "record-lost" : "not-found");
  }

  server.handle(externalInfo, async (input, context) => {
    try {
      const parsed = ExternalInfoInputSchema.safeParse(input ?? {});
      if (!parsed.success) return failure(new Refusal("invalid-input", invalidFields(parsed.error)));
      const programs = await readPrograms();
      const program = parsed.data.token ? programOf(programs, parsed.data.token) : null;
      return {
        status: "ok", versions: [...EXTERNAL_CONTRACT_VERSIONS], enabled: programs.enabled, program: program && { name: program.name },
        features: limitFeatures(context.paseo), hostId: await hostOf(context),
      } satisfies ExternalInfo;
    } catch (error) { return failure(error); }
  });

  handle(externalTeamCreate, ExternalCreateInputSchema, async (input, caller) => {
    const { program, hostId, context } = caller;
    // A relative one would be looked up from wherever the daemon was started.
    if ("path" in input.project && !isAbsolute(input.project.path)) refuse("invalid-input", ["project.path"]);
    const { token: _token, ...content } = input;
    const digest = contentDigest(content);
    const teamId = externalTeamId(hostId, program.id, input.requestId);
    // One at a time per program, so that two requests cannot both take the last place.
    const { record, created } = await serializeExternal("create:" + program.id, async () => {
      const existing = await readExternalRecord(teamId);
      if (existing) return existing.digest === digest ? { record: existing, created: false } : refuse("request-conflict");
      const { store } = await deps.operations(lasting(context), hostId);
      if (await store.get(teamId)) refuse("record-lost");
      const project = await findProject(context, input.project);
      const composition = checkedComposition(await readProviderCatalog(context.paseo, project.projectRootPath), input);
      // The records first: a team that starts in between is then still counted by what it is made from.
      const records = await listExternalRecords();
      const { teams } = await store.list();
      const open = records.filter(other => other.programId === program.id && other.hostId === hostId && !other.endedAt &&
        (other.pending || teams.some(team => team.id === other.teamId && !["closed", "cancelled"].includes(team.status))));
      if (open.length >= MAX_OPEN_EXTERNAL_TEAMS) refuse("team-limit");
      // Stored before the team is made: whatever cuts this off, the same request finds it again.
      const made = await writeExternalRecord({
        version: 1, teamId, hostId, programId: program.id, requestId: input.requestId, digest, profiles: input.profiles, acceptedAt: now(),
        projectId: project.projectId, name: composition.name, pending: composition,
        endedAt: null, startProblem: null, cancel: null, close: null, reports: 0, messages: [],
      });
      return { record: made, created: true };
    });
    const team = await view(context, record);
    if (team.state === "starting") void advance(context, hostId, teamId, true).catch(() => {});
    return { created, team };
  });

  handle(externalTeamStatus, ExternalTeamInputSchema, async (input, caller) => {
    const record = await own(caller, input.requestId);
    const team = await view(caller.context, record);
    if (["starting", "cancelling", "closing"].includes(team.state)) void advance(caller.context, caller.hostId, record.teamId).catch(() => {});
    return { team };
  });

  handle(externalTeamCancel, ExternalTeamInputSchema, async (input, caller) => {
    const accepted = await own(caller, input.requestId);
    const { teamId } = accepted;
    const before = await view(caller.context, accepted);
    // A session a person set to work in a cancelled team is stopped by cancelling again.
    if (before.state === "cancelled" ? !before.close.blockedBy.includes("sessions-working") : ["closing", "closed"].includes(before.state)) return { team: before };
    const record = await update(teamId, current => current.cancel && !current.cancel.stopped || current.close || current.endedAt ? current
      : { ...current, cancel: { at: now(), stopped: false } });
    void advance(caller.context, caller.hostId, teamId).catch(() => {});
    return { team: await view(caller.context, record) };
  });

  handle(externalTeamClose, ExternalCloseInputSchema, async (input, caller) => {
    const { context, hostId } = caller;
    const accepted = await own(caller, input.requestId);
    const { teamId } = accepted;
    const before = await view(context, accepted);
    if (before.state === "closed") return { team: before };
    if (before.state !== "closing") {
      const wanted = input.reportId ?? null;
      const { store } = await deps.operations(lasting(context), hostId);
      const refused = closeRefusal(await own(caller, input.requestId), await store.get(teamId), wanted) ?? before.close.blockedBy[0];
      if (refused) refuse(refused);
      await update(teamId, current => ({ ...current, close: { at: now(), reportId: wanted } }));
    }
    const refused = await within(advance(context, hostId, teamId), 5_000, null);
    if (refused) refuse(refused);
    return { team: await view(context, await own(caller, input.requestId)) };
  });

  handle(externalTeamMessage, ExternalMessageInputSchema, async (input, caller) => {
    const { context, hostId } = caller;
    const { teamId } = await own(caller, input.requestId);
    // A slow send goes on by itself; the same request finds out how it ended.
    const sending = serializeExternal("message:" + teamId, () => deliver(lasting(context), hostId, teamId, input.messageId, input.text));
    sending.catch(() => {});
    const delivery = await within(sending, 12_000, "unconfirmed" as const);
    return { delivery, team: await view(context, await own(caller, input.requestId)) };
  });

  async function deliver(context: Context, hostId: string, teamId: string, messageId: string, text: string): Promise<"accepted" | "already-accepted" | "unconfirmed"> {
    const digest = createHash("sha256").update(text).digest("hex");
    const known = (await readExternalRecord(teamId) ?? refuse("record-lost")).messages.find(message => message.id === messageId);
    if (known && known.digest !== digest) refuse("message-conflict");
    if (known?.state === "accepted") return "already-accepted";
    const paseoId = (attempt: number) => "ext-" + createHash("sha256").update(JSON.stringify([teamId, messageId, attempt])).digest("hex").slice(0, 40);
    const note = (state: "sending" | "accepted" | null, attempt: number) => update(teamId, current => ({
      ...current, messages: [...current.messages.filter(message => message.id !== messageId), ...(state ? [{ id: messageId, digest, state, attempt }] : [])],
    }));

    const { store, operations } = await deps.operations(lasting(context), hostId);
    await operations.refreshTeam(teamId, false);
    const record = await readExternalRecord(teamId) ?? refuse("record-lost");
    const team = await store.get(teamId) ?? refuse(record.endedAt ? "team-ended" : record.pending ? "not-ready" : "team-removed");
    const lead = team.leader;
    let attempt = known?.attempt ?? 0;
    if (known && lead?.agentId) {
      // It may have arrived although nobody said so. Sending it again then would leave the session
      // marked as at work: Paseo starts no turn for a message it already has.
      const fate = await findTeamMessage(context.paseo, lead.agentId, { id: paseoId(attempt), digest });
      if (fate === "delivered") { await note("accepted", attempt); return "already-accepted"; }
      if (fate === "refused") attempt++;
      // At work it may be on this very message. At rest, the same ID again is what Paseo expects.
      else if (teamWorks({ ...team, members: [], previousLeaders: [], leader: { ...lead, pendingMessage: null } }, await readLiveSessions(context.paseo, team))) return "unconfirmed";
    }
    const state = externalState(record, team);
    if (["cancelling", "cancelled", "closing", "closed"].includes(state)) refuse("team-ended");
    if (lead && await limitHolds(hostId, teamId, lead.id)) refuse("limit-waiting");
    if (state === "starting") refuse("not-ready");
    if (state === "paused") refuse("team-paused");
    if (!lead?.agentId || ["missing", "archived", "removed"].includes(lead.status)) return refuse("lead-unavailable");

    await note("sending", attempt);
    const result = await operations.send(teamId, lead.id, text, paseoId(attempt));
    if (result.status === "saved") { await note("accepted", attempt); return "accepted"; }
    const latest = await store.get(teamId);
    const held = latest?.leader?.pendingMessage;
    if (held?.id === paseoId(attempt)) {
      if (!held.acknowledged) return "unconfirmed";
      await note("accepted", attempt);
      return "accepted";
    }
    // Nothing holds it, so it was turned down before Paseo took it.
    await note(null, attempt);
    if (result.status !== "error") return refuse("host-unavailable");
    if (result.code === "invalid-state") refuse(latest?.status === "paused" ? "team-paused" : latest?.status === "active" ? "internal" : "team-ended");
    return refuse(externalCode(result.code));
  }

  const continueThis = async (context: Context, hostId: string, teamId: string): Promise<boolean> => {
    const record = await readExternalRecord(teamId);
    if (!record || record.cancel || record.close || await readLimit(hostId, teamId)) return false;
    const { store, operations } = await deps.operations(lasting(context), hostId);
    await operations.refreshTeam(teamId, false);
    const team = await store.get(teamId);
    if (team?.status !== "starting" || !team.leader || !["idle", "running", "blocked"].includes(team.leader.status)) return false;
    await advance(context, hostId, teamId, true);
    return (await store.get(teamId))?.status === "active";
  };
  continueStart = continueThis;

  /** Goes on with what was accepted and then cut off, also when no program asks any more. */
  async function resume(context: Context, hostId: string): Promise<void> {
    const records = (await listExternalRecords()).filter(record => record.hostId === hostId && !record.endedAt);
    if (!records.length) return;
    const { teams } = await (await deps.operations(lasting(context), hostId)).store.list();
    for (const record of records) {
      const status = teams.find(team => team.id === record.teamId)?.status;
      if (status === "closed" || status === "cancelled") continue;
      const startCut = !record.cancel && !record.startProblem && (record.pending !== null || status === "draft" || status === "starting");
      if (record.cancel && !record.cancel.stopped || record.close || startCut) void advance(context, hostId, record.teamId).catch(() => {});
    }
  }
  /** A person went on with the team in the app: a finished cancel no longer lets the program close it. */
  async function takenUp(teamId: string): Promise<void> {
    if ((await readExternalRecord(teamId))?.cancel?.stopped) await update(teamId, current => ({ ...current, cancel: null }));
  }
  return { resume, takenUp, stop() { if (continueStart === continueThis) continueStart = null; } };
}
