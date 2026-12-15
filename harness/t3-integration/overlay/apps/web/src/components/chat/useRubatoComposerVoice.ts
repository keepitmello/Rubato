import type { RefObject } from "react";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { dictationContext } from "@t3tools/shared/rubatoLiveDictation";
import { collapseExpandedComposerCursor } from "../../composer-logic";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentThreadDetails } from "../../state/threads";
import type { ComposerPromptEditorHandle } from "../ComposerPromptEditorTiptap";
import { useRubatoVoiceInput } from "./useRubatoVoiceInput";

type Input = Omit<Parameters<typeof useRubatoVoiceInput>[0], "readDraft" | "commitDraft" | "readContext"> & {
  projectName: string | undefined;
  threadRef: ScopedThreadRef | null;
  composerEditorRef: RefObject<ComposerPromptEditorHandle | null>;
  hiddenThreadRef: RefObject<boolean>;
  readComposerSnapshot: () => { value: string; expandedCursor: number };
  promptRef: RefObject<string>;
  setPrompt: (text: string) => void;
  setComposerCursor: (cursor: number) => void;
  setComposerTrigger: (trigger: null) => void;
  isLiteralPendingAnswer: boolean;
};

export function useRubatoComposerVoice(input: Input) {
  const { composerEditorRef, hiddenThreadRef } = input;
  return useRubatoVoiceInput({
    ownerKey: input.ownerKey,
    environmentId: input.environmentId,
    draftText: input.draftText,
    readContext: () => {
      const ref = input.threadRef;
      if (hiddenThreadRef.current || (ref && ref.environmentId !== input.environmentId)) return "";
      const rows = ref ? appAtomRegistry.get(environmentThreadDetails.threadAtom(ref))?.projection.visibleTurnItems : undefined;
      return dictationContext(input.projectName, ref?.threadId, rows);
    },
    readDraft: () => {
      const snapshot = input.readComposerSnapshot();
      const range = composerEditorRef.current?.readSelectionRange();
      return {
        text: snapshot.value,
        start: range?.start ?? snapshot.expandedCursor,
        end: range?.end ?? snapshot.expandedCursor,
      };
    },
    commitDraft: (text, cursor) => {
      const nextCursor = collapseExpandedComposerCursor(text, cursor, input.isLiteralPendingAnswer);
      input.promptRef.current = text;
      input.setPrompt(text);
      input.setComposerCursor(nextCursor);
      input.setComposerTrigger(null);
      // A background thread can finish transcribing after focus moved to a new editor.
      if (!hiddenThreadRef.current) {
        window.requestAnimationFrame(() => {
          if (!hiddenThreadRef.current) composerEditorRef.current?.focusAt(nextCursor);
        });
      }
    },
  });
}
