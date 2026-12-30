// What Atrium keeps about other programs that may run teams, and about the teams they made
// (docs/external-team-api.md). Never in the team record: its strict schema makes an older Atrium
// refuse every team of the host over one unknown field. One file for the programs and one per team,
// so a damaged file stops one team only. A damaged file is never written over.
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdir, open, readdir, readFile, rename, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { ExternalProfileSchema } from "../../shared/team/external-rpc";
import { TeamCompositionSchema, TeamIdSchema } from "../../shared/team/model";

export class ExternalStoreError extends Error {
  constructor() { super("storage-error"); }
}

const time = z.iso.datetime();
const digest = z.string().regex(/^[0-9a-f]{64}$/);
// Loose: a field a later version adds survives a write by this one.
const ProgramSchema = z.looseObject({
  id: TeamIdSchema, name: z.string().min(1), tokenHash: digest, createdAt: time, tokenIssuedAt: time,
});
const ProgramsSchema = z.looseObject({ version: z.literal(1), enabled: z.boolean(), programs: z.array(ProgramSchema) });
export type ExternalProgram = z.infer<typeof ProgramSchema>;
export type ExternalPrograms = z.infer<typeof ProgramsSchema>;

const ExternalRecordSchema = z.looseObject({
  version: z.literal(1),
  teamId: TeamIdSchema,
  hostId: z.string().min(1),
  programId: TeamIdSchema,
  requestId: TeamIdSchema,
  /** Of the whole request but its token, so the same ID with other content is refused. */
  digest,
  profiles: z.array(ExternalProfileSchema),
  acceptedAt: time,
  projectId: z.string().min(1),
  name: z.string().min(1),
  /** What to make the team from, until its record exists. */
  pending: TeamCompositionSchema.nullable(),
  /** Cancelled before a team record existed. */
  endedAt: time.nullable(),
  startProblem: z.looseObject({ code: z.string(), retryable: z.boolean() }).nullable(),
  /** stopped: every session was seen at rest after it. */
  cancel: z.looseObject({ at: time, stopped: z.boolean() }).nullable(),
  close: z.looseObject({ at: time, reportId: z.string().nullable() }).nullable(),
  /** Reports so far. Two reports may read the same, and only the later one is about all of the work. */
  reports: z.number().int().nonnegative().default(0),
  /** Messages by the caller's ID. attempt changes the ID Paseo sees after a refused one. */
  messages: z.array(z.looseObject({ id: TeamIdSchema, digest, state: z.enum(["sending", "accepted"]), attempt: z.number().int().nonnegative() })),
});
export type ExternalRecord = z.infer<typeof ExternalRecordSchema>;

const root = () => {
  const home = process.env.PASEO_HOME;
  if (!home) throw new ExternalStoreError();
  return join(home, "atrium", "external");
};
const programsFile = () => join(root(), "programs.json");
const recordFile = (teamId: string) => join(root(), "teams", TeamIdSchema.parse(teamId) + ".json");

/** Null when there is no such file. */
async function read<T>(file: string, schema: z.ZodType<T>): Promise<T | null> {
  try { return schema.parse(JSON.parse(await readFile(file, "utf8"))); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new ExternalStoreError();
  }
}

async function write<T>(file: string, schema: z.ZodType<T>, value: T): Promise<void> {
  const temp = file + "." + randomUUID() + ".tmp";
  try {
    const text = JSON.stringify(schema.parse(value));
    await mkdir(dirname(file), { recursive: true, mode: 0o700 });
    const handle = await open(temp, "wx", 0o600);
    try { await handle.writeFile(text, "utf8"); await handle.sync(); }
    finally { await handle.close(); }
    await rename(temp, file);
  } catch {
    await unlink(temp).catch(() => {});
    throw new ExternalStoreError();
  }
}

const queues = new Map<string, Promise<unknown>>();
/** One at a time per key. Work queued under a key must not wait for that key again. */
export function serializeExternal<T>(key: string, work: () => Promise<T>): Promise<T> {
  const next = (queues.get(key) ?? Promise.resolve()).then(work);
  const tail = next.catch(() => {});
  queues.set(key, tail);
  void tail.then(() => { if (queues.get(key) === tail) queues.delete(key); });
  return next;
}

export async function readPrograms(): Promise<ExternalPrograms> {
  return await read(programsFile(), ProgramsSchema) ?? { version: 1, enabled: false, programs: [] };
}
export function changePrograms<T>(change: (current: ExternalPrograms) => { next: ExternalPrograms; result: T }): Promise<T> {
  return serializeExternal("programs", async () => {
    const { next, result } = change(await readPrograms());
    await write(programsFile(), ProgramsSchema, next);
    return result;
  });
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
/** 256 random bits, so a plain hash is enough to keep. */
export function newToken(): { token: string; tokenHash: string } {
  const token = "atrium_" + randomBytes(32).toString("base64url");
  return { token, tokenHash: sha256(token) };
}
export function programOf(programs: ExternalPrograms, token: string): ExternalProgram | null {
  const hash = Buffer.from(sha256(token), "hex");
  return programs.programs.find(program => timingSafeEqual(Buffer.from(program.tokenHash, "hex"), hash)) ?? null;
}

/** The same program and request always name the same team, also when a file was lost in between. */
export function externalTeamId(hostId: string, programId: string, requestId: string): string {
  return "ext-" + sha256(JSON.stringify(["atrium-external-team", 1, hostId, programId, requestId])).slice(0, 32);
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, entry]) => [key, canonical(entry)]));
}
/** Key order does not count. */
export const contentDigest = (value: unknown) => sha256(JSON.stringify(canonical(value)));

export async function readExternalRecord(teamId: string): Promise<ExternalRecord | null> {
  const record = await read(recordFile(teamId), ExternalRecordSchema);
  if (record && record.teamId !== teamId) throw new ExternalStoreError();
  return record;
}
export async function writeExternalRecord(record: ExternalRecord): Promise<ExternalRecord> {
  await write(recordFile(record.teamId), ExternalRecordSchema, record);
  return record;
}
/** Changes what is stored about a team, always from its latest state. Null when nothing is. */
export function updateExternalRecord(teamId: string, change: (record: ExternalRecord) => ExternalRecord): Promise<ExternalRecord | null> {
  return serializeExternal("record:" + teamId, async () => {
    const record = await readExternalRecord(teamId);
    if (!record) return null;
    const next = change(record);
    return next === record ? record : writeExternalRecord(next);
  });
}
/** Called right before a report is saved, so an ID the program read earlier never stands for a new one.
 * The lead's report does not wait for a file that cannot be written: that team is refused anyway. */
export async function countExternalReport(teamId: string): Promise<void> {
  if (!/^ext-[0-9a-f]{32}$/.test(teamId)) return;
  await updateExternalRecord(teamId, record => ({ ...record, reports: record.reports + 1 }))
    .catch(() => console.warn("[atrium] external team: could not count a report"));
}
/** Every record that can be read; a damaged one belongs to nobody that can be named. */
export async function listExternalRecords(): Promise<ExternalRecord[]> {
  let names: string[];
  try { names = await readdir(join(root(), "teams")); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new ExternalStoreError();
  }
  const ids = names.filter(file => /^ext-[0-9a-f]{32}\.json$/.test(file)).map(file => file.slice(0, -".json".length));
  return (await Promise.all(ids.map(id => readExternalRecord(id).catch(() => null)))).filter(record => record !== null);
}
