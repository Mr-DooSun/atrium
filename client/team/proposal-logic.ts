// What a proposal role row says in one line (docs/design/ui-ux-standards.md §2.2, §11.5):
// profile · model · reasoning, and a mode chip only when the mode is not the team's default.
import { roleSubwork, type AiSelection, type TeamComposition, type TeamLimits } from "../../shared/team/model";
import { isModeUnselected, selectedTeamModel, teamDefaultModeId, type TeamProvider } from "./ai-selection";

/** At most three items, empty ones left out. */
export function roleSummaryParts(profile: string | null, model: string | null, reasoning: string | null): string[] {
  return [profile, model, reasoning].filter((part): part is string => !!part && !!part.trim()).slice(0, 3);
}

export type ModeChip = { kind: "choose" } | { kind: "differs"; modeId: string | null } | null;

/** The team runs leads and roles unattended by default; anything else is worth a glance, and a
 * mode that must be chosen again is an error next to the row. */
export function modeChip(ai: AiSelection | null, provider: Pick<TeamProvider, "modes"> | undefined): ModeChip {
  if (!ai) return null;
  if (isModeUnselected(ai)) return { kind: "choose" };
  if (!provider) return null;
  const teamDefault = teamDefaultModeId(provider.modes.map(mode => mode.id));
  if (teamDefault === null || ai.modeId === teamDefault) return null;
  return { kind: "differs", modeId: ai.modeId };
}

/** A saved AI selection in words people chose, not stored IDs: the catalog's names for the
 * profile, model, reasoning and mode. The ID is the fallback only while the catalog has no entry
 * (still loading, or a profile that is gone). The mode sentinel always reads as what to do. */
export function aiSummaryParts(ai: AiSelection, providers: readonly TeamProvider[] | null | undefined,
  words: { providerDefault: string; modeChoiceRequired: string }): string[] {
  const provider = providers?.find(entry => entry.id === ai.providerId);
  const profile = provider && provider.label !== ai.providerId ? `${provider.label} (${ai.providerId})` : ai.providerId;
  // With no model chosen the profile's default model (isDefault) still names the reasoning level.
  const model = provider ? selectedTeamModel(provider, ai.modelId) : undefined;
  const modelLabel = ai.modelId === null ? words.providerDefault : model?.label ?? ai.modelId;
  const reasoning = ai.thinkingOptionId === null ? null
    : model?.thinkingOptions.find(option => option.id === ai.thinkingOptionId)?.label ?? ai.thinkingOptionId;
  const mode = isModeUnselected(ai) ? words.modeChoiceRequired
    : ai.modeId === null ? null : provider?.modes.find(option => option.id === ai.modeId)?.label ?? ai.modeId;
  return [profile, modelLabel, reasoning, mode].filter((part): part is string => !!part);
}

/** A role name's trailing parenthesis (a PR scope, "no code changes") is a note, not the name:
 * "Polish the listing (docs(listing) PR)" reads as the title "Polish the listing" and the note
 * "docs(listing) PR". Nested parentheses stay inside the note; a name that is only a parenthesis
 * stays as it is. */
export function splitRoleName(name: string): { title: string; note: string | null } {
  const trimmed = name.trim();
  const close = trimmed.at(-1);
  if (close !== ")" && close !== "）") return { title: trimmed, note: null };
  let depth = 0;
  for (let index = trimmed.length - 1; index >= 0; index--) {
    const ch = trimmed[index];
    if (ch === ")" || ch === "）") depth++;
    else if (ch === "(" || ch === "（") depth--;
    if (depth === 0) {
      const title = trimmed.slice(0, index).trim();
      const note = trimmed.slice(index + 1, -1).trim();
      return title && note ? { title, note } : { title: trimmed, note: null };
    }
  }
  return { title: trimmed, note: null };
}

/** Profiles whose name a role row must show (docs/design/ui-ux-standards.md §11.5): only where
 * the team uses more than one profile of the same family, so the mark alone cannot tell them apart. */
export function profilesToName(providerIds: readonly string[], familyOf: (providerId: string) => string): Set<string> {
  const byFamily = new Map<string, Set<string>>();
  for (const id of providerIds) {
    const family = familyOf(id);
    byFamily.set(family, (byFamily.get(family) ?? new Set()).add(id));
  }
  return new Set([...byFamily.values()].filter(ids => ids.size > 1).flatMap(ids => [...ids]));
}

/** "Concurrent 5 · Total 20 · Depth 3" for the collapsed limits row. */
export function limitsSummary(limits: Record<"concurrentMembers" | "totalMembers" | "delegationDepth", number | string | null>,
  words: { concurrent: (n: string) => string; total: (n: string) => string; depth: (n: string) => string; unlimited: string }): string {
  // The editor holds typed text; blank is unlimited, as it is when saved.
  const value = (n: number | string | null) => n === null || String(n).trim() === "" ? words.unlimited : String(n).trim();
  return [words.concurrent(value(limits.concurrentMembers)), words.total(value(limits.totalMembers)), words.depth(value(limits.delegationDepth))].join(" · ");
}

/** The model and reasoning a role shows, in the catalog's display names ("Opus 5.5", "High").
 * The review rows and the start confirmation both use this. Stored IDs never show: while the
 * catalog loads, for a model it no longer lists, or for one without a name, a translated status
 * stands in, and a reasoning level without a name is left out. */
export function aiModelLabels(ai: AiSelection | null, provider: TeamProvider | null | undefined,
  words: { providerDefault: string; selectProvider: string; loading: string; unknown: string }, catalogReady = true): { model: string; reasoning: string | null } {
  if (!ai) return { model: words.selectProvider, reasoning: null };
  if (!catalogReady) return { model: words.loading, reasoning: null };
  const model = provider ? selectedTeamModel(provider, ai.modelId) : undefined;
  if (!model) return { model: ai.modelId === null ? words.providerDefault : words.unknown, reasoning: null };
  return {
    model: model.named === false ? words.unknown : model.label,
    reasoning: model.thinkingOptions.find(option => option.id === ai.thinkingOptionId)?.label || null,
  };
}

/** What starting a team sets in motion, from the reviewed composition: how many roles were
 * approved, how many may request team helpers and place them in new worktrees, and the member
 * limits. The lead may always place a member in a new worktree; a role's own permission matters
 * only for the helpers its members request. */
export function launchFacts(composition: Pick<TeamComposition, "roles" | "limits">): {
  roles: number; worktreeRoles: number; helperRoles: number; limits: TeamLimits;
} {
  const { roles, limits } = composition;
  return {
    roles: roles.length,
    worktreeRoles: roles.filter(role => role.permissions.canDelegate && role.permissions.canCreateWorktree).length,
    helperRoles: roles.filter(role => roleSubwork(role.permissions) === "team").length,
    limits,
  };
}

/** The lead's key in a roster selection. Role IDs are planner-made, so the lead's key is one no ID can be. */
export const LEADER_SELECTION = "\u0000leader";

/** The narrowest overview that keeps the side pane: the pane (400px) and a roster of at least 360px. */
export const ROLE_PANE_MIN_OVERVIEW = 760;

/** Where a role's details open: beside the roster where both fit, under the row otherwise (and before the first layout). */
export function roleDetailLayout(width: number): "pane" | "inline" {
  return width >= ROLE_PANE_MIN_OVERVIEW ? "pane" : "inline";
}

/** The selection still on the roster, or none: a removed role closes its pane. */
export function resolveRoleSelection(selection: string | null, roleIds: readonly string[]): string | null {
  if (selection === null) return null;
  return selection === LEADER_SELECTION || roleIds.includes(selection) ? selection : null;
}

/** A role added since the last roster with no name yet: the one to open for editing. */
export function newUnnamedRole(previous: readonly string[], roles: readonly { id: string; name: string }[]): string | null {
  const known = new Set(previous);
  return [...roles].reverse().find(role => !known.has(role.id) && !role.name.trim())?.id ?? null;
}
