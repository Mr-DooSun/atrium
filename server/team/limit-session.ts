// Whether a session is still as a usage limit left it. Anything newer in it, from the user, a teammate
// or another plugin, means somebody else took over and Atrium keeps out.
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { AiSelection } from "../../shared/team/model";
import { continueMessageId, type LimitedSession } from "./limit-plan";
import { teamSessionStatus } from "./sessions";

type Paseo = PluginHandlerContext["paseo"];

export type SessionLook =
  | { state: "as-left"; running: AiSelection }
  /** Atrium's word to go on is in the session and started a turn. */
  | { state: "continued" }
  | { state: "moved-on" }
  | { state: "unclear" };

const ENTRIES = 60;
const AGENT_MESSAGE = "paseo-agent-message:";
type Item = { type: string; messageId?: string; clientMessageId?: string; callId?: string };

export async function lookAtSession(paseo: Paseo, agentId: string, session: LimitedSession): Promise<SessionLook> {
  const handle = paseo.agents.ref(agentId);
  try {
    const page = await handle.timeline.refetch({ direction: "tail", limit: ENTRIES, projection: "canonical" });
    if (page.agentId !== agentId || page.error || page.gap || page.staleCursor) return { state: "unclear" };
    const ours = continueMessageId(session);
    let stopped = false, newer = false, unanswered = false;
    for (const entry of [...page.entries].reverse()) {
      const item = entry.item as Item;
      if ([item.messageId, item.clientMessageId].includes(ours)) {
        if (entry.turnId) return { state: "continued" };
        // Paseo keeps the row of a message whose turn the provider refused to start.
        unanswered = true;
      } else if (entry.turnId === session.turnId) { stopped = true; break; }
      else if (entry.turnId || item.type === "user_message" || item.callId?.startsWith(AGENT_MESSAGE)) newer = true;
    }
    if (newer) return { state: "moved-on" };
    if (!stopped || unanswered) return { state: "unclear" };
    // After the timeline: a profile changed in between shows here.
    const agent = (await handle.refresh())?.agent;
    if (!agent || agent.id !== agentId) return { state: "unclear" };
    const expected = session.target ? session.step === "switch" ? [session.profile, session.target.providerId] : [session.target.providerId] : [session.profile];
    if (agent.archivedAt || !expected.includes(agent.provider)) return { state: "moved-on" };
    if (!["idle", "failed"].includes(teamSessionStatus(agent))) return { state: "unclear" };
    return { state: "as-left", running: {
      providerId: agent.provider, modelId: agent.model ?? null, modeId: agent.currentModeId ?? null,
      thinkingOptionId: agent.thinkingOptionId ?? agent.effectiveThinkingOptionId ?? null,
    } };
  } catch { return { state: "unclear" }; }
}
