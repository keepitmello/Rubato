import type { OrchestrationV2Subagent, ScopedThreadRef } from "@t3tools/contracts";
import { useEffect } from "react";
import { watchPanelViews } from "~/rubatoPanelViews";
import { useRightPanelStore } from "~/rightPanelStore";
import { openBrowserMirrorOverlay } from "~/state/rubatoBrowserMirror";
import { useRubatoSessionState } from "~/state/rubatoSessionState";
import { RubatoBrowserMirrorOverlay } from "../RubatoBrowserMirrorPanel";
import {
  deriveAgentPanelModel,
  formatSpeedLabel,
  mergeRubatoAgents,
  rubatoAgentsFromProjectedSubagents,
  rubatoAgentsFromSessionState,
} from "../rubatoAgentPanelModel";
import { RubatoColdCacheConfirmHost } from "./RubatoColdCacheConfirm";
import { RubatoCompanionModelSwitchHost } from "./RubatoCompanionModelSwitchDialog";

// One session subscription feeds the roster, launcher badge and composer cache/speed.
export function useRubatoChatSurfaces(
  thread: ScopedThreadRef | null,
  server: boolean,
  projected: readonly OrchestrationV2Subagent[] | undefined,
  showingAgents: boolean,
) {
  const rubatoSessionState = useRubatoSessionState(server ? thread : null);
  const agentPanelModel = deriveAgentPanelModel({
    agents: mergeRubatoAgents(
      rubatoAgentsFromSessionState(rubatoSessionState),
      rubatoAgentsFromProjectedSubagents(projected),
    ),
  });
  useEffect(() => watchPanelViews(), []);
  const onAddAgents = () => {
    if (thread) useRightPanelStore.getState().open(thread, "agents");
  };
  return {
    rubatoSessionState,
    agentPanelModel,
    sessionSpeedLabel: rubatoSessionState.speedIndex === null ? null : formatSpeedLabel(rubatoSessionState.speedIndex),
    panelActions: {
      onAddAgents,
      agentsAvailable: thread !== null,
      liveAgentCount: showingAgents ? 0 : agentPanelModel.activeBadgeCount,
      onAddBrowserMirror: () => { if (thread) openBrowserMirrorOverlay(thread.environmentId, thread.threadId); },
      browserMirrorAvailable: thread !== null,
    },
  };
}

export function RubatoChatHosts({ threadKey, thread, server, embedded }: {
  threadKey: string;
  thread: ScopedThreadRef | null;
  server: boolean;
  embedded: boolean;
}) {
  return (
    <>
      <RubatoColdCacheConfirmHost threadKey={threadKey} />
      <RubatoCompanionModelSwitchHost />
      {!embedded && server && thread && <RubatoBrowserMirrorOverlay environmentId={thread.environmentId} threadId={thread.threadId} />}
    </>
  );
}
