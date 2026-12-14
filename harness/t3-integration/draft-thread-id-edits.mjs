// New threads stopped launching with "Failed to launch thread" (user 정우용, 2026-12-05):
// "재발 안하게 작업하고, 다른 기기에서도 같은 문제 안 발생하게 하고, t3랑 무관하게 루바토가 잘 뜨게 해야함".
//
// The app keeps one unsent draft per project, with the thread id it will create, and reuses it
// while no thread with that id is loaded. Archived threads are never loaded, so a draft pointing
// at one looked unused forever: each send asked the server to create that id again and was
// refused. Drafts like that came back with the 2026-12-04 move to the rubato-desktop profile,
// whose first start imported the browser storage of the October t3code profile instead of the
// t3code-v2 one Rubato had used until then (apply.mjs, DesktopLegacyLocalStorage).
//
// - On each connection the app asks which unsent drafts point at a thread that already exists
//   and gives those a fresh id, keeping their text. Devices that already imported old drafts
//   heal before their first send.
// - If a send still meets a taken id (a race, or a thread deleted elsewhere), the server marks
//   the refusal and the draft takes a fresh id with its text, so the next send starts the thread.
export const draftThreadIdOverlays = [
  'apps/server/src/orchestration-v2/rubatoLaunchThreadIdInUse.ts',
  'apps/server/src/orchestration-v2/rubatoLaunchThreadIdInUse.test.ts',
  'apps/web/src/components/chat/rubatoDraftThreadIdInUse.ts',
  'apps/web/src/components/chat/rubatoDraftThreadIdInUse.test.ts',
  'apps/web/src/hooks/useRubatoStaleDraftSweep.ts',
  'apps/web/src/hooks/useRubatoStaleDraftSweep.test.ts',
];

export const DRAFT_THREAD_ID_IN_USE_MESSAGE =
  "This draft's thread had already started, so it got a new thread. Send again.";

export const draftThreadIdEdits = {
  // On each connection the app asks which unsent drafts point at a thread that already
  // exists and gives those a fresh id, so the first send after an update does not fail either.
  // Mounted beside the window-material sync, on every app shell (window-material-edits.mjs).
  'apps/web/src/routes/__root.tsx': [
    [
      'import { useRubatoWindowMaterialSync } from "../rubatoWindowMaterial";\n',
      'import { useRubatoWindowMaterialSync } from "../rubatoWindowMaterial";\n'
        + 'import { useRubatoStaleDraftSweep } from "../hooks/useRubatoStaleDraftSweep";\n',
      'replace',
    ],
    [
      '  useRubatoWindowMaterialSync();\n',
      '  useRubatoWindowMaterialSync();\n'
        + '  // Rubato: drafts whose thread id is already taken get a fresh one (draft-thread-id-edits.mjs).\n'
        + '  useRubatoStaleDraftSweep();\n',
      'replace',
    ],
  ],
  'packages/contracts/src/orchestrationV2.ts': [
    [
      '  "OrchestrationV2ThreadLaunchError",\n  {\n    commandId: CommandId,\n    projectId: ProjectId,\n    message: Schema.String,\n',
      '  "OrchestrationV2ThreadLaunchError",\n  {\n    commandId: CommandId,\n    projectId: ProjectId,\n    message: Schema.String,\n'
        + '    // Rubato: another thread already holds the requested id (draft-thread-id-edits.mjs).\n'
        + '    threadIdInUse: Schema.optional(Schema.Boolean),\n',
      'replace',
    ],
  ],
  'apps/server/src/ws.ts': [
    [
      'import * as ThreadLaunchService from "./orchestration-v2/ThreadLaunchService.ts";\n',
      'import * as ThreadLaunchService from "./orchestration-v2/ThreadLaunchService.ts";\n'
        + 'import { launchThreadIdInUse } from "./orchestration-v2/rubatoLaunchThreadIdInUse.ts";\n',
      'replace',
    ],
    [
      '                    ThreadLaunchError: (cause) =>\n'
        + '                      new OrchestrationV2ThreadLaunchError({\n'
        + '                        commandId: input.commandId,\n'
        + '                        projectId: input.projectId,\n'
        + '                        message: "Failed to launch thread",\n'
        + '                        cause,\n'
        + '                        ...(isOrchestratorThreadAlreadyExistsError(cause.cause)\n'
        + '                          ? { threadIdTaken: true as const }\n'
        + '                          : {}),\n'
        + '                      }),\n',
      '                    ThreadLaunchError: (cause) =>\n'
        + '                      new OrchestrationV2ThreadLaunchError({\n'
        + '                        commandId: input.commandId,\n'
        + '                        projectId: input.projectId,\n'
        + '                        message: "Failed to launch thread",\n'
        + '                        ...(launchThreadIdInUse(cause) ? { threadIdInUse: true } : {}),\n'
        + '                        cause,\n'
        + '                        ...(isOrchestratorThreadAlreadyExistsError(cause.cause)\n'
        + '                          ? { threadIdTaken: true as const }\n'
        + '                          : {}),\n'
        + '                      }),\n',
      'replace',
    ],
  ],
  // The launch path ws.ts calls: a second create on a held id is the refusal the client re-keys on.
  'apps/server/src/orchestration-v2/ThreadLaunchService.test.ts': [
    [
      'import * as EffectOutbox from "./EffectOutbox.ts";\n',
      'import * as EffectOutbox from "./EffectOutbox.ts";\n'
        + 'import { launchThreadIdInUse } from "./rubatoLaunchThreadIdInUse.ts";\n',
      'replace',
    ],
    [
      '        const settled = yield* preparationSettled(threadId);\n'
        + '        assert.equal(settled.runs[0]?.status, "starting");\n',
      '        const settled = yield* preparationSettled(threadId);\n'
        + '        assert.equal(settled.runs[0]?.status, "starting");\n'
        + '        const duplicate = yield* launches\n'
        + '          .launch(launchInput({ command: "command:launch:duplicate-id", thread: threadId, message: "Again" }))\n'
        + '          .pipe(Effect.flip);\n'
        + '        assert.equal(duplicate._tag, "ThreadLaunchError");\n'
        + '        if (duplicate._tag !== "ThreadLaunchError") return;\n'
        + '        assert.isTrue(launchThreadIdInUse(duplicate));\n',
      'replace',
    ],
  ],
  'apps/web/src/components/chat/useComposerSend.ts': [
    [
      'import { wasBootstrapThreadDeleted, wasLaunchThreadIdTaken } from "@t3tools/client-runtime/errors";\n',
      'import { wasBootstrapThreadDeleted, wasLaunchThreadIdTaken } from "@t3tools/client-runtime/errors";\n'
        + 'import {\n  threadIdAfterFailedDraftLaunch,\n  wasLaunchThreadIdInUse,\n} from "./rubatoDraftThreadIdInUse";\n',
      'replace',
    ],
    [
      '        const failureError = squashAtomCommandFailure(failure);\n'
        + '        restoreFailedDraftThread(\n'
        + '          draftId,\n'
        + '          draftThread,\n'
        + '          wasBootstrapThreadDeleted(failureError) || wasLaunchThreadIdTaken(failureError)\n'
        + '            ? newThreadId()\n'
        + '            : threadIdForSend,\n'
        + '        );\n',
      '        // Rubato: a draft whose id another thread holds takes a fresh one (draft-thread-id-edits.mjs).\n'
        + '        const failureError = squashAtomCommandFailure(failure);\n'
        + '        restoreFailedDraftThread(\n'
        + '          draftId,\n'
        + '          draftThread,\n'
        + '          threadIdAfterFailedDraftLaunch({\n'
        + '            error: failureError,\n'
        + '            bootstrapThreadDeleted:\n'
        + '              wasBootstrapThreadDeleted(failureError) || wasLaunchThreadIdTaken(failureError),\n'
        + '            threadId: threadIdForSend,\n'
        + '            mint: newThreadId,\n'
        + '          }),\n'
        + '        );\n',
      'replace',
    ],
    [
      '        setThreadError(\n'
        + '          threadIdForSend,\n'
        + '          thrownErrorMessage(error, m) ?? m(msg("Failed to send message.")),\n'
        + '        );\n',
      '        setThreadError(\n'
        + '          threadIdForSend,\n'
        + '          wasLaunchThreadIdInUse(error)\n'
        + `            ? m(msg(${JSON.stringify(DRAFT_THREAD_ID_IN_USE_MESSAGE)}))\n`
        + '            : (thrownErrorMessage(error, m) ?? m(msg("Failed to send message."))),\n'
        + '        );\n',
      'replace',
    ],
  ],
};
