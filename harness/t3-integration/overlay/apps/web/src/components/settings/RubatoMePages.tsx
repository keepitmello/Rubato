import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { rubatoMemory, type MePage, type UserMemoryItem } from "../../state/rubatoMemory";
import { uiText } from "../../rubatoI18n";
import { Spinner } from "../ui/spinner";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { Muted } from "./RubatoMemoryParts";

type Props = {
  environmentId: Parameters<typeof rubatoMemory.mePages>[0];
  shared: readonly UserMemoryItem[];
  refresh: () => Promise<void>;
};

/** The list and detail use the same snapshot, including the revision needed for an edit. */
export function useCompanionNotes(environmentId: Props["environmentId"], companionId: string) {
  const [notes, setNotes] = useState<MePage[] | null>(null);
  const [failed, setFailed] = useState(false);
  const request = useRef(0);
  const reload = useCallback(async () => {
    if (environmentId === null) return;
    const current = ++request.current;
    setFailed(false);
    try {
      const { companions } = await rubatoMemory.mePages(environmentId);
      if (current === request.current) setNotes(companions.find((entry) => entry.id === companionId)?.pages ?? []);
    } catch {
      if (current === request.current) setFailed(true);
    }
  }, [environmentId, companionId]);
  useEffect(() => {
    setNotes(null);
    void reload();
    return () => { request.current++; };
  }, [reload]);
  return { notes, failed, reload };
}

export function CompanionNote({ page, companionId, environmentId, shared, refresh, onDeleted, children }: Props & {
  page: MePage; companionId: string; onDeleted: () => void; children: ReactNode;
}) {
  const [mode, setMode] = useState<"read" | "edit" | "select" | "share" | "forget">("read");
  const [draft, setDraft] = useState(page.text);
  const [selection, setSelection] = useState("");
  const [sharedPath, setSharedPath] = useState("");
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const editRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const title = page.title || page.description || uiText("Untitled memory");
  useEffect(() => {
    if (mode === "edit" || mode === "select") fieldRef.current?.focus();
    if (mode === "share" || mode === "forget") confirmRef.current?.focus();
  }, [mode]);
  const save = async () => {
    if (saving) return;
    const address = { companionId, path: page.path, revision: page.revision };
    setSaving(true);
    setFailed(false);
    try {
      if (mode === "share") {
        await rubatoMemory.meShare(environmentId, { ...address, selection, confirmed: true, ...(sharedPath ? { sharedPath } : {}) });
      } else {
        await rubatoMemory.meEdit(environmentId, { ...address, text: mode === "forget" ? null : draft });
      }
      setMode("read");
      setSelection("");
      if (mode === "forget") onDeleted();
      await refresh();
    } catch {
      setFailed(true);
    }
    setSaving(false);
  };
  const target = shared.find((item) => item.path === sharedPath);
  const ambiguous = selection.trim() && page.text.indexOf(selection) !== page.text.lastIndexOf(selection);
  return (
    <div className="min-w-0 space-y-3" data-note-detail="">
      {mode === "read" ? children : null}
      {mode === "select" || mode === "edit" ? (
        <Textarea ref={fieldRef} translate="no" aria-label={title} rows={8} className="max-h-80 select-text text-[13px]"
          readOnly={mode === "select"} disabled={saving} value={mode === "edit" ? draft : page.text}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onSelect={({ currentTarget: field }) => {
            // Textareas expose LF indices even for a Windows document. Send the original bytes.
            if (mode !== "select") return;
            const offset = (index: number) => {
              if (!page.text.includes("\r")) return index;
              let raw = 0;
              for (let i = 0; i < index; i++) raw += page.text.startsWith("\r\n", raw) ? 2 : 1;
              return raw;
            };
            setSelection(page.text.slice(offset(field.selectionStart), offset(field.selectionEnd)));
          }} />
      ) : null}
      {mode === "select" ? <Muted>{ambiguous ? "These words appear more than once. Select more context." :
        selection.length > 16000 ? "Select up to 16,000 characters." : "Select the exact words you want to share."}</Muted> : null}
      {mode === "share" ? (
        <>
          <blockquote translate="no" className="max-h-40 overflow-auto text-[13px] whitespace-pre-wrap wrap-anywhere">{selection}</blockquote>
          <Select disabled={saving} value={sharedPath} onValueChange={(value) => setSharedPath(value ?? "")}>
            <SelectTrigger size="sm" aria-label="Choose a memory" className="w-full min-w-0">
              <SelectValue>{target ? <span translate="no" className="truncate">{target.text}</span> : "New memory"}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="start" alignItemWithTrigger={false}>
              <SelectItem value="">New memory</SelectItem>
              {shared.map((item) => (
                <SelectItem key={item.path} value={item.path}><span translate="no" className="max-w-[60vw] truncate">{item.text}</span></SelectItem>
              ))}
            </SelectPopup>
          </Select>
          <Muted>{target
            ? "The selected text will refer to the existing memory. Its contents will not change."
            : "All agents will be able to use the selected text. This note will refer to the new memory."}</Muted>
        </>
      ) : null}
      {mode === "forget" ? <p className="text-[13px]">Delete this note? Other memories will stay.</p> : null}
      <div className="flex flex-wrap gap-1.5">
        {mode === "read" ? (
          <>
            <Button size="xs" variant="outline" ref={editRef} data-me-action="edit" onClick={() => { setSelection(""); setMode("edit"); }}>Edit</Button>
            <Button size="xs" variant="ghost" data-me-action="select" onClick={() => { setSelection(""); setSharedPath(""); setMode("select"); }}>Share…</Button>
            <Button size="xs" variant="ghost" data-me-action="forget" onClick={() => { setSelection(""); setMode("forget"); }}>Forget</Button>
          </>
        ) : (
          <>
            {mode === "select" ? (
              <Button size="xs" variant="outline" data-me-action="share" disabled={!selection.trim() || !!ambiguous || selection.length > 16000}
                onClick={() => setMode("share")}>Share selection</Button>
            ) : <Button size="xs" variant={mode === "forget" ? "destructive" : "default"} data-me-action="confirm" disabled={saving || (mode === "edit" && (!draft.trim() || draft === page.text)) || (!!sharedPath && mode === "share" && !target)}
              onClick={() => void save()}>
              {saving ? <Spinner className="size-3" /> : null}
              {mode === "forget" ? "Delete note" : mode === "share" ? target ? "Use existing memory" : "Share with all agents" : "Save"}
            </Button>}
            <Button ref={confirmRef} size="xs" variant="ghost" data-me-action="cancel" disabled={saving} onClick={() => {
              setDraft(page.text); setSelection(""); setMode("read"); setFailed(false); editRef.current?.focus();
            }}>Cancel</Button>
          </>
        )}
      </div>
      {failed ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-destructive-foreground">
          <span>Could not save. Copy your changes before reloading.</span>
          <Button size="xs" variant="outline" onClick={() => void refresh()}>Reload</Button>
        </div>
      ) : null}
    </div>
  );
}
