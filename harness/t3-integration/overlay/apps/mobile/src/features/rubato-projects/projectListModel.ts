// The phone's project list (project-list-edits.mjs): what Choose project and Settings > Projects
// show and what a swipe removes. Both list the same projects in the same order, so a project
// removed in one is gone from the other and from the Mac, which removes the same server entry.
import { pickableProjectGroups } from "@t3tools/client-runtime/state/project-grouping";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import { isScratchProject, planProjectRemoval } from "@t3tools/client-runtime/state/projects";
import type { EnvironmentProject, EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";

export interface ListedProjectScope {
  readonly key: string;
  readonly title: string;
  readonly pinned: boolean;
  readonly archived: boolean;
  readonly projects: ReadonlyArray<EnvironmentProject>;
}

/**
 * The projects a person picks from: open ones, pinned first, without the No project home (it has
 * its own row and is not something to remove).
 */
export function listedProjectScopes<S extends ListedProjectScope>(
  scopes: ReadonlyArray<S>,
  scratchRootOf: (project: EnvironmentProject) => string | null | undefined,
): S[] {
  return pickableProjectGroups(scopes).filter(
    (scope) => !scope.projects.every((project) => isScratchProject(project, scratchRootOf(project) ?? undefined)),
  );
}

export function removalConfirmation(
  title: string,
  members: readonly EnvironmentProject[],
  threads: readonly EnvironmentThreadShell[],
  unloadedThreadCount: number,
  ko: boolean,
) {
  const plan = planProjectRemoval({
    members, groupMemberCount: members.length, hasOtherMembers: false, displayName: title,
    threads, unloadedThreadCount,
  });
  // The plan exposes matched threads, not its displayed count. Include the older settled shelf once.
  const count = plan.projectThreads.filter((thread) => isListedThreadLineage(thread.lineage)).length + unloadedThreadCount;
  const scope = members.length === 1 ? members[0]!.workspaceRoot
    : ko ? `작업 공간 ${members.length}개` : `${members.length} workspaces`;
  return {
    title: ko ? `‘${title}’ 프로젝트를 제거할까요?` : `Remove “${title}” from Rubato?`,
    message: ko
      ? `스레드 ${count}개와 아카이브한 스레드, 작성 중인 메시지가 삭제됩니다. 되돌릴 수 없습니다.\n디스크의 파일과 프로바이더 세션은 그대로 둡니다.\n\n${scope}`
      : `${count} ${count === 1 ? "thread" : "threads"}, archived threads and drafts will be deleted. This can’t be undone.\nFiles on disk and provider sessions stay intact.\n\n${scope}`,
    confirmText: ko ? "Rubato에서 제거하기" : "Remove from Rubato",
  };
}
