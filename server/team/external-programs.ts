// Which other programs may run teams (docs/external-team-api.md, section 3).
import { randomUUID } from "node:crypto";
import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  addExternalProgram, enableExternalPrograms, MAX_EXTERNAL_PROGRAMS, readExternalPrograms, removeExternalProgram, renewExternalToken,
  type ExternalProgramsErrorCode,
} from "../../shared/team/external-programs-rpc";
import { clearLimits } from "./external-limits";
import { changePrograms, listExternalRecords, newToken, readPrograms, type ExternalPrograms } from "./external-store";

class Refused extends Error {
  constructor(readonly code: ExternalProgramsErrorCode) { super(code); }
}

const shown = ({ enabled, programs }: ExternalPrograms) => ({
  enabled, programs: programs.map(({ id, name, createdAt, tokenIssuedAt }) => ({ id, name, createdAt, tokenIssuedAt })),
});
const change = (edit: (current: ExternalPrograms) => ExternalPrograms) => changePrograms(current => {
  const next = edit(current);
  return { next, result: next };
});

export function registerExternalPrograms(server: PluginServerContext): void {
  async function answer<T extends object>(work: () => Promise<T>) {
    try { return await work(); }
    catch (error) { return { status: "error" as const, code: error instanceof Refused ? error.code : "storage-error" as const }; }
  }
  /** Any process that reaches the daemon can add a program, so the user hears of every new token. */
  async function announce(title: string, name: string): Promise<void> {
    try {
      await server.notifications.send({
        title,
        body: `"${name}" can start agent teams on this computer. If this was not you, remove it in Settings, External programs.`,
        open: { type: "screen", screenId: "external-programs" },
      });
    } catch (error) { console.warn("[atrium] external program: no notification:", error instanceof Error ? error.message : String(error)); }
  }
  /** Atrium does nothing more by itself for teams whose program may not run them any longer. */
  async function withdraw(programId: string | null): Promise<void> {
    for (const record of await listExternalRecords().catch(() => [])) {
      if (programId === null || record.programId === programId) await clearLimits(record.hostId, record.teamId).catch(() => {});
    }
  }

  server.handle(readExternalPrograms, () => answer(async () => ({ status: "ready" as const, ...shown(await readPrograms()) })));
  server.handle(enableExternalPrograms, ({ enabled }) => answer(async () => {
    const next = await change(current => ({ ...current, enabled }));
    if (!enabled) await withdraw(null);
    return { status: "ready" as const, ...shown(next) };
  }));
  server.handle(addExternalProgram, ({ name }) => answer(async () => {
    const { token, tokenHash } = newToken();
    const id = "prg-" + randomUUID();
    const at = new Date().toISOString();
    const next = await change(current => {
      if (current.programs.some(program => program.name.toLowerCase() === name.toLowerCase())) throw new Refused("name-taken");
      if (current.programs.length >= MAX_EXTERNAL_PROGRAMS) throw new Refused("too-many");
      return { ...current, programs: [...current.programs, { id, name, tokenHash, createdAt: at, tokenIssuedAt: at }] };
    });
    void announce("External program added", name);
    return { status: "issued" as const, programId: id, token, ...shown(next) };
  }));
  server.handle(renewExternalToken, ({ id }) => answer(async () => {
    const { token, tokenHash } = newToken();
    const next = await change(current => {
      if (!current.programs.some(program => program.id === id)) throw new Refused("not-found");
      return { ...current, programs: current.programs.map(program => program.id === id ? { ...program, tokenHash, tokenIssuedAt: new Date().toISOString() } : program) };
    });
    void announce("New token for an external program", next.programs.find(program => program.id === id)!.name);
    return { status: "issued" as const, programId: id, token, ...shown(next) };
  }));
  server.handle(removeExternalProgram, ({ id }) => answer(async () => {
    const next = await change(current => ({ ...current, programs: current.programs.filter(program => program.id !== id) }));
    await withdraw(id);
    return { status: "ready" as const, ...shown(next) };
  }));
}
