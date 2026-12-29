// Gives a client module loaded in the sandbox the sidebar's shared facts (client/session-facts.tsx),
// read from the test's own agents and workspaces each time they are asked.
import { hasTeamOwnershipHint } from "../../shared/team/archive-rpc.ts";
import * as subagentRows from "../../client/subagent-rows-logic.ts";
import { loadClient } from "./client-sandbox.ts";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
type Row = { id?: string; hostId?: string; ref: Any } & Record<string, Any>;

const grouped = (rows: readonly Row[], keyOf: (row: Any) => string) => rows.map(row => ({ key: keyOf(row), items: [{ id: row.id, hostId: row.hostId, ...row.ref }] }));

/** Modules for `loadClient`: "./session-facts" (the real one) and "./own-host". */
export function sessionFactsModules(react: Any, options: { ownHost?: string | null; agents?: () => readonly Row[]; workspaces?: () => readonly Row[] } = {}) {
  const ownHost = options.ownHost ?? null;
  const own = { useOwnHost: () => ownHost, OwnHostContext: react.createContext(ownHost) };
  const facts = loadClient("client/session-facts.tsx", ["FactsContext"], { react, modules: {
    "../shared/team/archive-rpc": { hasTeamOwnershipHint }, "./marks": loadClient("client/marks.tsx", [], { modules: { "./subagent-rows-logic": subagentRows } }), "./own-host": own, "./subagent-rows-logic": subagentRows,
  } });
  facts.FactsContext._currentValue = {
    read: () => facts.sessionFacts(grouped(options.agents?.() ?? [], facts.agentFactKey), grouped(options.workspaces?.() ?? [], facts.workspaceFactKey)),
    set() {}, subscribe: () => () => {},
  };
  return { "./session-facts": facts, "./own-host": own };
}
