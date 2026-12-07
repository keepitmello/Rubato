// Removing a project from the phone, as Settings > Projects does it for one chosen project and the
// Mac's project list does it from a row: one confirmation that counts the threads it deletes,
// then every checkout of the project goes with its threads and drafts. Files on disk stay.
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts";
import { planProjectRemoval } from "@t3tools/client-runtime/state/projects";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { useGT, useMessages } from "gt-react-native";
import { useCallback, useRef } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { appAtomRegistry } from "../../state/atom-registry";
import { useThreadShells } from "../../state/entities";
import { readUnloadedThreadCount } from "../../state/olderSettledShelf";
import { projectEnvironment } from "../../state/projects";
import { readEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  clearComposerDraft,
  composerDraftsAtom,
  findNewTaskDraftKeys,
  waitForComposerDraftsLoaded,
} from "../../state/use-composer-drafts";

export interface RemovableProject {
  readonly title: string;
  readonly projects: ReadonlyArray<EnvironmentProject>;
}

/** Asks once, then removes every checkout of the project. `onRemoved` runs once it is gone. */
export function useRemoveProject(onRemoved?: (project: RemovableProject) => void) {
  const gt = useGT();
  const m = useMessages();
  const threads = useThreadShells();
  const deleteProject = useAtomCommand(projectEnvironment.delete, { reportFailure: false });
  const pending = useRef(false);

  return useCallback(
    (target: RemovableProject) => {
      if (pending.current) return;
      const members = target.projects;
      const allowed = () => {
        if (members.every((member) => readEnvironmentScope(member.environmentId, AuthOrchestrationOperateScope))) {
          return true;
        }
        Dialog.alert(
          gt`Failed to remove project`,
          gt`This connection cannot change projects in this environment.`,
        );
        return false;
      };
      if (!allowed()) return;
      const plan = planProjectRemoval(
        {
          members,
          groupMemberCount: members.length,
          hasOtherMembers: false,
          displayName: target.title,
          threads,
          unloadedThreadCount: readUnloadedThreadCount(members, threads),
        },
        m,
      );
      pending.current = true;
      const settle = () => {
        pending.current = false;
      };
      Dialog.confirm({
        title: gt`Remove project`,
        message: plan.confirmationMessage,
        confirmText: gt`Remove project`,
        destructive: true,
        onCancel: settle,
        onConfirm: () => {
          void (async () => {
            if (!allowed()) return;
            for (const member of members) {
              const result = await deleteProject({
                environmentId: member.environmentId,
                input: { projectId: member.id, force: true },
              });
              if (result._tag === "Failure") {
                if (!isAtomCommandInterrupted(result)) {
                  const error = squashAtomCommandFailure(result);
                  Dialog.alert(
                    gt`Failed to remove "${{ project: member.title }}"`,
                    error instanceof Error
                      ? (errorDisplayMessage(error, m) ?? error.message)
                      : gt`An error occurred.`,
                  );
                }
                return;
              }
              await waitForComposerDraftsLoaded()
                .then(() => {
                  for (const draftKey of findNewTaskDraftKeys(appAtomRegistry.get(composerDraftsAtom), {
                    environmentId: member.environmentId,
                    projectId: member.id,
                  })) {
                    clearComposerDraft(draftKey);
                  }
                })
                .catch((error) => {
                  console.warn("[project-removal] could not clear composer drafts", error);
                });
            }
            onRemoved?.(target);
          })().finally(settle);
        },
      });
    },
    [deleteProject, gt, m, onRemoved, threads],
  );
}
