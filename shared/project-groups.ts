import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { projectHostIdSchema } from "./project-rpc";

export const projectGroupSchema = z.object({
  id: z.string().min(1).max(64),
  name: z.string().trim().min(1).max(60),
  hostId: projectHostIdSchema,
  color: z.number().int().min(0).max(7).optional(),
  members: z.array(z.string().min(1)).max(1000),
});
export type ProjectGroup = z.infer<typeof projectGroupSchema>;
export const projectGroupsSchema = z.array(projectGroupSchema).max(100);
export const setProjectGroups = defineRpc({
  name: "project.groups.set",
  // `expected`: the groups this change was made from. When the daemon holds others (another app
  // saved meanwhile), nothing is written and the call fails. Absent: written as is (older clients).
  input: z.object({ groups: projectGroupsSchema, expected: projectGroupsSchema.optional() }),
  output: z.object({ ok: z.literal(true) }),
});

export const projectGroupKey = (id: string) => `__project-group__\u0000${id}`;
const memberKey = (hostId: string, root: string) => JSON.stringify([hostId, root]);

export function cleanProjectGroups(value: unknown): ProjectGroup[] {
  const ids = new Set<string>();
  const placed = new Set<string>();
  const result: ProjectGroup[] = [];
  for (const entry of Array.isArray(value) ? value : []) {
    const parsed = projectGroupSchema.safeParse(entry);
    if (!parsed.success || ids.has(parsed.data.id)) continue;
    const group = parsed.data;
    ids.add(group.id);
    const members = group.members.filter((root) => {
      const key = memberKey(group.hostId, root);
      if (placed.has(key)) return false;
      placed.add(key);
      return true;
    });
    // Explicitly empty named groups remain available for reassignment; discard malformed
    // duplicate-only membership records as before.
    if (members.length > 0 || group.members.length === 0) result.push({ ...group, members });
    if (result.length === 100) break;
  }
  return result;
}

export function editProjectGroup(groups: readonly ProjectGroup[], group: ProjectGroup): ProjectGroup[] {
  const members = new Set(group.members);
  const next = groups.map((existing) => existing.id === group.id ? group : {
    ...existing,
    members: existing.hostId === group.hostId ? existing.members.filter((root) => !members.has(root)) : existing.members,
  });
  if (!next.some((existing) => existing.id === group.id)) next.push(group);
  return cleanProjectGroups(next);
}

export function findProjectGroup(groups: readonly ProjectGroup[], hostId: string, root: string): ProjectGroup | undefined {
  return groups.find((group) => group.hostId === hostId && group.members.includes(root));
}

export interface ProjectUnit<B> {
  key: string;
  group?: ProjectGroup;
  blocks: B[];
}

/** Keep the first visible member's position and preserve the order of all member folders. */
export function groupProjectBlocks<B extends { projectKey: string }>(
  blocks: readonly B[], groupOf: (key: string) => ProjectGroup | undefined, emptyGroups: readonly ProjectGroup[] = [],
): ProjectUnit<B>[] {
  const units = new Map<string, ProjectUnit<B>>();
  for (const block of blocks) {
    const group = groupOf(block.projectKey);
    const key = group ? projectGroupKey(group.id) : block.projectKey;
    const unit = units.get(key);
    if (unit) unit.blocks.push(block);
    else units.set(key, { key, group, blocks: [block] });
  }
  for (const group of emptyGroups) {
    const key = projectGroupKey(group.id);
    if (group.members.length === 0 && !units.has(key)) units.set(key, { key, group, blocks: [] });
  }
  return [...units.values()];
}

/** A folder can move into another group on its own host. */
export function moveProjectToGroup(groups: readonly ProjectGroup[], id: string, hostId: string, root: string): ProjectGroup[] | null {
  const group = groups.find((candidate) => candidate.id === id && candidate.hostId === hostId);
  if (!group || group.members.includes(root) || group.members.length >= 1000) return null;
  return editProjectGroup(groups, { ...group, members: [...group.members, root] });
}

/** Toggle one folder's membership using the latest snapshot, never a stale UI selection. */
export function toggleProjectGroupMembership(groups: readonly ProjectGroup[], id: string, hostId: string, root: string): ProjectGroup[] | null {
  const group = groups.find((candidate) => candidate.id === id && candidate.hostId === hostId);
  if (!group) return null;
  if (!group.members.includes(root)) return moveProjectToGroup(groups, id, hostId, root);
  return editProjectGroup(groups, { ...group, members: group.members.filter((member) => member !== root) });
}

export interface ProjectGroupDropZone {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Header center adds a folder; the top and bottom edges remain available for reordering. */
export function projectGroupDropAt(zones: readonly ProjectGroupDropZone[], x: number, y: number): string | undefined {
  return zones.find((zone) => x >= zone.x && x <= zone.x + zone.width &&
    y >= zone.y + zone.height * 0.2 && y <= zone.y + zone.height * 0.8)?.id;
}
