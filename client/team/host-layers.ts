import type { createHostRegistry, TeamHost, TeamRoute } from "./host-registry";

type Registry = ReturnType<typeof createHostRegistry>;

/** The parts of another build's registry this build reads. Older releases have all of them (#176). */
export type ForeignRegistry = Pick<Registry, "route" | "readyRoute" | "snapshot" | "subscribe" | "read" | "setOnline">;

export function isForeignRegistry(value: unknown): value is ForeignRegistry {
  if (!value || typeof value !== "object") return false;
  const r = value as Record<string, unknown>;
  return ["route", "readyRoute", "snapshot", "subscribe", "read", "setOnline"].every(name => typeof r[name] === "function");
}

/**
 * A development build serves hosts that run only the released Atrium through that release's own
 * installation. The development installation wins wherever it is installed; the release one is
 * used only for hosts where this build never identified itself. The release registry is read,
 * never created here, so a release bundle never runs this build's registry code.
 */
export function layerRegistries(own: Registry, findRelease: () => ForeignRegistry | null) {
  // A host this build has a source for, even one that is loading or failing, stays on this build.
  const absent = (status: TeamHost["status"]) => status === "unavailable" || status === "not-installed";
  const mine = (hostId: string) => !absent(own.snapshot(hostId, "", true).status);
  const release = (hostId: string) => mine(hostId) ? null : findRelease();
  let known: ForeignRegistry | null = null;
  let releaseRead = 0;

  return {
    route(hostId: string): TeamRoute | null {
      return own.route(hostId) ?? release(hostId)?.route(hostId) ?? null;
    },
    readyRoute(hostId: string): TeamRoute | null {
      return own.readyRoute(hostId) ?? release(hostId)?.readyRoute(hostId) ?? null;
    },
    snapshot(hostId: string, label: string, online: boolean): TeamHost & { release?: true } {
      const base = own.snapshot(hostId, label, online);
      if (!absent(base.status)) return base;
      const other = findRelease()?.snapshot(hostId, label, online);
      return other && !absent(other.status) ? { ...other, release: true } : base;
    },
    setOnline(ids: ReadonlySet<string>) {
      own.setOnline(ids);
      // The release sidebar may not be the one drawn, so nobody else brings its hosts online.
      findRelease()?.setOnline(ids);
    },
    /** Revision across both builds; the release part changes when its registry appears or updates. */
    read(): string {
      const other = findRelease();
      if (other !== known) { known = other; releaseRead++; }
      return `${own.read()}:${releaseRead}:${other?.read() ?? "-"}`;
    },
    subscribe(listener: () => void) {
      const offOwn = own.subscribe(listener);
      let offRelease: (() => void) | undefined;
      let timer: ReturnType<typeof setInterval> | undefined;
      const attach = () => {
        const other = findRelease();
        if (!other) return false;
        offRelease = other.subscribe(listener);
        listener();
        return true;
      };
      // A release bundle can load after this one; look for it until it shows up.
      if (!attach()) timer = setInterval(() => { if (attach()) clearInterval(timer); }, 1_000);
      return () => { offOwn(); offRelease?.(); clearInterval(timer); };
    },
  };
}
