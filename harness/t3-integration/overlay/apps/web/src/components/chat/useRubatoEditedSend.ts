import { CommandId, type ScopedThreadRef } from "@t3tools/contracts";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { useComposerDraftStore } from "~/composerDraftStore";
import { randomUUID, newMessageId } from "~/lib/utils";
import { readPreparedConnection } from "~/state/session";
import { isCompanionThread } from "~/state/rubatoCompanion";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import { DEFAULT_INTERACTION_MODE, type ChatMessage } from "~/types";
import { prepareRevertedMessageAttachments, waitForRevertedMessage } from "../ChatView.logic";
import type { useComposerSend } from "./useComposerSend";
import {
  messageRewindTarget,
  plainTextOf,
  type RubatoMessageEdit,
  rewindCompanionMessage,
  uploadAgain,
  useRubatoMessageEditHost,
  withUploadedAttachments,
} from "./RubatoMessageEdit";

type EditInput = Pick<Parameters<typeof useComposerSend>[0],
  | "routeThreadKey" | "environmentId" | "activeThread" | "activeEnvironmentUnavailable"
  | "phase" | "isSendBusy" | "isRevertingCheckpoint" | "composerRef" | "composerDraftTarget"
  | "beginLocalDispatch" | "setThreadError" | "setOptimisticUserMessages" | "resetLocalDispatch"
  | "persistThreadSettingsForNextTurn" | "localCheckoutBranchMismatch" | "runtimeMode" | "clearUsageLimitsFor"
> & {
  timelineMessages: readonly ChatMessage[];
  routeThreadRef: ScopedThreadRef;
  supportsConversationRollback: boolean;
  sendInFlightRef: { current: boolean };
  createAttachmentAssetUrl: Parameters<typeof prepareRevertedMessageAttachments>[0]["createAssetUrl"];
  scrollToEnd: () => void;
};

// Upload before rewinding: the server prunes attachments owned by dropped messages.
export function useRubatoEditedSend({
  routeThreadKey, environmentId, activeThread, activeEnvironmentUnavailable, timelineMessages,
  phase, isSendBusy, isRevertingCheckpoint, composerRef, composerDraftTarget, sendInFlightRef,
  beginLocalDispatch, setThreadError, setOptimisticUserMessages, resetLocalDispatch,
  persistThreadSettingsForNextTurn, localCheckoutBranchMismatch, runtimeMode, clearUsageLimitsFor,
  routeThreadRef, supportsConversationRollback, createAttachmentAssetUrl, scrollToEnd,
}: EditInput) {
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const revertEditedMessageCheckpoint = useOrchestrationCommand(threadEnvironment.revertCheckpoint, {
    reportFailure: false,
  });
  useRubatoMessageEditHost(routeThreadKey, async (edit: RubatoMessageEdit) => {
    if (!activeThread) throw new Error("This thread is not loaded.");
    const original = timelineMessages.find((message) => message.id === edit.messageId);
    if (!original || original.role !== "user")
      throw new Error("This message is no longer in the thread.");
    if (!supportsConversationRollback)
      throw new Error("This provider cannot rewind its conversation.");
    if (activeEnvironmentUnavailable) throw new Error("Reconnect before editing a message.");
    if (
      phase === "running" ||
      isSendBusy ||
      phase === "connecting" ||
      isRevertingCheckpoint ||
      sendInFlightRef.current
    )
      throw new Error("Stop the current turn before editing a message.");
    const sendContext = composerRef.current?.getSendContext();
    if (!sendContext?.providerAvailable) throw new Error("The provider is not available.");
    const connection = readPreparedConnection(environmentId);
    if (!connection) throw new Error("The environment is not connected.");
    const threadId = activeThread.id;
    // A companion room holds no checkpoints: its message names where the rewind lands
    // (RubatoCompanionRewind.ts, companion-edits.mjs). Every other thread goes back to the
    // checkpoint the server picks.
    const companion = isCompanionThread(threadId);
    const target = companion ? null : await messageRewindTarget(environmentId, threadId, edit.messageId);
    const files = await prepareRevertedMessageAttachments({
      message: { ...original, attachments: edit.attachments, streaming: false },
      environmentId,
      httpBaseUrl: connection.httpBaseUrl,
      createAssetUrl: createAttachmentAssetUrl,
    });
    const { uploaded, release } = await uploadAgain(environmentId, edit.attachments, files);
    const records = withUploadedAttachments(
      edit.records,
      new Map(edit.attachments.map((attachment, index) => [attachment.id, uploaded[index]!.id])),
    );
    useComposerDraftStore.setState((store) => ({
      rewindingThreadKeys: new Set(store.rewindingThreadKeys).add(routeThreadKey),
    }));
    const doneRewinding = () =>
      useComposerDraftStore.setState((store) => {
        const remaining = new Set(store.rewindingThreadKeys);
        remaining.delete(routeThreadKey);
        return { rewindingThreadKeys: remaining };
      });
    const rewind = async () => {
      if (target === null) {
        await rewindCompanionMessage(environmentId, threadId, edit.messageId);
        return;
      }
      const commandId = CommandId.make(randomUUID());
      await waitForRevertedMessage(routeThreadRef, target.turnCount, commandId, async () => {
        const result = await revertEditedMessageCheckpoint({
          environmentId,
          input: {
            commandId,
            threadId,
            checkpointId: target.checkpointId,
            scopeId: target.scopeId,
            turnCount: target.turnCount,
            restoreFiles: false,
          },
        });
        if (result._tag === "Failure") throw squashAtomCommandFailure(result);
      });
    };
    await rewind().catch((error: unknown) => {
      doneRewinding();
      release();
      throw error;
    });
    doneRewinding();
    const messageId = newMessageId();
    const createdAt = new Date().toISOString();
    sendInFlightRef.current = true;
    beginLocalDispatch();
    setThreadError(threadId, null);
    setOptimisticUserMessages((messages) => [
      ...messages,
      {
        id: messageId,
        role: "user",
        text: edit.text,
        attachments: [...uploaded],
        runId: null,
        createdAt,
        updatedAt: createdAt,
        streaming: false,
      },
    ]);
    scrollToEnd();
    const doneSending = () => {
      sendInFlightRef.current = false;
      release();
    };
    const send = async () => {
      const settingsResult = await persistThreadSettingsForNextTurn({
        threadId,
        createdAt,
        ...(localCheckoutBranchMismatch
          ? { branch: localCheckoutBranchMismatch.currentBranch }
          : {}),
        runtimeMode,
        interactionMode: DEFAULT_INTERACTION_MODE,
      });
      return (
        settingsResult._tag === "Failure"
          ? settingsResult
          : await startThreadTurn({
              environmentId,
              input: {
                threadId,
                message: {
                  messageId,
                  role: "user",
                  text: edit.text,
                  attachments: [...uploaded],
                  ...(records.length > 0 ? { context: { version: 1 as const, records } } : {}),
                },
                modelSelection: sendContext.selectedModelSelection,
                runtimeMode,
                interactionMode: DEFAULT_INTERACTION_MODE,
                dispatchMode: "start",
                createdAt,
              },
            })
      );
    };
    try {
      const result = await send();
      if (result._tag === "Failure") throw squashAtomCommandFailure(result);
      clearUsageLimitsFor(routeThreadKey);
    } catch (error) {
      // The checkpoint is already gone. Recover the draft on a rejected request
      // as well as an explicit command failure, and undo the optimistic bubble.
      setOptimisticUserMessages((messages) => messages.filter((message) => message.id !== messageId));
      resetLocalDispatch();
      useComposerDraftStore.getState().setPrompt(composerDraftTarget, plainTextOf(edit.text));
      throw new Error(
        `${error instanceof Error ? error.message : "The edit was not sent."} The conversation already rewound; the edited text is in the composer.`,
      );
    } finally {
      doneSending();
    }
  });
}
