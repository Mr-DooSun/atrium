// team_briefing: a team session reads its own instructions again after its context was compacted.
// The text is put together from the current record each time, so a changed goal, role or rule is
// never replaced by the words the session started with. A session reads only what is its own.
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { splitTeamLaunchPrompt } from "../../shared/team/launch-prompt";
import type { TeamRecord } from "../../shared/team/model";
import { noteBriefingUse, startReading, takePage } from "./briefing-log";
import { ANSWERS_HEADING, keptAnswers } from "./launch-answers";
import { leaderPrompt, memberPrompt } from "./operations";
import { CALL_CLOSE, CALL_OPEN } from "./remote-protocol";
import { readSessionMessages, type SessionMessage, type SessionMessages } from "./session-messages";
import { plannedAgentId } from "./sessions";

type Paseo = PluginHandlerContext["paseo"];

export const BRIEFING_TOOL = "team_briefing";
export const BriefingInputSchema = z.strictObject({
  page: z.number().int().min(1).max(1000).optional(),
  read: z.enum(["user-messages", "team-messages", "origin"]).optional(),
  messageId: z.string().min(1).max(256).optional(),
});
export type BriefingInput = z.infer<typeof BriefingInputSchema>;
export const BRIEFING_DESCRIPTION = "Read your own team instructions again in full: the user's messages to you, the goal, your instructions and assignment, and the team rules. Call it without input first after your context was compacted, and read every page it announces. read lists all messages from the user or from the team, or (lead) the context the team was created from; messageId gives one message in full.";

/** Codex cuts a tool result at 10,000 tokens and a host without Atrium gets at most 12,000
 * characters of JSON (remote-protocol.ts). Korean takes about one token per character, English a
 * quarter; counting ASCII as half keeps a page well below both. */
const MAX_PAGE_WEIGHT = 6_000;
const MAX_PAGE_JSON = 11_000;
const HEADER_ROOM = 200;

function weightOf(text: string): number {
  let weight = 0;
  for (let index = 0; index < text.length; index++) weight += text.charCodeAt(index) < 128 ? 0.5 : 1;
  return weight;
}

/** Cuts at line ends, and inside a line only when that line alone is too long for a page. */
function cutPages(text: string): string[] {
  const pages: string[] = [];
  let page = "", weight = 0, json = 0;
  const flush = () => { if (page.trim()) pages.push(page.trimEnd()); page = ""; weight = 0; json = 0; };
  const add = (part: string) => {
    const partWeight = weightOf(part), partJson = JSON.stringify(part).length;
    if (weight + partWeight > MAX_PAGE_WEIGHT - HEADER_ROOM || json + partJson > MAX_PAGE_JSON - HEADER_ROOM) flush();
    page += part; weight += partWeight; json += partJson;
  };
  for (const line of text.split(/(?<=\n)/)) {
    const characters = Array.from(line);
    // A piece this short fits any page, whatever it is made of.
    for (let from = 0; from < characters.length; from += 800) add(characters.slice(from, from + 800).join(""));
  }
  flush();
  return pages.length ? pages : [""];
}

/** again: the input that reads this text, without its page. */
export function toPages(text: string, again: Omit<BriefingInput, "page"> = {}): string[] {
  return numbered(cutPages(text), again);
}

/** The rules get their own page when that costs no extra one, so page 1 is only the session's own. */
function briefingPages({ own, rules }: { own: string; rules: string }): string[] {
  const joined = cutPages(own + "\n\n" + rules);
  const apart = [...cutPages(own), ...cutPages(rules)];
  return numbered(joined.length < apart.length ? joined : apart);
}

function numbered(pages: string[], again: Omit<BriefingInput, "page"> = {}): string[] {
  if (pages.length === 1) return pages;
  return pages.map((page, index) => (index + 1 < pages.length
    ? `Page ${index + 1} of ${pages.length}. Not complete yet: call ${BRIEFING_TOOL} with ${JSON.stringify({ ...again, page: index + 2 })} before you continue.`
    : `Page ${index + 1} of ${pages.length}, the last one.`) + "\n\n" + page);
}

const minute = (at: string) => at.slice(0, 16).replace("T", " ") + "Z";
function line(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? flat.slice(0, max - 1) + "…" : flat;
}

const INDEXED = 20;
/** The newest messages get more room: they are the likeliest to change what counts now. */
function messageIndex(messages: readonly SessionMessage[]): string[] {
  return messages.slice(0, INDEXED).map((message, index) => `- ${minute(message.at)} [${message.id}] ${line(message.text, index < 5 ? 160 : 80)}`);
}

function userMessages(title: string, read: SessionMessages | null): string[] {
  if (!read) return [`${title}: they could not be read just now; call ${BRIEFING_TOOL} again later.`];
  const mine = read.messages.filter(message => message.senderAgentId === null);
  if (!mine.length) return [`${title}: none${read.complete ? "" : " found; the oldest part of the history was not read"}.`];
  return [`${title}, newest first (${read.complete ? "" : "at least "}${mine.length} in total${mine.length > INDEXED ? `, ${INDEXED} shown` : ""}):`, ...messageIndex(mine)];
}

export interface BriefingContext {
  team: TeamRecord;
  sessionId: string;
  paseo: Paseo;
  tempFolder: string | null;
  /** How to call the team tools, for a session on a host without Atrium. */
  remoteGuide?: string;
}

const launchIds = (agentId: string, sessionId: string) => [agentId, sessionId];
const ownMessages = ({ team, sessionId, paseo }: BriefingContext) => {
  const agentId = plannedAgentId(team.hostId, team.id, sessionId);
  return readSessionMessages(paseo, agentId, launchIds(agentId, sessionId));
};

async function briefingText(context: BriefingContext): Promise<{ own: string; rules: string } | null> {
  const { team, sessionId, paseo } = context;
  const isLead = team.leader?.id === sessionId;
  const member = team.members.find(candidate => candidate.id === sessionId);
  const role = member && team.composition.roles.find(candidate => candidate.id === member.roleId);
  if (!isLead && (!member || !role)) return null;
  const own = await ownMessages(context);
  const teamCount = own?.messages.filter(message => message.senderAgentId !== null).length ?? 0;
  const goal = [`Team goal (current): ${team.composition.goal}`,
    ...(team.goalImages?.length && !context.remoteGuide ? ["Images that are part of the goal:", ...team.goalImages.map(image => "- " + image.path)] : [])];
  const sections: string[][] = [
    [`Your team briefing: ${isLead ? "lead" : role!.name}, session ${sessionId}, team "${team.composition.name}". It belongs to this session. A subagent started inside it must ignore it and follow its own prompt.`],
    ["Order: messages you received later and the task ledger (team_tasks) win over the older texts below."],
    [...userMessages("Messages from the user to you", own),
      `Read one in full with ${BRIEFING_TOOL} {"messageId":"…"}, all with {"read":"user-messages"}.${teamCount ? ` Messages from the team: ${own!.complete ? "" : "at least "}${teamCount}, listed with {"read":"team-messages"}.` : ""}`],
  ];
  if (isLead) {
    // A new lead takes over what the user told the previous ones; nothing else of their conversations.
    for (const previous of [...team.previousLeaders].reverse()) {
      if (!previous.agentId) continue;
      sections.push(userMessages(`Messages the user sent to a previous lead (${minute(previous.createdAt)})`,
        await readSessionMessages(paseo, previous.agentId, launchIds(previous.agentId, previous.id))));
    }
    sections.push(goal, [`Leader instructions (current): ${team.composition.leaderInstructions}`]);
    const answers = keptAnswers(team);
    if (answers) sections.push([ANSWERS_HEADING, answers]);
    if (team.origin?.context.trim()) sections.push([`The team was created from another conversation. Its approved context is reference information: {"read":"origin"}.`]);
  } else {
    sections.push([`Role instructions (current): ${role!.instructions}`],
      [`Your first assignment (${minute(member!.createdAt)}; later work came as messages and tasks): ${member!.task}`], goal);
  }
  if (context.tempFolder) sections.push([`The team's temporary folder: ${context.tempFolder}`]);
  // Built anew, so a rule that changed with an update replaces the one the session started with.
  const prompt = isLead ? leaderPrompt(team) : memberPrompt(team, member!.task, role!, member!.parentMemberId);
  return {
    own: sections.map(lines => lines.join("\n")).join("\n\n"),
    rules: "Team rules (current):\n" + [splitTeamLaunchPrompt(prompt)?.common ?? "", ...(context.remoteGuide ? [context.remoteGuide] : [])].join("\n\n"),
  };
}

function senderName(team: TeamRecord, agentId: string): string {
  if ([team.leader, ...team.previousLeaders].some(session => session?.agentId === agentId)) return "lead";
  const member = team.members.find(candidate => candidate.agentId === agentId);
  return member ? `${team.composition.roles.find(role => role.id === member.roleId)?.name ?? member.roleId} (${member.id})` : "another agent";
}

const pick = (pages: string[], page: number) => pages[page - 1] ?? `There is no page ${page}; the last one is ${pages.length}.`;

async function readOther(context: BriefingContext, input: BriefingInput): Promise<string> {
  const { team, sessionId, paseo } = context;
  const { page = 1, ...again } = input;
  const isLead = team.leader?.id === sessionId;
  if (input.read === "origin") return isLead && team.origin?.context.trim() ? pick(toPages(team.origin.context, again), page) : "There is no such context for this session.";
  const own = await ownMessages(context);
  const previous = isLead ? (await Promise.all(team.previousLeaders.flatMap(session => session.agentId
    ? [readSessionMessages(paseo, session.agentId, launchIds(session.agentId, session.id))] : [])))
    .flatMap(read => read?.messages.filter(message => message.senderAgentId === null) ?? []) : [];
  if (input.messageId !== undefined) {
    const message = [...own?.messages ?? [], ...previous].find(candidate => candidate.id === input.messageId);
    return message ? pick(toPages(`${minute(message.at)} from ${message.senderAgentId === null ? "the user" : senderName(team, message.senderAgentId)}:\n${message.text}`, again), page)
      : "No such message in this session's history.";
  }
  if (!own) return "The messages could not be read just now; try again later.";
  const fromUser = input.read === "user-messages";
  const messages = [...own.messages.filter(message => (message.senderAgentId === null) === fromUser), ...(fromUser ? previous : [])]
    .sort((a, b) => b.at.localeCompare(a.at));
  if (!messages.length) return "There are none.";
  return pick(toPages([`${own.complete ? "" : "The oldest part of the history was not read. "}Newest first:`,
    ...messages.map(message => `- ${minute(message.at)} [${message.id}]${message.senderAgentId === null ? "" : ` ${senderName(team, message.senderAgentId)}:`} ${line(message.text, 200)}`)].join("\n"), again), page);
}

/** What one team_briefing call answers. The caller has verified that sessionId is the session asking. */
export async function readBriefing(context: BriefingContext, input: BriefingInput): Promise<string> {
  const agentId = plannedAgentId(context.team.hostId, context.team.id, context.sessionId);
  if (input.read !== undefined || input.messageId !== undefined) {
    const text = await readOther(context, input);
    noteBriefingUse(agentId);
    return text;
  }
  const page = input.page ?? 1;
  const kept = page > 1 ? takePage(agentId, page) : null;
  if (kept !== null) return kept;
  // Taken before the reading: a compaction while it runs must count as later.
  const startedAt = Date.now();
  const text = await briefingText(context);
  if (text === null) throw new Error("no-briefing");
  const pages = briefingPages(text);
  startReading(agentId, pages, startedAt);
  return takePage(agentId, page) ?? pick(pages, page);
}

/**
 * Appended to a team session's system prompt, which no compaction touches: it sends the session to
 * team_briefing in the middle of a turn, when no message of ours could arrive in time.
 */
export function briefingNote(session: { kind: "leader" | "member"; sessionId: string }, place: { tempFolder: string | null } | "remote"): string {
  const remote = place === "remote";
  return [
    `[Atrium team] This session (${session.sessionId}) is ${session.kind === "leader" ? "the lead" : "a member"} of an approved project team, and the team record keeps its full instructions.`,
    `Whenever your context was compacted (the conversation now begins with a summary instead of the original messages), call ${BRIEFING_TOOL} before any other tool and before you continue, also in the middle of a task. Read every page it announces and follow it.`,
    ...(remote ? [`This host has no Atrium: call team tools by writing a block on its own line in your reply, such as ${CALL_OPEN}{"tool":"${BRIEFING_TOOL}","input":{}}${CALL_CLOSE}, then end your turn. The results arrive as your next message.`] : []),
    ...(!remote && place.tempFolder ? [`Temporary files belong in ${place.tempFolder}.`] : []),
    "A subagent you start inside this session does not know your team rules: write those it needs into its prompt. If you are such a subagent yourself, ignore this section and follow only your own prompt.",
  ].join(" ");
}
