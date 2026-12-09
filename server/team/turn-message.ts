import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { plannedAgentId, type TeamSessionTarget } from "./sessions";

/** The caller has already reconciled this exact session's identity. Only the completed
 * turn's message IDs are inspected; no timeline text is retained or sent elsewhere. */
export async function completedTurnContainsMessage(
  paseo: PluginHandlerContext["paseo"], hostId: string, target: TeamSessionTarget, turnId: string, messageId: string,
): Promise<boolean> {
  const agentId = plannedAgentId(hostId, target.teamId, target.sessionId);
  try {
    const page = await paseo.agents.ref(agentId).timeline.refetch({
      direction: "tail", limit: 1, wholeTurns: true, projection: "canonical",
    });
    if (page.agentId !== agentId || page.error || page.gap || page.staleCursor) return false;
    return page.entries.some(entry => entry.turnId === turnId && entry.item.type === "user_message" &&
      (entry.item.messageId === messageId || entry.item.clientMessageId === messageId));
  } catch {
    // A newer turn, a missing history page, or an unavailable daemon cannot release capacity.
    return false;
  }
}
