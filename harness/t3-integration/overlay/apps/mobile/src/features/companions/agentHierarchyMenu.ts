import {
  flattenAgentHierarchy,
  hierarchyAncestors,
  type AgentHierarchy,
  type AgentHierarchyNode,
} from "@t3tools/shared/rubatoAgentTranscript";

import type { AppBarMenu } from "../../components/ui/AppBar.types";
import { phoneLocale } from "./copy";
import { navigateToConversation, type ConversationNavigation } from "./sessionActivityNavigation";

const l = (ko: string, en: string) => phoneLocale().startsWith("ko") ? ko : en;

export function hierarchyAgentActive(node: AgentHierarchyNode) {
  return node.status === "running" || node.status === "pending";
}

export function hierarchyStatus(status: string | undefined) {
  switch (status) {
    case "running": return l("작업 중", "Working");
    case "pending":
    case "waiting": return l("대기 중", "Waiting");
    case "idle": return l("멈춰 있음", "Idle");
    case "completed": return l("완료", "Completed");
    case "error":
    case "failed": return l("실패", "Failed");
    case "cancelled":
    case "interrupted":
    case "lost":
    case "stopped": return l("중단", "Stopped");
    default: return "";
  }
}

function roleLabel(node: AgentHierarchyNode) {
  if (node.kind === "companion") return l("컴패니언", "Companion");
  if (node.kind === "lead") return l("리드", "Lead");
  switch (node.role?.toLowerCase()) {
    case "owner": return l("오너", "Owner");
    case "verifier": return l("검증자", "Verifier");
    case "member": return l("팀원", "Team member");
    case "agent":
    case "subagent":
    case undefined: return l("서브에이전트", "Subagent");
    default: return node.role;
  }
}

interface WorkFlowSource {
  readonly environmentId: string;
  readonly rootThreadId: string;
  readonly cwd?: string | null | undefined;
  readonly hierarchy?: AgentHierarchy | null | undefined;
}

export function buildWorkFlowMenu({ hierarchy, onJump }: WorkFlowSource & {
  readonly onJump: (node: AgentHierarchyNode) => void;
}): AppBarMenu | null {
  if (!hierarchy || hierarchy.nodes.length <= 1) return null;
  const menu = {
    id: "rubato-workflow",
    title: l("작업 흐름", "Work flow"),
    icon: "flowchart" as const,
    separateBackground: true,
    items: flattenAgentHierarchy(hierarchy).map(({ node, depth, isCurrent }) => ({
      id: node.id,
      title: depth === 0 ? node.label : `${"  ".repeat(depth - 1)}↳ ${node.label}`,
      subtitle: [roleLabel(node), node.team, hierarchyStatus(node.status)].filter(Boolean).join(" · "),
      selected: isCurrent,
      onPress: () => { if (!isCurrent) onJump(node); },
    })),
  };
  return menu;
}

export function navigateToHierarchyNode(
  navigation: ConversationNavigation,
  { node, environmentId, rootThreadId, cwd, hierarchy, fromSheet = false }: WorkFlowSource & {
    readonly node: AgentHierarchyNode;
    readonly fromSheet?: boolean;
  },
) {
  if (node.kind === "companion") {
    if (node.companionId) navigateToConversation(navigation, {
      name: "CompanionRoom",
      params: { companionId: node.companionId, environmentId, ...(node.threadId ? { threadId: node.threadId } : {}) },
    }, { fromSheet });
    return;
  }
  if (node.kind === "lead") {
    navigateToConversation(navigation, {
      name: "Thread", params: { environmentId, threadId: node.threadId ?? rootThreadId },
    }, { fromSheet });
    return;
  }
  if (!node.taskId) return;
  const params = {
    environmentId, threadId: rootThreadId, ...(cwd ? { cwd } : {}), taskId: node.taskId, title: node.label,
    model: node.model ?? null, ...(node.effort ? { effort: node.effort } : {}), live: hierarchyAgentActive(node),
  };
  const descending = hierarchyAncestors(hierarchy, node.id).some(({ id }) => id === hierarchy?.currentId);
  navigateToConversation(navigation, { name: "RubatoAgentConversation", params }, { fromSheet, descending });
}
