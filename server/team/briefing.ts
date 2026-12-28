// team_briefing: a team session reads its own instructions again after its context was compacted.
// The text is put together from the current record each time, so a changed goal, role or rule is
// never replaced by the words the session started with. A session reads only what is its own.
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { z } from "zod";
import { splitTeamLaunchPrompt } from "../../shared/team/launch-prompt";
import type { TeamRecord } from "../../shared/team/model";
import type { Activity } from "./briefing-log";
import { noteBriefingUse, noteCall, noteMessagesOpened, startReading, takePage } from "./briefing-log";
import { ALREADY_SENT, ALREADY_SENT_REMOTE, smallBriefing } from "./compaction";
import { ANSWERS_HEADING, keptAnswers } from "./launch-answers";
import { followUpPrompt, leaderPrompt, memberPrompt } from "./operations";
import { CALL_CLOSE, CALL_OPEN, MAX_BRIEFING_CHARS } from "./remote-protocol";
import { readSessionMessages, type SessionMessage, type SessionMessages } from "./session-messages";
import { plannedAgentId } from "./sessions";
import { REMOVED_NOTE } from "./temp-folder";

type Paseo = PluginHandlerContext["paseo"];

export const BRIEFING_TOOL = "team_briefing";
export const BriefingInputSchema = z.strictObject({
  page: z.number().int().min(1).max(1000).optional(),
  read: z.enum(["cut-messages", "user-messages", "team-messages", "origin"]).optional(),
  messageId: z.string().min(1).max(256).optional(),
});
export type BriefingInput = z.infer<typeof BriefingInputSchema>;
export const BRIEFING_DESCRIPTION = "Read your own team instructions again in full: the user's messages to you, the goal, your instructions and assignment, and the team rules. Call it without input first after your context was compacted, and read every page it announces. read \"cut-messages\" opens the user messages the briefing marked CUT; \"user-messages\" and \"team-messages\" list all, and messageId gives one in full; \"origin\" (lead) is the context the team was created from.";

/** Codex cuts a tool result at 10,000 tokens and a host without Atrium gets at most 12,000
 * characters of JSON (remote-protocol.ts). Korean takes about one token per character, English a
 * quarter; counting ASCII as half keeps a page well below both. */
const MAX_PAGE_WEIGHT = 6_000;
const MAX_PAGE_JSON = 11_000;
const HEADER_ROOM = 200;
interface PageSize { weight: number; json: number }
const PAGE: PageSize = { weight: MAX_PAGE_WEIGHT, json: MAX_PAGE_JSON };
/** On a host without Atrium the text arrives as a message, which nothing cuts, and pages cost turns. */
const REMOTE_PAGE: PageSize = { weight: MAX_BRIEFING_CHARS, json: MAX_BRIEFING_CHARS - 1_000 };
const sizeFor = (context: BriefingContext) => context.remoteGuide ? REMOTE_PAGE : PAGE;

function weightOf(text: string): number {
  let weight = 0;
  for (let index = 0; index < text.length; index++) weight += text.charCodeAt(index) < 128 ? 0.5 : 1;
  return weight;
}

/** Cuts at line ends, and inside a line only when that line alone is too long for a page. */
function cutPages(text: string, size: PageSize): string[] {
  const pages: string[] = [];
  let page = "", weight = 0, json = 0;
  const flush = () => { if (page.trim()) pages.push(page.trimEnd()); page = ""; weight = 0; json = 0; };
  const add = (part: string) => {
    const partWeight = weightOf(part), partJson = JSON.stringify(part).length;
    if (weight + partWeight > size.weight - HEADER_ROOM || json + partJson > size.json - HEADER_ROOM) flush();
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
export function toPages(text: string, again: Omit<BriefingInput, "page"> = {}, size = PAGE): string[] {
  return numbered(cutPages(text, size), again);
}

/** The rules get their own page when that costs no extra one, so page 1 is only the session's own. */
function briefingPages({ own, rules }: Pick<BriefingText, "own" | "rules">, size: PageSize): string[] {
  const joined = cutPages(own + "\n\n" + rules, size);
  const apart = [...cutPages(own, size), ...cutPages(rules, size)];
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

/** A message in full, or its start with its whole length and the input that opens it. */
function entry(message: SessionMessage, cut: { at: number; open: string } | null, sender = ""): string {
  const head = `- ${minute(message.at)}${sender && ` ${sender}`}: `;
  return cut ? `${head}${line(message.text, cut.at)} [CUT, ${message.text.length} characters, open: ${cut.open}]` : head + message.text.replace(/\n/g, "\n  ");
}

/** Room for the user's messages in the briefing, in the weight of weightOf. */
const MESSAGE_BUDGET = 2_400;
const REMOTE_MESSAGE_BUDGET = 6_000;
const MAX_LISTED = 20;
const OPEN_CUT = '{"read":"cut-messages"}';

/**
 * Which user messages the briefing lists, and which of them whole. Every listed message first gets
 * room for at least its start, so one long message never hides the short ones; what is left goes to
 * whole messages, newest first. Messages must come newest first.
 */
export function fitMessages(messages: readonly SessionMessage[], budget = MESSAGE_BUDGET): Map<string, { text: string; whole: boolean }> {
  const fitted = new Map<string, { text: string; whole: boolean }>();
  let left = budget;
  const listed = messages.slice(0, MAX_LISTED).map(message => {
    const [full, cut] = [entry(message, null), entry(message, { at: 40, open: OPEN_CUT })];
    // Never longer cut than whole.
    const small = weightOf(full) <= weightOf(cut) ? full : cut;
    left -= weightOf(small);
    return { id: message.id, full, small };
  });
  for (const { id, full, small } of listed) {
    const more = weightOf(full) - weightOf(small);
    const whole = more <= left;
    if (whole) left -= more;
    fitted.set(id, { text: whole ? full : small, whole });
  }
  return fitted;
}

/** Room for the messages that cut-messages opens. A session must read them after every compaction, and
 * a long paste is mostly reference text, whose instructions stand at its start or end. */
const OPEN_BUDGET = 9_000;
const OPEN_WHOLE = 4_000;
const OPEN_HEAD = 1_500, OPEN_TAIL = 600;

/** Tells instructions, which must be read whole, from pasted reference text, which must not be read
 * again after every compaction. Said once, above the messages. */
const NOT_READ_RULE = "You have not read the parts marked NOT READ. If such a message gives instructions or rules, open all of it before you continue; if it is a log or reference text, only when you need it.";

/** The cut messages, newest first: whole up to a length, then both ends, then only how to open them. */
export function openCut(messages: readonly SessionMessage[], describe: (message: SessionMessage) => string): string {
  let left = OPEN_BUDGET - weightOf(NOT_READ_RULE), partly = false;
  const shown = messages.map(message => {
    const open = `open: {"messageId":${JSON.stringify(message.id)}}`;
    const ends = () => `${message.text.slice(0, OPEN_HEAD).replace(/[\uD800-\uDBFF]$/, "")}\n[NOT READ: ${message.text.length - OPEN_HEAD - OPEN_TAIL} characters left out here, ${open}]\n${message.text.slice(-OPEN_TAIL).replace(/^[\uDC00-\uDFFF]/, "")}`;
    const weight = weightOf(message.text);
    for (const text of [...(weight <= OPEN_WHOLE ? [message.text] : []), ...(message.text.length > OPEN_HEAD + OPEN_TAIL + 500 ? [ends()] : [])]) {
      if (weightOf(text) > left) continue;
      left -= weightOf(text);
      partly ||= text !== message.text;
      return `${describe(message)}:\n${text}`;
    }
    partly = true;
    return `${describe(message)}: ${line(message.text, 40)} [NOT READ: ${message.text.length} characters, ${open}]`;
  });
  return [...(partly ? [NOT_READ_RULE] : []), ...shown].join("\n\n");
}

const fromUser = (read: SessionMessages | null) => read?.messages.filter(message => message.senderAgentId === null) ?? [];

function userMessages(title: string, read: SessionMessages | null, fitted: ReturnType<typeof fitMessages>): string[] {
  if (!read) return [`${title}: they could not be read just now; call ${BRIEFING_TOOL} again later.`];
  const all = fromUser(read);
  if (!all.length) return [`${title}: none${read.complete ? "" : " found; the oldest part of the history was not read"}.`];
  const shown = all.flatMap(message => fitted.get(message.id)?.text ?? []);
  return [`${title}, newest first (${read.complete ? "" : "at least "}${all.length} in total):`, ...shown,
    ...(all.length > shown.length ? [`- ${all.length - shown.length} older ones are not shown: look through them with {"read":"user-messages"}.`] : [])];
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
async function readMessages({ team, sessionId, paseo, remoteGuide }: BriefingContext) {
  const agentId = plannedAgentId(team.hostId, team.id, sessionId);
  const own = await readSessionMessages(paseo, agentId, launchIds(agentId, sessionId));
  // A new lead takes over what the user told the previous ones; nothing else of their conversations.
  const previous = team.leader?.id === sessionId ? await Promise.all([...team.previousLeaders].reverse().flatMap(({ id, agentId, createdAt }) => agentId
    ? [readSessionMessages(paseo, agentId, launchIds(agentId, id)).then(read => ({ createdAt, read }))] : [])) : [];
  const users = [own, ...previous.map(({ read }) => read)].flatMap(fromUser);
  const fitted = fitMessages(users, remoteGuide ? REMOTE_MESSAGE_BUDGET : MESSAGE_BUDGET);
  return { own, previous, users, fitted, cut: users.filter(message => fitted.get(message.id)?.whole === false) };
}

interface BriefingText { own: string; rules: string; cut: SessionMessage[]; activity: Activity | null }

/** The sessions a lead or member writes to, so that nobody needs team_roster, which repeats every
 * goal, instruction and assignment and is longer than the whole briefing, only for an ID. */
function sessionList(team: TeamRecord, isLead: boolean, sessionId: string): string[] {
  const live = team.members.filter(member => !["archived", "removed", "cancelled"].includes(member.status));
  const name = (member: TeamRecord["members"][number]) => team.composition.roles.find(role => role.id === member.roleId)?.name ?? member.roleId;
  if (!isLead) {
    const requester = team.members.find(member => member.id === team.members.find(own => own.id === sessionId)?.parentMemberId);
    const requested = live.filter(member => member.parentMemberId === sessionId);
    return [...(requester ? [`You report to: ${name(requester)}, session ${requester.id}, the member that requested you.`] : []),
      `Your lead: session ${team.leader?.id ?? "unavailable"}.`,
      ...(requested.length ? ["Members you requested (they report to you; send them further work on their part with team_message):",
        ...requested.map(member => `- ${name(member)}: ${member.id}, ${member.status}`)] : [])];
  }
  return [live.length ? "Members (send further work for a role to its session with team_message):" : "Members: none yet.",
    ...live.map(member => `- ${name(member)}: ${member.id}, ${member.status}${member.parentMemberId ? `, requested by ${member.parentMemberId} for part of its task` : ""}`)];
}

async function briefingText(context: BriefingContext): Promise<BriefingText | null> {
  const { team, sessionId } = context;
  const isLead = team.leader?.id === sessionId;
  const member = team.members.find(candidate => candidate.id === sessionId);
  const role = member && team.composition.roles.find(candidate => candidate.id === member.roleId);
  if (!isLead && (!member || !role)) return null;
  const { own, previous, fitted, cut } = await readMessages(context);
  const teamCount = own?.messages.filter(message => message.senderAgentId !== null).length ?? 0;
  const goal = [`Team goal (current): ${team.composition.goal}`,
    ...(team.goalImages?.length && !context.remoteGuide ? ["Images that are part of the goal:", ...team.goalImages.map(image => "- " + image.path)] : [])];
  const sections: string[][] = [
    [`Your team briefing: ${isLead ? "lead" : role!.name}, session ${sessionId}, team "${team.composition.name}". A subagent inside this session must ignore it and follow its own prompt.`],
    [`Order: later messages and the task ledger win over the texts below. Your tasks: team_tasks${isLead ? "" : ` {"assigneeId":"${sessionId}"}`}. Skip team_roster: it only repeats these texts. ${context.remoteGuide ? ALREADY_SENT_REMOTE : ALREADY_SENT}`],
    ...(cut.length ? [[`IMPORTANT: ${cut.length} of the user's messages below ${cut.length === 1 ? "is" : "are"} marked CUT. You have not read the rest, which can hold instructions. Make this one call before any other work: ${BRIEFING_TOOL} ${OPEN_CUT}.`]] : []),
    [...userMessages("Messages from the user to you", own, fitted),
      ...(teamCount ? [`Messages from the team: ${own!.complete ? "" : "at least "}${teamCount}, listed with {"read":"team-messages"}.`] : [])],
    ...previous.map(({ createdAt, read }) => userMessages(`Messages the user sent to a previous lead (${minute(createdAt)})`, read, fitted)),
  ];
  if (isLead) {
    sections.push(goal, [`Leader instructions (current): ${team.composition.leaderInstructions}`]);
    const answers = keptAnswers(team);
    if (answers) sections.push([ANSWERS_HEADING, answers]);
    if (team.origin?.context.trim()) sections.push([`The team was created from another conversation. Its approved context is reference information: {"read":"origin"}.`]);
  } else {
    sections.push([`Role instructions (current): ${role!.instructions}`],
      [`Your first assignment (${minute(member!.createdAt)}; later work came as messages and tasks): ${member!.task}`], goal);
  }
  sections.push(sessionList(team, isLead, sessionId));
  if (context.tempFolder) sections.push([`Temporary files belong in ${context.tempFolder}, never directly in /tmp (on macOS: mktemp "$TMPDIR/x.XXXXXX"). If a .venv or node_modules is missing there, ${REMOVED_NOTE} in it says how to get it back.`]);
  // Built anew, so a rule that changed with an update replaces the one the session started with.
  const prompt = isLead ? leaderPrompt(team) : memberPrompt(team, member!.task, role!, member!.parentMemberId);
  return {
    own: sections.map(lines => lines.join("\n")).join("\n\n"),
    rules: "Team rules (current):\n" + [(splitTeamLaunchPrompt(prompt)?.common ?? "").replace("\n\n" + followUpPrompt, ""), ...(context.remoteGuide ? [context.remoteGuide] : [])].join("\n\n"),
    cut,
    activity: own?.activity ?? null,
  };
}

/** The whole briefing as the message a session on a host without Atrium gets after a compaction. */
export async function wholeBriefing(context: BriefingContext): Promise<string | null> {
  const text = await briefingText(context);
  return text && "Your context was compacted. These are your full instructions again; you do not need to call team_briefing.\n\n" + text.own + "\n\n" + text.rules;
}

function senderName(team: TeamRecord, agentId: string): string {
  if ([team.leader, ...team.previousLeaders].some(session => session?.agentId === agentId)) return "lead";
  const member = team.members.find(candidate => candidate.agentId === agentId);
  return member ? `${team.composition.roles.find(role => role.id === member.roleId)?.name ?? member.roleId} (${member.id})` : "another agent";
}

const pick = (pages: string[], page: number) => pages[page - 1] ?? `There is no page ${page}; the last one is ${pages.length}.`;

async function readOther(context: BriefingContext, input: BriefingInput): Promise<string> {
  const { team, sessionId } = context;
  const agentId = plannedAgentId(team.hostId, team.id, sessionId);
  const { page = 1, ...again } = input;
  const isLead = team.leader?.id === sessionId;
  if (input.read === "origin") return isLead && team.origin?.context.trim() ? pick(toPages(team.origin.context, again, sizeFor(context)), page) : "There is no such context for this session.";
  const { own, users, cut } = await readMessages(context);
  if (page === 1) noteCall(agentId, false, own?.activity ?? null);
  const describe = (message: SessionMessage) => `${minute(message.at)} from ${message.senderAgentId === null ? "the user" : senderName(team, message.senderAgentId)}`;
  const opened = (text: string, messages: readonly SessionMessage[]) => {
    const pages = toPages(text, again, sizeFor(context));
    if (page === pages.length) noteMessagesOpened(agentId, messages.map(message => message.id));
    return pick(pages, page);
  };
  if (input.messageId !== undefined) {
    const message = [...own?.messages ?? [], ...users].find(candidate => candidate.id === input.messageId);
    return message ? opened(`${describe(message)}:\n${message.text}`, [message]) : "No such message in this session's history.";
  }
  if (!own) return "The messages could not be read just now; try again later.";
  if (input.read === "cut-messages") return cut.length ? opened(openCut(cut, describe), cut) : "No message is cut.";
  const messages = (input.read === "user-messages" ? [...users] : own.messages.filter(message => message.senderAgentId !== null))
    .sort((a, b) => b.at.localeCompare(a.at));
  if (!messages.length) return "There are none.";
  return pick(toPages([`${own.complete ? "" : "The oldest part of the history was not read. "}Newest first:`,
    ...messages.map(message => entry(message, message.text.length <= 200 ? null : { at: 200, open: JSON.stringify({ messageId: message.id }) }, message.senderAgentId === null ? "" : senderName(team, message.senderAgentId)))].join("\n"), again, sizeFor(context)), page);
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
  if (!noteCall(agentId, true, text.activity)) return smallBriefing(context.team, context.sessionId);
  const pages = briefingPages(text, sizeFor(context));
  startReading(agentId, pages, startedAt, text.cut.map(message => message.id));
  return takePage(agentId, page) ?? pick(pages, page);
}

/**
 * Appended to a team session's system prompt, which no compaction touches: it sends the session to
 * team_briefing in the middle of a turn, when no message of ours could arrive in time.
 */
export function briefingNote(session: { kind: "leader" | "member"; sessionId: string }, remote = false): string {
  return [
    `[Atrium team] This session (${session.sessionId}) is ${session.kind === "leader" ? "the lead" : "a member"} of an approved project team, and the team record keeps its full instructions.`,
    `Whenever your context was compacted (the conversation now begins with a summary instead of the original messages), call ${BRIEFING_TOOL} before any other tool and before you continue, also in the middle of a task. Read every page it announces, make the call it names for messages marked CUT, and follow it.`,
    ...(remote ? [`This host has no Atrium: call team tools by writing a block on its own line in your reply, such as ${CALL_OPEN}{"tool":"${BRIEFING_TOOL}","input":{}}${CALL_CLOSE}, then end your turn. The results arrive as your next message. Nobody in the team sees text outside a block: every answer or report to the lead or a member must be a team_message block. One ${BRIEFING_TOOL} call returns the whole briefing. Do not call it while a briefing that came after the last compaction is still in your conversation, or when you have no work left. If your turn ends without the call, Atrium sends you the briefing by itself.`] : []),
    "A subagent you start inside this session does not know your team rules: write those it needs into its prompt. If you are such a subagent yourself, ignore this section and follow only your own prompt.",
  ].join(" ");
}
