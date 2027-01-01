// Continues the sessions of teams other programs made after a usage limit: on the next allowed profile
// where Paseo can move a session, otherwise on the same one once the limit renews. Where nobody says when
// that is, it is tried after an hour and then less and less often. Teams a person made
// have no policy (external-policy.ts) and are never touched. What to do is decided in limit-plan.ts.
//
// Every step is saved before it is taken, and right before Paseo is asked, under the team's lock, the
// policy, the saved step and the session itself are read again. If anything changed, nothing is done.
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import type { TeamRecord } from "../../shared/team/model";
import type { ExternalTeamPolicy } from "./external-policy";
import { serializeExternal } from "./external-store";
import { readLimitStop, resetFromUsage } from "./limit-detect";
import { advanceSession, continueMessage, continueMessageId, decide, nextLook, recordFinished, recordStop, withoutSession, type LimitedSession, type LimitFile } from "./limit-plan";
import { lookAtSession, type SessionLook } from "./limit-session";
import { changeLimitFile, deleteLimitFile, listLimitedTeams, readLimitFile } from "./limit-store";
import type { createTeamOperations } from "./operations";
import type { CatalogProvider } from "./provider-catalog";
import { canSwitchProfile, plannedAgentId } from "./sessions";
import type { createTeamStore } from "./store";
import { verifiedSession } from "./tools";

type Context = Pick<PluginHandlerContext, "paseo">;
type Paseo = Context["paseo"];

export interface LimitDependencies {
  hostId(paseo: Paseo): Promise<string | null>;
  team(context: Context): Promise<{ store: ReturnType<typeof createTeamStore>; operations: Pick<ReturnType<typeof createTeamOperations>, "switchLimited" | "continueLimited"> }>;
  policy(hostId: string, teamId: string): Promise<ExternalTeamPolicy | null>;
  catalog(context: Context, team: TeamRecord): Promise<CatalogProvider[]>;
  usage(): Promise<unknown>;
  /** Not under a team's lock. False while the lead is not running yet. */
  continueStart(context: Context, hostId: string, teamId: string): Promise<boolean>;
  now?(): number;
  delays?: Partial<typeof DELAYS>;
}

export const DELAYS = {
  /** Paseo reports the end of a turn a moment before the session is at rest. */
  settle: 1_000,
  retry: 5_000,
  retryMax: 60_000,
  /** Also finds what no event reports: a profile changed by hand, a team that goes on after a pause. */
  sweep: 10 * 60_000,
};
/** About ten minutes of looks that say nothing. */
const MAX_UNCLEAR = 14;
/** Refusals that mean this session's work went on elsewhere or cannot go on at all. */
const OVER = ["role-has-member", "session-unavailable", "member-unavailable", "agent-unavailable"];

const hasEnded = (team: TeamRecord) => team.status === "closed" || team.status === "cancelled";

export function createLimitRunner(deps: LimitDependencies) {
  const now = deps.now ?? Date.now;
  const delays = { ...DELAYS, ...deps.delays };
  let context: Context | null = null;
  let started = false, stopped = false, hasOwn = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const due = new Map<string, number>();

  function schedule(teamId: string, at: number | null) {
    if (at === null) due.delete(teamId); else due.set(teamId, at);
    arm();
  }
  function arm() {
    if (timer) clearTimeout(timer);
    timer = null;
    if (stopped || !due.size) return;
    timer = setTimeout(() => {
      timer = null;
      for (const [teamId, at] of [...due]) if (at <= now()) { due.delete(teamId); void run(teamId); }
      arm();
    }, Math.max(0, Math.min(Math.min(...due.values()) - now(), delays.sweep)));
    timer.unref?.();
  }

  /** One look at a time per team. */
  function run(teamId: string): Promise<void> {
    return serializeExternal("limit-run:" + teamId, async () => {
      if (stopped || !context) return;
      let next: number | null;
      try { next = await lookAtTeam(context, teamId); }
      // Whatever cannot be read is not acted on, and is looked at again. So is a daemon still starting.
      catch { next = now() + delays.retryMax; }
      if (next !== null) schedule(teamId, Math.min(next, due.get(teamId) ?? Infinity));
    });
  }

  async function lookAtTeam(context: Context, teamId: string): Promise<number | null> {
    const file = await readLimitFile(teamId);
    if (!file) return null;
    const hostId = await deps.hostId(context.paseo);
    if (!hostId) throw new Error("host-unavailable");
    if (file.hostId !== hostId) return null;
    const policy = await deps.policy(file.hostId, teamId);
    const { store } = await deps.team(context);
    const team = await store.get(teamId);
    if (!policy || !team || hasEnded(team)) { await deleteLimitFile(teamId); return null; }
    if (!file.sessions.length) return null;
    // Paused, or no longer allowed: what is recorded stays, in case the user lets the team go on.
    if (!policy.automatic) return now() + delays.sweep;
    let next: number | null = null;
    for (const { sessionId } of file.sessions) {
      const at = await advance(context, file.hostId, teamId, sessionId);
      if (at !== null) next = Math.min(at, next ?? Infinity);
    }
    return next;
  }

  /** Takes a session as far as it goes now, and says when to look again. */
  async function advance(context: Context, hostId: string, teamId: string, sessionId: string): Promise<number | null> {
    const agentId = plannedAgentId(hostId, teamId, sessionId);
    const canSwitch = canSwitchProfile(context.paseo);
    const { store, operations } = await deps.team(context);
    // A profile that refuses is left out from then on, so this ends; the bound is for what is not foreseen.
    for (let round = 0; round < 30; round++) {
      const file = await readLimitFile(teamId);
      const session = file?.sessions.find(entry => entry.sessionId === sessionId);
      const team = await store.get(teamId);
      if (!file || !session || !team || stopped) return null;
      const put = (change: Partial<LimitedSession>) => changeLimitFile(hostId, teamId, latest => advanceSession(latest, session, { ...session, unclear: 0, ...change }));
      const drop = () => changeLimitFile(hostId, teamId, latest => advanceSession(latest, session, session) && withoutSession(latest, sessionId));
      const again = () => now() + Math.min(delays.retryMax, delays.retry * 2 ** Math.min(session.unclear, 10));
      const unclear = async () => {
        if (session.unclear < MAX_UNCLEAR) await put({ unclear: session.unclear + 1 });
        else await put({ step: "person", reason: session.target ? "switch-failed" : "reset-unknown", resumeAt: null, target: null, retryAt: null });
        return session.unclear < MAX_UNCLEAR ? again() : now() + delays.sweep;
      };

      if (session.step === "sent") {
        if (team.status !== "starting") return null;
        return await deps.continueStart(context, hostId, teamId).catch(() => false) ? null : now() + delays.retry;
      }
      const look = await lookAtSession(context.paseo, agentId, session);
      if (look.state === "continued") { await put({ step: "sent" }); continue; }
      if (look.state === "moved-on") { await drop(); return null; }
      if (look.state === "unclear") return unclear();
      const still = async () => {
        const policy = await deps.policy(hostId, teamId);
        const latest = (await readLimitFile(teamId))?.sessions.find(entry => entry.sessionId === sessionId);
        return !stopped && !!policy?.automatic && latest?.turnId === session.turnId && latest.step === session.step &&
          (session.step !== "switch" || policy.profiles.some(profile => profile.id === session.target?.providerId)) &&
          (await lookAtSession(context.paseo, agentId, session)).state === "as-left";
      };

      if (session.step === "switch" && session.target) {
        // Taken before a restart, or by the user, to the same profile.
        if (look.running.providerId === session.target.providerId) { await put({ step: "send" }); continue; }
        const allowed = await deps.policy(hostId, teamId);
        if (!allowed?.automatic) return now() + delays.sweep;
        if (!allowed.profiles.some(profile => profile.id === session.target!.providerId)) { await put({ step: "found", target: null }); continue; }
        const result = await operations.switchLimited(teamId, sessionId, session.target, still);
        const after = await lookAtSession(context.paseo, agentId, session);
        if (after.state === "as-left" && after.running.providerId === session.target.providerId) { await put({ step: "send" }); continue; }
        if (result.status === "error" && result.code === "invalid-state") return now() + delays.sweep;
        if (after.state !== "as-left") return unclear();
        if (result.status !== "error" || result.code === "request-conflict") return unclear();
        console.warn(`[atrium] team: could not move a session to the next profile: team ${teamId}, session ${sessionId}, ${result.code}`);
        await put({ step: "found", target: null, refused: [...session.refused, session.target.providerId] });
        continue;
      }
      if (session.step === "send") {
        const result = await operations.continueLimited(teamId, sessionId, continueMessage(session), continueMessageId(session), still);
        if (result.status === "saved") { await put({ step: "sent" }); continue; }
        const code = result.status === "error" ? result.code : "";
        if (OVER.includes(code)) { await drop(); return null; }
        if (code === "invalid-state") return now() + delays.sweep;
        // Members at work, or an earlier message still unsettled: this is not a doubtful look.
        if (code === "concurrent-limit" || code === "message-unconfirmed") return now() + delays.retryMax;
        // Sending may have worked without an answer. The next look finds it, or sends the same ID again.
        return unclear();
      }

      // found, wait or person
      // While a time is missing, each look asks again whether the usage reports have it by now.
      // A wait 0.56.0 wrote down says nothing about tries (undefined), so it is decided once more.
      if (session.step === "wait" && session.retryAt === null && now() < nextLook(session)!) return Math.min(nextLook(session)!, now() + delays.sweep);
      if (session.step === "person" && session.reason !== "reset-unknown" && !session.retryAt) return now() + delays.sweep;
      const policy = await deps.policy(hostId, teamId);
      if (!policy?.automatic) return now() + delays.sweep;
      let catalog: CatalogProvider[] = [];
      if (canSwitch || !session.resetsAt) {
        try { catalog = await deps.catalog(context, team); }
        catch {
          const due = nextLook(session) ?? 0;
          // Only asked ahead of time: what it waits for stands.
          if (canSwitch) return due > now() ? Math.min(due, now() + delays.sweep) : unclear();
        }
      }
      let current = session;
      const learned: LimitFile["profiles"] = {};
      const unknown = [...(session.resetsAt ? [] : [session.profile]),
        ...(canSwitch ? policy.profiles.map(profile => profile.id).filter(id => id !== session.profile && file.profiles[id]?.resetsAt === null) : [])];
      const reports = unknown.length ? await deps.usage().catch(() => null) : null;
      for (const id of unknown) {
        const resetsAt = resetFromUsage(reports, { id, label: catalog.find(provider => provider.id === id)?.label ?? id }, new Date(now()));
        if (!resetsAt) continue;
        learned[id] = { ...(file.profiles[id] ?? { observedAt: session.observedAt }), resetsAt };
        if (id === session.profile) current = { ...session, resetsAt };
      }
      if (current.resetsAt && !file.profiles[session.profile]) learned[session.profile] = { observedAt: session.observedAt, resetsAt: current.resetsAt };
      const decision = decide({ ...file, profiles: { ...file.profiles, ...learned } }, current, { now: new Date(now()), canSwitch, profiles: policy.profiles, catalog, running: look.running });
      await changeLimitFile(hostId, teamId, latest => {
        const next = advanceSession(latest, session, { ...current, unclear: 0, ...decision });
        // A stop or a finished turn that was recorded since knows better.
        const still = Object.entries(learned).filter(([id]) => latest.profiles[id]?.observedAt === file.profiles[id]?.observedAt);
        return next && { ...next, profiles: { ...next.profiles, ...Object.fromEntries(still) } };
      });
      if (decision.step === "wait" || decision.step === "person")
        return Math.max(now() + delays.retry, Math.min(nextLook({ ...current, ...decision }) ?? Infinity, now() + delays.sweep));
    }
    return now() + delays.sweep;
  }

  /** Paseo 0.22 hands a plugin its connection only with an event or a request, so after a restart
   * waiting sessions are found again with the first of these. */
  function wake(from: Context, lasting = false) {
    // A connection given with a request can end with it or lack permissions; the plugin's own does not.
    if (!hasOwn || lasting) context = from;
    hasOwn ||= lasting;
    if (started || stopped) return;
    started = true;
    void sweep();
  }
  async function sweep(): Promise<void> {
    try { for (const teamId of await listLimitedTeams()) schedule(teamId, now()); }
    catch { started = false; }
  }

  type HookAgent = Parameters<typeof verifiedSession>[0] & { provider: string };
  async function turnEnded(event: { agent: HookAgent; turnId: string | null; outcome: { kind: string; error?: { code?: string; message: string } } }, from: Context): Promise<void> {
    const { agent, turnId, outcome } = event;
    if (!turnId || !agent.metadata["atrium.team.session"]) return;
    const { store } = await deps.team(from);
    const found = await verifiedSession(agent, store);
    if (!found || (found.team.leader?.id !== found.session.id && !found.team.members.some(member => member.id === found.session.id))) return;
    const { team, session } = found;
    if (hasEnded(team)) return;
    const policy = await deps.policy(team.hostId, team.id);
    if (!policy) return;
    const at = new Date(now());
    const stop = outcome.kind === "failed" && outcome.error ? readLimitStop(outcome.error, at) : null;
    if (stop && policy.automatic) {
      await changeLimitFile(team.hostId, team.id, file => recordStop(file, { sessionId: session.id, turnId, profile: agent.provider, resetsAt: stop.resetsAt, at }));
      schedule(team.id, now() + delays.settle);
      return;
    }
    const file = await readLimitFile(team.id);
    if (!file) return;
    if (outcome.kind === "completed") await changeLimitFile(team.hostId, team.id, latest => recordFinished(latest, session.id, agent.provider));
    else if (file.sessions.some(entry => entry.sessionId === session.id)) await changeLimitFile(team.hostId, team.id, latest => withoutSession(latest, session.id));
    if (outcome.kind === "completed" && team.status === "starting" && team.leader?.id === session.id) await deps.continueStart(from, team.hostId, team.id);
  }

  return {
    wake,
    turnEnded,
    /** Somebody started a turn: look soon whether a stopped session is still Atrium's to continue. */
    async turnStarted(agent: HookAgent): Promise<void> {
      if (!agent.metadata["atrium.team.session"]) return;
      const { store } = await deps.team(context!);
      const found = await verifiedSession(agent, store);
      const file = found && await readLimitFile(found.team.id);
      if (file?.sessions.some(entry => entry.sessionId === found!.session.id && entry.step !== "sent")) schedule(found!.team.id, now() + delays.settle);
    },
    run,
    stop() { stopped = true; if (timer) clearTimeout(timer); timer = null; due.clear(); },
  };
}

/** Best effort: a limit that cannot be handled must never disturb the turn that reported it. */
export function registerLimits(server: PluginServerContext, runner: ReturnType<typeof createLimitRunner>): () => void {
  const quietly = async (work: () => Promise<void>) => {
    try { await work(); }
    catch (error) { console.warn("[atrium] team: usage limit not handled:", error instanceof Error ? error.message : String(error)); }
  };
  // Paseo 0.23 gives a plugin its own connection from the start; the types this plugin builds with are older.
  const own = (server as Partial<Context>).paseo;
  if (own) runner.wake({ paseo: own }, true);
  const from = (context: Context): Context => own ? { paseo: own } : context;
  const remove = [
    server.addHook("agent.turn.before", async ({ agent }, context) => { runner.wake(from(context)); await quietly(() => runner.turnStarted(agent)); }),
    server.addHook("agent.turn.after", async (event, context) => { runner.wake(from(context)); await quietly(() => runner.turnEnded(event, from(context))); }),
  ];
  return () => { for (const dispose of remove) dispose(); runner.stop(); };
}
