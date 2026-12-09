import { useRef, useState } from "react";
import { Pressable } from "react-native";
import { useAgent, usePaseo, useTranslation, type AgentRef, type WorkspaceRef } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { TITLE_LINE, type Palette } from "./look";
import { sidebarText } from "./sidebar-strings";

/** A manually-created Paseo child session, not a provider-internal subagent or a team. */
export function ChildAgentButton({ parent, workspace, p, guard, onOpen }: {
  parent: AgentRef; workspace: WorkspaceRef; p: Palette; guard(action: () => void): () => void; onOpen(ref: AgentRef): void;
}) {
  const paseo = usePaseo();
  const toast = useToast();
  const { t } = useTranslation(sidebarText);
  const config = useAgent(parent, (agent) => ({ provider: agent.provider, model: agent.model }));
  const [pending, setPending] = useState(false);
  const busy = useRef(false);
  const create = async () => {
    if (!config?.model || busy.current) return;
    busy.current = true;
    setPending(true);
    try {
      const provider = config.provider + "/" + config.model;
      const child = await paseo.workspaces.ref(workspace).agents.create({ config: { provider }, parent: parent.id });
      onOpen({ kind: "agent", hostId: parent.hostId, id: child.id, key: JSON.stringify([parent.hostId, child.id]) });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("createChildAgent"));
    } finally {
      busy.current = false;
      setPending(false);
    }
  };
  return <Pressable accessibilityRole="button" accessibilityLabel={t("createChildAgent")}
    disabled={!config?.model || pending} hitSlop={6} onPress={guard(() => { void create(); })}
    style={({ pressed }) => ({ width: 22, height: TITLE_LINE, borderRadius: 5, alignItems: "center",
      justifyContent: "center", opacity: pending || !config?.model ? 0.5 : 1, backgroundColor: pressed ? p.pressed : "transparent" })}>
    <Icon name="Plus" size={14} color={p.muted} />
  </Pressable>;
}
