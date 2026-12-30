// What to do about a session that a usage limit stopped. No I/O: limit-runner.ts reads the session
// and the catalog, saves what is decided here, and only then acts.
import { createHash } from "node:crypto";
import { z } from "zod";
import type { ExternalLimit, ExternalProfile } from "../../shared/team/external-rpc";
import { adaptThinking, isModeUnselected } from "../../shared/team/ai-compat";
import { AiSelectionSchema, TeamIdSchema, type AiSelection } from "../../shared/team/model";
import { adaptCatalogSelection, type CatalogProvider } from "./provider-catalog";
import { LIMIT_MESSAGE_PREFIX } from "./sessions";

const time = z.iso.datetime();
/**
 * One session a limit stopped. The step is saved before it is carried out, so a restart in the middle
 * finds what was being done and checks with Paseo how far it got.
 * found: nothing decided yet. switch: moving to `target`. wait: until `resumeAt`. person: Atrium cannot
 * go on by itself. send: the word to go on is on its way. sent: it arrived, and its turn has yet to end.
 */
export const LimitedSessionSchema = z.looseObject({
  sessionId: TeamIdSchema,
  turnId: z.string().min(1),
  /** The profile that turn ran on. */
  profile: z.string().min(1),
  observedAt: time,
  resetsAt: time.nullable(),
  step: z.enum(["found", "switch", "wait", "person", "send", "sent"]),
  reason: z.enum(["all-profiles-limited", "no-allowed-profile", "switch-unsupported", "switch-failed", "reset-unknown"]).nullable(),
  resumeAt: time.nullable(),
  target: AiSelectionSchema.nullable(),
  /** Profiles this session was stopped on, this one included, since one of its turns last finished. */
  stoppedOn: z.array(z.string()),
  /** Profiles that refused the switch after this stop. */
  refused: z.array(z.string()),
  /** Looks that could not tell whether the session is still as the limit left it. */
  unclear: z.number().int().nonnegative(),
});
export type LimitedSession = z.infer<typeof LimitedSessionSchema>;

export const LimitFileSchema = z.looseObject({
  version: z.literal(1),
  hostId: z.string().min(1),
  teamId: TeamIdSchema,
  sessions: z.array(LimitedSessionSchema),
  /** Every profile a session of this team was stopped on, until one of its turns finishes there. */
  profiles: z.record(z.string(), z.looseObject({ observedAt: time, resetsAt: time.nullable() })),
});
export type LimitFile = z.infer<typeof LimitFileSchema>;

/** Providers round the time they give, so nothing is sent on the very minute. */
export const RESET_MARGIN_MS = 60_000;
const dueAt = (resetsAt: string) => Date.parse(resetsAt) + RESET_MARGIN_MS;
const isLimited = (file: LimitFile, profile: string, now: number) => {
  const limit = file.profiles[profile];
  return !!limit && (limit.resetsAt === null || now < dueAt(limit.resetsAt));
};

export function emptyLimits(hostId: string, teamId: string): LimitFile {
  return { version: 1, hostId, teamId, sessions: [], profiles: {} };
}

const withSession = (file: LimitFile, session: LimitedSession): LimitFile =>
  ({ ...file, sessions: [...file.sessions.filter(other => other.sessionId !== session.sessionId), session] });
export const withoutSession = (file: LimitFile, sessionId: string): LimitFile =>
  ({ ...file, sessions: file.sessions.filter(session => session.sessionId !== sessionId) });

/** The same turn is recorded once, however often it is reported. */
export function recordStop(file: LimitFile, stop: { sessionId: string; turnId: string; profile: string; resetsAt: string | null; at: Date }): LimitFile {
  const before = file.sessions.find(session => session.sessionId === stop.sessionId);
  if (before?.turnId === stop.turnId) return file;
  const observedAt = stop.at.toISOString();
  // Just past the stated reset is fine once for each session: several can stop together at that moment.
  // When this session already stopped on this profile and is still told a time that is over, going on
  // would only run into the limit again and again.
  const stoppedOn = before?.stoppedOn ?? [];
  const resetsAt = stoppedOn.includes(stop.profile) && stop.resetsAt && Date.parse(stop.resetsAt) <= stop.at.getTime() ? null : stop.resetsAt;
  const next = withSession(file, {
    sessionId: stop.sessionId, turnId: stop.turnId, profile: stop.profile, observedAt, resetsAt, step: "found",
    reason: null, resumeAt: null, target: null, stoppedOn: [...new Set([...stoppedOn, stop.profile])], refused: [], unclear: 0,
  });
  return { ...next, profiles: { ...next.profiles, [stop.profile]: { observedAt, resetsAt } } };
}

/** A finished turn shows that its profile has room again. */
export function recordFinished(file: LimitFile, sessionId: string, profile: string): LimitFile {
  const { [profile]: _, ...profiles } = file.profiles;
  return { ...withoutSession(file, sessionId), profiles };
}

/** Puts back a changed session unless it was cleared, replaced or moved on in the meantime. */
export function advanceSession(file: LimitFile, from: LimitedSession, to: LimitedSession): LimitFile | null {
  const current = file.sessions.find(session => session.sessionId === from.sessionId);
  return current && current.turnId === from.turnId && current.step === from.step ? withSession(file, to) : null;
}

/** What a session runs with on another allowed profile, or null if it cannot run there as it does
 * now. Everything is named, since a switch that leaves a field out resets it to a default. */
export function settingsOn(catalog: readonly CatalogProvider[], profile: ExternalProfile, running: AiSelection): AiSelection | null {
  const provider = catalog.find(entry => entry.id === profile.id);
  if (!provider) return null;
  const kept = adaptCatalogSelection(catalog, running, { ...running, providerId: profile.id }).selection;
  const model = provider.models.find(entry => profile.model !== undefined ? entry.id === profile.model
    : kept.modelId !== null ? entry.id === kept.modelId : entry.isDefault);
  if (!model) return null;
  const thinking = profile.reasoning ?? kept.thinkingOptionId;
  const modeId = profile.mode ?? modeOn(provider, kept, running);
  if (modeId === undefined || (modeId !== null && !provider.modes.some(mode => mode.id === modeId))) return null;
  return {
    providerId: profile.id, modelId: model.id,
    thinkingOptionId: adaptThinking(thinking, model.thinkingOptionIds) ?? model.defaultThinkingOptionId ?? null,
    modeId,
  };
}

/** undefined: no mode of this profile is known to match, and one is never guessed. A session whose own
 * mode is unknown may be one that asks first, so it is not moved to one that does not. */
function modeOn(provider: CatalogProvider, kept: AiSelection, running: AiSelection): string | null | undefined {
  if (!provider.modes.length) return null;
  return running.modeId === null || kept.modeId === null || isModeUnselected(kept) ? undefined : kept.modeId;
}

type Decision = Pick<LimitedSession, "step" | "reason" | "resumeAt" | "target">;

export function decide(file: LimitFile, session: LimitedSession, input: {
  now: Date; canSwitch: boolean; profiles: readonly ExternalProfile[]; catalog: readonly CatalogProvider[]; running: AiSelection;
}): Decision {
  const now = input.now.getTime();
  // Its own profile first: the session keeps its whole context there.
  if (session.resetsAt && now >= dueAt(session.resetsAt)) return { step: "send", reason: session.reason, resumeAt: session.resumeAt, target: null };
  const wait = (reason: LimitedSession["reason"], times: (string | null)[]): Decision => {
    const known = times.filter(time => time !== null).sort((a, b) => Date.parse(a) - Date.parse(b));
    return known.length ? { step: "wait", reason, resumeAt: known[0]!, target: null }
      : { step: "person", reason: reason === "switch-failed" ? reason : "reset-unknown", resumeAt: null, target: null };
  };
  if (!input.canSwitch) return wait("switch-unsupported", [session.resetsAt]);
  const usable = input.profiles.filter(profile => profile.id !== session.profile && !session.refused.includes(profile.id))
    .flatMap(profile => settingsOn(input.catalog, profile, input.running) ?? []);
  const free = usable.find(target => !isLimited(file, target.providerId, now));
  if (free) return { step: "switch", reason: null, resumeAt: null, target: free };
  return wait(usable.length ? "all-profiles-limited" : session.refused.length ? "switch-failed" : "no-allowed-profile",
    [session.resetsAt, ...usable.map(target => file.profiles[target.providerId]?.resetsAt ?? null)]);
}

/** When this session needs another look; null when only somebody else can change anything. */
export function nextLook(session: LimitedSession): number | null {
  if (session.step === "sent") return null;
  return session.step === "wait" && session.resumeAt ? dueAt(session.resumeAt) : 0;
}

/** Stable per session and stopped turn: sending it again after a restart is the same message. */
export function continueMessageId(session: Pick<LimitedSession, "sessionId" | "turnId">): string {
  return LIMIT_MESSAGE_PREFIX + createHash("sha256").update(JSON.stringify([session.sessionId, session.turnId])).digest("hex").slice(0, 40);
}

export function continueMessage(switched: boolean): string {
  return [
    `[Atrium team] A usage limit stopped your last turn before it ended. ${switched ? "This session now runs on another profile, and only a copy of its recent texts came along." : "The limit has renewed."} Go on with your work from where it stopped.`,
    "First call team_briefing without input and read every page it announces: it has your full instructions and assignment. Then read the ledger with team_tasks.",
    "The last instruction in this conversation still stands and is not sent again. Check what is already done (files, commits, messages you sent) before you repeat a step.",
  ].join("\n");
}

const STATE = { found: "switching", switch: "switching", wait: "waiting", person: "needs-person" } as const;
const stateOf = (session: LimitedSession): ExternalLimit["state"] | null =>
  session.step === "sent" ? null : session.step === "send" ? session.target ? "switching" : "waiting" : STATE[session.step];

/** Whether Atrium itself will go on with this session, so that nobody else should start it. */
export const isHeld = (file: LimitFile, sessionId: string): boolean =>
  file.sessions.some(session => session.sessionId === sessionId && ["switching", "waiting"].includes(stateOf(session) ?? ""));

/** As docs/external-team-api.md (section 9) shows it to other programs. */
export function externalLimit(file: LimitFile): ExternalLimit | null {
  const shown = file.sessions.flatMap(session => { const state = stateOf(session); return state ? [{ session, state }] : []; });
  if (!shown.length) return null;
  const states = shown.map(entry => entry.state);
  const times = shown.flatMap(entry => entry.session.resumeAt ?? []).sort((a, b) => Date.parse(a) - Date.parse(b));
  return {
    state: (["needs-person", "waiting", "switching"] as const).find(state => states.includes(state))!,
    resetsAt: times[0] ?? null,
    sessions: shown.map(({ session }) => ({ sessionId: session.sessionId, profile: session.profile, reason: session.reason, resetsAt: session.resumeAt })),
  };
}
