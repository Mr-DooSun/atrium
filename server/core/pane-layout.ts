import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import { paneLayoutSnapshotSchema, validatePaneLayout, type PaneLayout, type PaneLayoutSnapshot, type PaneLayoutSetResult } from "../../shared/panes/layout-rpc";

const queues = new Map<string, Promise<unknown>>();

/** One daemon's layout file. All compare-and-set writes for this path run serially, including
 * writes from different clients. No file means revision zero; a saved empty layout is data. */
export function createPaneLayoutStore(file: string, hostId: string) {
  if (typeof hostId !== "string" || !hostId || hostId.length > 256 || /\s/.test(hostId)) throw new Error("Invalid pane layout host");
  async function get(): Promise<PaneLayoutSnapshot> {
    let text: string;
    try {
      text = await readFile(file, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { hostId, revision: 0, layout: null };
      throw error;
    }
    const stored = paneLayoutSnapshotSchema.parse(JSON.parse(text));
    if (stored.hostId !== hostId || stored.revision < 1 || !validatePaneLayout(stored.layout, hostId)) {
      throw new Error("Invalid or unsupported pane layout file");
    }
    return stored;
  }

  async function write(value: PaneLayoutSnapshot): Promise<void> {
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    const temp = file + "." + randomUUID() + ".tmp";
    try {
      const handle = await open(temp, "wx", 0o600);
      try {
        await handle.writeFile(JSON.stringify(value), "utf8");
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(temp, file);
      // Flush the directory entry as well as the complete payload when supported by the
      // filesystem. Windows and some virtual filesystems cannot sync a directory handle.
      if (process.platform !== "win32") {
        try {
          const directory = await open(dirname(file), "r");
          try { await directory.sync(); } finally { await directory.close(); }
        } catch (error) {
          if (!["EINVAL", "ENOTSUP", "EOPNOTSUPP", "EBADF"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
        }
      }
    } finally {
      await unlink(temp).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "ENOENT") throw error;
      });
    }
  }

  function set(expectedRevision: number, layout: PaneLayout): Promise<PaneLayoutSetResult> {
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || !validatePaneLayout(layout, hostId)) {
      return Promise.reject(new Error("Invalid pane layout or host"));
    }
    // Copy input before awaiting another writer.
    const snapshot = { ...layout };
    const next = (queues.get(file) ?? Promise.resolve()).then(async (): Promise<PaneLayoutSetResult> => {
      const current = await get();
      if (current.revision !== expectedRevision) return { ...current, status: "conflict" };
      if (current.revision >= Number.MAX_SAFE_INTEGER) throw new Error("Pane layout revision exhausted");
      const saved = { hostId, revision: current.revision + 1, layout: snapshot };
      await write(saved);
      return { ...saved, status: "saved" };
    });
    const tail = next.catch(() => {});
    queues.set(file, tail);
    void tail.then(() => { if (queues.get(file) === tail) queues.delete(file); });
    return next;
  }

  return { get, set };
}
