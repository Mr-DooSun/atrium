import { lstat, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, parse } from "node:path";
import { checkTeamGoalImages, type TeamGoalImageMimeType, type TeamGoalImageRef } from "../../shared/team/attachments";
import { createTeam } from "../../shared/team/rpc";

export type DecodedGoalImage = { name: string; mimeType: TeamGoalImageMimeType; content: Buffer };

export function decodeGoalImages(input: unknown): DecodedGoalImage[] | null {
  const parsed = createTeam.input.shape.images.safeParse(input);
  if (!parsed.success) return null;
  const images = parsed.data ?? [];
  if (checkTeamGoalImages(images)) return null;
  const decoded: DecodedGoalImage[] = [];
  for (const { name, mimeType, data } of images) {
    // Buffer accepts non-canonical padding and silently skips malformed input.
    const content = Buffer.from(data, "base64");
    if (!content.length || content.toString("base64") !== data) return null;
    decoded.push({ name, mimeType, content });
  }
  return decoded;
}

const extensions = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" };

function filename(index: number, { name, mimeType }: Pick<TeamGoalImageRef, "name" | "mimeType">) {
  const stem = parse(name.replaceAll("\\", "/")).name.replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 80);
  return `${index + 1}-${stem || "image"}.${extensions[mimeType]}`;
}

// Keep files beside the host's team records so they cannot enter workspace commits or
// disappear with a worktree. Every team session can use the same absolute path.
export function goalImageFiles(storeFile: string) {
  const root = join(dirname(storeFile), "attachments");

  async function checkDirectory(directory: string) {
    if (!(await lstat(directory)).isDirectory()) throw new Error("Invalid attachment directory");
  }

  async function save(teamId: string, images: DecodedGoalImage[]): Promise<TeamGoalImageRef[]> {
    const directory = join(root, teamId);
    await mkdir(root, { recursive: true, mode: 0o700 });
    await checkDirectory(root);
    // The team ID has passed TeamIdSchema. Never overwrite or clean up an existing directory.
    await mkdir(directory, { mode: 0o700 });
    try {
      const refs: TeamGoalImageRef[] = [];
      for (const [index, image] of images.entries()) {
        const path = join(directory, filename(index, image));
        await writeFile(path, image.content, { flag: "wx", mode: 0o600 });
        refs.push({ name: image.name, mimeType: image.mimeType, path, bytes: image.content.length });
      }
      return refs;
    } catch (error) {
      await remove(teamId);
      throw error;
    }
  }

  async function read(teamId: string, refs: TeamGoalImageRef[]) {
    const directory = join(root, teamId);
    await checkDirectory(root);
    await checkDirectory(directory);
    return Promise.all(refs.map(async (ref, index) => {
      const path = join(directory, filename(index, ref));
      if (path !== ref.path) throw new Error("Invalid attachment path");
      const stat = await lstat(path);
      if (!stat.isFile() || stat.size !== ref.bytes) throw new Error("Invalid attachment file");
      return { data: await readFile(path, "base64"), mimeType: ref.mimeType };
    }));
  }

  async function remove(teamId: string) {
    // Never delete a path supplied in a record. Only this team's directory is ours.
    try {
      await checkDirectory(root);
      await rm(join(root, teamId), { recursive: true, force: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }

  return { save, read, remove };
}
