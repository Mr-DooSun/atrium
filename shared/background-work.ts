type WithBackgroundWork = { backgroundWork?: { count?: number; runningCount?: number } | null };

/** Work the session left running after its turn. As in Paseo, only running items count where the host tells them apart. */
export function hasRunningBackgroundWork({ backgroundWork }: WithBackgroundWork): boolean {
  return (backgroundWork?.runningCount ?? backgroundWork?.count ?? 0) > 0;
}
