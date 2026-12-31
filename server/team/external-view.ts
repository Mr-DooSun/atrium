// A team as the program that made it sees it: docs/external-team-api.md, section 7. Built from the
// team record, what is stored about the request and what Paseo says about each session right now.
// Internal fields never pass through by themselves; every field is named here.
import { createHash } from "node:crypto";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { hasRunningBackgroundWork } from "../../shared/background-work";
import {
  EXTERNAL_ERRORS, MAX_QUESTION_TEXT, type ExternalCheckout, type ExternalErrorCode, type ExternalLimit, type ExternalQuestion,
  type ExternalSession, type ExternalTeam, type ExternalTeamState,
} from "../../shared/team/external-rpc";
import type { TeamRecord } from "../../shared/team/model";
import type { ExternalRecord } from "./external-store";
import { sessionEntries } from "./operations";
import { teamSessionStatus } from "./sessions";

type Paseo = PluginHandlerContext["paseo"];
type Snapshot = NonNullable<Awaited<ReturnType<ReturnType<Paseo["agents"]["ref"]>["refresh"]>>>["agent"];
type Entry = ReturnType<typeof sessionEntries>[number];
/** Sessions Paseo answered for. One that is absent here is known from the record only. */
export type LiveSessions = ReadonlyMap<string, Snapshot>;

const ENDED = ["archived", "removed", "cancelled"];
const unended = (team: TeamRecord) => sessionEntries(team).filter(({ session }) => !ENDED.includes(session.status));

export async function readLiveSessions(paseo: Paseo, team: TeamRecord): Promise<LiveSessions> {
  const found = new Map<string, Snapshot>();
  await Promise.all(unended(team).map(async ({ session }) => {
    if (!session.agentId) return;
    const agent = (await paseo.agents.ref(session.agentId).refresh().catch(() => null))?.agent;
    if (agent) found.set(session.id, agent);
  }));
  return found;
}

const statusOf = ({ session }: Entry, sessions: LiveSessions) => {
  const agent = sessions.get(session.id);
  return agent ? teamSessionStatus(agent) : session.status;
};

/** Whether a session works, waits for a person or may be about to start. */
export function teamWorks(team: TeamRecord, sessions: LiveSessions): boolean {
  return unended(team).some(entry => {
    const status = statusOf(entry, sessions);
    return ["running", "blocked", "creating"].includes(status) || (!!entry.session.pendingMessage && !["archived", "missing"].includes(status));
  });
}

/** The same after everything was told to stop: a message still marked as on its way starts nothing by
 * itself, and a launch that made no session is over. */
export function teamRests(team: TeamRecord, sessions: LiveSessions): boolean {
  return !unended(team).some(entry => entry.session.agentId && ["running", "blocked"].includes(statusOf(entry, sessions)));
}

/** What keeps a team that may otherwise be closed from being closed now. */
export const worksOnClose = (record: ExternalRecord, team: TeamRecord, sessions: LiveSessions): boolean =>
  record.cancel ? !teamRests(team, sessions) : teamWorks(team, sessions);

export function reportId(record: ExternalRecord, team: TeamRecord): string | null {
  if (team.completionReport === null) return null;
  return "report-" + createHash("sha256").update(JSON.stringify([team.id, record.reports, team.completionReport])).digest("hex").slice(0, 32);
}

export function externalState(record: ExternalRecord, team: TeamRecord | null): ExternalTeamState {
  if (!team) return record.endedAt ? "closed" : record.cancel ? "cancelling" : "starting";
  if (team.status === "closed" || team.status === "cancelled") return "closed";
  if (team.status === "closing" || record.close) return "closing";
  if (record.cancel) return record.cancel.stopped ? "cancelled" : "cancelling";
  return team.status === "draft" ? "starting" : team.status;
}

const cut = (text: string) => text.length > MAX_QUESTION_TEXT ? text.slice(0, MAX_QUESTION_TEXT - 1) + "…" : text;

/** The questions a session put to the person, as its AI app words them. */
function askedQuestions(input: unknown): { text: string; options: string[] }[] {
  const questions = (input as { questions?: unknown } | undefined)?.questions;
  if (!Array.isArray(questions)) return [];
  return questions.flatMap((question: { question?: unknown; options?: unknown } | null) => typeof question?.question !== "string" ? [] : [{
    text: question.question,
    options: Array.isArray(question.options)
      ? question.options.flatMap((option: { label?: unknown } | null) => typeof option?.label === "string" ? [option.label] : []) : [],
  }]);
}

function questionsOf(sessionId: string, agent: Snapshot): ExternalQuestion[] {
  return agent.pendingPermissions.map(request => {
    const kind = request.kind === "question" || request.kind === "plan" ? request.kind : "permission";
    const asked = kind === "question" ? askedQuestions(request.input) : [];
    const text = asked.length ? asked.map(question => question.text).join("\n\n")
      : [request.title ?? request.name, request.description].filter(Boolean).join("\n\n");
    // Several questions at once have several lists of answers; one flat list would mix them up.
    const options = asked.length === 1 ? asked[0]!.options : asked.length ? [] : (request.actions ?? []).map(action => action.label);
    return { id: request.id, kind, sessionId, text: cut(text), options: options.slice(0, 20).map(cut) };
  });
}

/** Nothing in the team works and the lead has not reported: it asked something in words, or just stopped. */
export function leadIdle(team: TeamRecord, sessions: LiveSessions): boolean {
  if (team.status !== "active" || !team.leader || teamWorks(team, sessions)) return false;
  const lead = sessions.get(team.leader.id);
  return !!lead && teamSessionStatus(lead) === "idle" && !team.members.some(member => member.status === "queued") &&
    ![...sessions.values()].some(hasRunningBackgroundWork);
}

const SESSION_STATUS: Record<string, ExternalSession["status"]> = {
  queued: "queued", creating: "starting", "creation-failed": "failed", running: "working", blocked: "waiting", idle: "idle",
  failed: "failed", missing: "missing", archived: "ended", removed: "ended", cancelled: "ended",
};
const WORKTREE_STATE: Record<string, ExternalCheckout["state"]> = {
  queued: "pending", creating: "pending", "creation-failed": "pending", created: "present", retained: "present", deleted: "removed",
};

export interface ExternalViewInput {
  record: ExternalRecord;
  team: TeamRecord | null;
  sessions: LiveSessions;
  projectPath: string | null;
  workspace: ExternalCheckout | null;
  limit: ExternalLimit | null;
  /** The lead's last words, read only while leadIdle. */
  leadText: string | null;
  /** Sessions of somebody else hang under the team's own. */
  otherSessions: boolean;
}

export function externalTeamView({ record, team, sessions, projectPath, workspace, limit, leadText, otherSessions }: ExternalViewInput): ExternalTeam {
  const state = externalState(record, team);
  const counts = { todo: 0, in_progress: 0, blocked: 0, review: 0, done: 0, dropped: 0 };
  for (const task of team?.tasks ?? []) counts[task.status]++;

  const closable = state === "completion-pending" || state === "cancelled";
  const blockedBy: ExternalErrorCode[] = [];
  if (closable) {
    if (team && worksOnClose(record, team, sessions)) blockedBy.push("sessions-working");
    if (otherSessions) blockedBy.push("other-sessions");
  } else if (state !== "closing" && state !== "closed") blockedBy.push("not-finished");

  const questions = team ? unended(team).flatMap(({ session }) => {
    const agent = sessions.get(session.id);
    return agent && !agent.archivedAt ? questionsOf(session.id, agent) : [];
  }) : [];
  if (state === "active" && team?.leader && leadIdle(team, sessions)) {
    const text = leadText ?? "";
    const id = createHash("sha256").update(JSON.stringify([team.leader.id, text])).digest("hex").slice(0, 32);
    questions.push({ id: "lead-idle-" + id, kind: "lead-idle", sessionId: team.leader.id, text: cut(text), options: [] });
  }

  const problem = record.startProblem;
  const report = team && reportId(record, team);
  return {
    requestId: record.requestId,
    teamId: record.teamId,
    name: team?.composition.name ?? record.name,
    project: { id: record.projectId, path: projectPath },
    state,
    outcome: state !== "closed" ? null : team?.completionReport ? "completed" : record.cancel ? "cancelled" : "ended-by-user",
    // A start held up by a usage limit goes on by itself; it is no problem the caller should act on.
    startProblem: state === "starting" && problem && !limit
      ? { code: problem.code in EXTERNAL_ERRORS ? problem.code as ExternalErrorCode : "internal", retryable: problem.retryable } : null,
    createdAt: record.acceptedAt,
    updatedAt: team?.updatedAt ?? record.endedAt ?? record.acceptedAt,
    closedAt: team ? team.closedAt ?? null : record.endedAt,
    tasks: {
      total: team?.tasks.length ?? 0, counts,
      items: (team?.tasks ?? []).map(task => ({ id: task.id, title: task.title, status: task.status, sessionId: task.assigneeId })),
    },
    questions,
    report: team?.completionReport && report ? { id: report, text: team.completionReport } : null,
    workspace,
    worktrees: (team?.worktrees ?? []).filter(worktree => worktree.status !== "cancelled")
      .map(worktree => ({ branch: worktree.branch, path: worktree.path, state: WORKTREE_STATE[worktree.status] ?? "pending" })),
    sessions: (team ? sessionEntries(team) : []).filter(({ kind, session }) => kind !== "planner" && session.status !== "cancelled").map(entry => {
      const { kind, session } = entry;
      const agent = sessions.get(session.id);
      const current = agent && !agent.archivedAt ? agent : null;
      return {
        id: session.id,
        kind: kind === "member" ? "member" as const : "lead" as const,
        roleId: "roleId" in session ? session.roleId : null,
        status: SESSION_STATUS[statusOf(entry, sessions)] ?? "missing",
        profile: { requested: session.ai.providerId, actual: current?.provider ?? null, model: current?.model ?? null },
      };
    }),
    limit,
    close: { ready: closable && !blockedBy.length, blockedBy },
  };
}
