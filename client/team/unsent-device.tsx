import { useCallback, useEffect, useRef } from "react";
import { useSettings } from "@getpaseo/plugin/client";
import { teamUnsentSettings } from "./settings";
import { unsentTeams } from "./unsent";

export const DEVICE_SAVE_MS = 500;

/** Reads and writes unsent teams where there is no localStorage (phones). Draws nothing, and is a
 * component of its own so a save redraws only this. Memory always holds the latest: a save that
 * cannot run now (one is on its way, or it failed) is made at the next change or the next screen. */
export function UnsentTeamsOnDevice({ onReady }: { onReady(): void }) {
  const settings = useSettings(teamUnsentSettings);
  const latest = useRef(settings);
  latest.current = settings;
  const ready = useRef(onReady);
  ready.current = onReady;
  const tried = useRef(-1);
  const flush = useCallback(() => {
    const current = latest.current;
    const version = unsentTeams.version();
    if (current.status !== "ready" || current.saving || !unsentTeams.dirty() || tried.current === version) return;
    tried.current = version;
    void current.save({ entries: unsentTeams.forDevice() }, current.revision).then(saved => { if (saved) unsentTeams.savedToDevice(version); }).catch(() => {});
  }, []);
  const saving = settings.status === "ready" && settings.saving;
  useEffect(() => {
    if (settings.status === "loading") return;
    if (settings.status === "ready") unsentTeams.readDevice(settings.values.entries);
    ready.current();
    // After the read, what an earlier screen could not save; after a save, what changed meanwhile.
    if (!saving) flush();
  }, [settings.status, saving, flush]);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = unsentTeams.subscribe(() => { clearTimeout(timer); timer = setTimeout(flush, DEVICE_SAVE_MS); });
    return () => { stop(); clearTimeout(timer); flush(); };
  }, [flush]);
  return null;
}
