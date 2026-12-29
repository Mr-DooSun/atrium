import { access, copyFile, link, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import { getProjectOrder, projectOrderChanges, projectOrderKey, projectNamesSchema, setProjectName, setNodeOrder, setProjectOrder } from "../shared/project-order";
import { hiddenProjectKey, hiddenProjectSchema, type HiddenProject } from "../shared/project-rpc";
import { cleanProjectGroups, setProjectGroups, type ProjectGroup } from "../shared/project-groups";
import { cleanGroups, setSessionGroups, type SessionGroup } from "../shared/session-groups";

/** Beside the daemon's own data, so a second daemon home keeps its own order. */
const HOME_DIR = process.env.PASEO_HOME ?? join(homedir(), ".paseo");
const FILE = join(HOME_DIR, "atrium", "project-order.json");
const LEGACY_FILE = join(HOME_DIR, "nested-agents", "project-order.json");

interface Stored {
  order: string[];
  nodes: Record<string, string[]>;
  hiddenProjects: HiddenProject[];
  groups: SessionGroup[];
  projectGroups: ProjectGroup[];
  projectNames: Record<string, string>;
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((k): k is string => typeof k === "string" && k.length > 0) : [];

let migration: Promise<void> | undefined;

async function migrateOrder(): Promise<void> {
  try {
    await access(FILE);
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  const temp = `${FILE}.${process.pid}.migration.tmp`;
  try {
    await access(LEGACY_FILE);
    await mkdir(dirname(FILE), { recursive: true });
    await copyFile(LEGACY_FILE, temp);
    // Publish the complete copy only if the destination is still absent.
    await link(temp, FILE);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT" && code !== "EEXIST") throw error;
  } finally {
    await unlink(temp).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
  }
}

async function read(strict = false): Promise<Stored> {
  migration ??= migrateOrder().catch((error: unknown) => {
    migration = undefined;
    throw error;
  });
  await migration;
  try {
    const value = JSON.parse(await readFile(FILE, "utf8")) as { order?: unknown; nodes?: unknown; hiddenProjects?: unknown; groups?: unknown; projectGroups?: unknown; projectNames?: unknown };
    const nodes: Record<string, string[]> = {};
    if (value.nodes && typeof value.nodes === "object") {
      for (const [group, list] of Object.entries(value.nodes)) {
        const keys = strings(list);
        if (keys.length > 0) nodes[group] = keys;
      }
    }
    const hidden = new Map<string, HiddenProject>();
    for (const entry of Array.isArray(value.hiddenProjects) ? value.hiddenProjects : []) {
      const parsed = hiddenProjectSchema.safeParse(entry);
      if (parsed.success) hidden.set(hiddenProjectKey(parsed.data.hostId, parsed.data.projectId), parsed.data);
    }
    const projectNames = Object.fromEntries(Object.entries(value.projectNames && typeof value.projectNames === "object" ? value.projectNames : {})
      .filter(([key, name]) => projectNamesSchema.safeParse({ [key]: name }).success));
    return { order: strings(value.order), nodes, hiddenProjects: [...hidden.values()], groups: cleanGroups(value.groups), projectGroups: cleanProjectGroups(value.projectGroups), projectNames: projectNames as Record<string, string> };
  } catch (error) {
    // Best-effort delete cleanup must not overwrite a preference file it couldn't read.
    if (strict && (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    // No file yet, or a broken one: the default order.
    return { order: [], nodes: {}, hiddenProjects: [], groups: [], projectGroups: [], projectNames: {} };
  }
}

let writes = 0;
async function write(stored: Stored) {
  await mkdir(dirname(FILE), { recursive: true });
  // Written whole, then renamed over, so a crash never leaves half a file.
  const tmp = `${FILE}.${process.pid}.${++writes}.tmp`;
  await writeFile(tmp, JSON.stringify(stored, null, 2));
  await rename(tmp, FILE);
}

// Sidebars watching this daemon's preferences hear of every write (projectOrderChanges).
const boot = `${process.pid}-${Date.now().toString(36)}`;
let revision = 0;
const watchers = new Set<(event: { boot: string; revision: number }) => void>();
function changed() {
  revision++;
  for (const watcher of [...watchers]) watcher({ boot, revision });
}

// Changes run one at a time: each reads the file, changes one part, and writes it back.
let queue: Promise<unknown> = Promise.resolve();
function update(change: (stored: Stored) => void | boolean, strictRead = false): Promise<Stored> {
  const next = queue.then(async () => {
    const stored = await read(strictRead);
    if (change(stored) !== false) {
      await write(stored);
      changed();
    }
    return stored;
  });
  queue = next.catch(() => {});
  return next;
}

/** Stores any project's host namespace in this daemon's view preferences, using the order write queue. */
export async function setProjectHidden(hostId: string, projectId: string, hidden: boolean): Promise<HiddenProject[]> {
  const key = hiddenProjectKey(hostId, projectId);
  const stored = await update((stored) => {
    stored.hiddenProjects = stored.hiddenProjects.filter((entry) => hiddenProjectKey(entry.hostId, entry.projectId) !== key);
    if (hidden) stored.hiddenProjects.push({ hostId, projectId, hiddenAt: Date.now() });
  });
  return stored.hiddenProjects;
}

/** Projects hidden before the time was kept count as hidden from now on, so that a workspace added
 * from here on shows them again and one that was already there does not. */
async function stampHiddenProjects(): Promise<void> {
  await update((stored) => {
    if (stored.hiddenProjects.every((entry) => entry.hiddenAt !== undefined)) return false;
    const hiddenAt = Date.now();
    stored.hiddenProjects = stored.hiddenProjects.map((entry) => ({ ...entry, hiddenAt: entry.hiddenAt ?? hiddenAt }));
  }, true);
}

/** Forget a permanently removed project, without disturbing another host's preferences.
 * Hidden entries use project IDs; saved project order uses root paths. Legacy root-only keys
 * have no host namespace and must be preserved because they may belong to a different host.
 */
export async function pruneDeletedProject(hostId: string, projectId: string, rootPath?: string): Promise<void> {
  const hiddenKey = hiddenProjectKey(hostId, projectId);
  const orderKey = rootPath ? projectOrderKey(hostId, rootPath) : undefined;
  await update((stored) => {
    const hiddenProjects = stored.hiddenProjects.filter((entry) => hiddenProjectKey(entry.hostId, entry.projectId) !== hiddenKey);
    const order = stored.order.filter((key) => key !== orderKey);
    const projectGroups = rootPath ? cleanProjectGroups(stored.projectGroups.map((group) => group.hostId === hostId
      ? { ...group, members: group.members.filter((root) => root !== rootPath) }
      : group)) : stored.projectGroups;
    const aliasRemoved = !!orderKey && Object.hasOwn(stored.projectNames, orderKey);
    if (aliasRemoved) delete stored.projectNames[orderKey!];
    const changed = aliasRemoved || hiddenProjects.length !== stored.hiddenProjects.length || order.length !== stored.order.length
      || projectGroups.length !== stored.projectGroups.length
      || projectGroups.some((group, index) => group.members.length !== stored.projectGroups[index]?.members.length);
    stored.projectGroups = projectGroups;
    stored.hiddenProjects = hiddenProjects;
    stored.order = order;
    return changed;
  }, true);
}

/** Thrown when a whole-list save was made from a list the daemon no longer holds. */
export const PREFERENCES_CHANGED = "Sidebar preferences were changed elsewhere; reload them and try again.";

/** Same JSON, whatever order an object's keys came in. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : v);
}

function expect(current: unknown, expected: unknown): void {
  if (expected !== undefined && canonical(current) !== canonical(expected)) throw new Error(PREFERENCES_CHANGED);
}

export function registerProjectOrder(server: PluginServerContext) {
  // Best effort: an unreadable file is left alone, and its projects stay hidden.
  void stampHiddenProjects().catch(() => {});
  server.handle(getProjectOrder, async () => read());
  server.handle(projectOrderChanges, (_input, { push, signal }) => {
    if (signal.aborted) return;
    const watcher = (event: { boot: string; revision: number }) => {
      if (!signal.aborted) void push(event).catch(() => {});
    };
    watchers.add(watcher);
    signal.addEventListener("abort", () => watchers.delete(watcher), { once: true });
    watcher({ boot, revision });
  });
  server.handle(setProjectName, async ({ hostId, rootPath, name }) => {
    await update((stored) => {
      const key = projectOrderKey(hostId, rootPath);
      if (name === null) delete stored.projectNames[key];
      else stored.projectNames[key] = name;
    }, true);
    return { name };
  });
  server.handle(setProjectOrder, async ({ order, expected }) => {
    await update((stored) => {
      expect(stored.order, expected);
      stored.order = order;
    });
    return { order };
  });
  server.handle(setNodeOrder, async ({ group, order }) => {
    await update((stored) => {
      if (order.length > 0) stored.nodes[group] = order;
      else delete stored.nodes[group];
    });
    return { ok: true as const };
  });
  server.handle(setProjectGroups, async ({ groups, expected }) => {
    await update((stored) => {
      expect(stored.projectGroups, expected && cleanProjectGroups(expected));
      stored.projectGroups = cleanProjectGroups(groups);
    });
    return { ok: true as const };
  });
  server.handle(setSessionGroups, async ({ groups, expected }) => {
    await update((stored) => {
      expect(stored.groups, expected && cleanGroups(expected));
      stored.groups = cleanGroups(groups);
    });
    return { ok: true as const };
  });
}
