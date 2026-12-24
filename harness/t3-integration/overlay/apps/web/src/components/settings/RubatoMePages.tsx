import { ChevronRightIcon } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { rubatoMemory, type MeCompanion, type MePage, type UserMemoryItem } from "../../state/rubatoMemory";
import { uiText } from "../../rubatoI18n";
import { Spinner } from "../ui/spinner";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
import { ListRow, MemoryList, MemorySection, Muted, Quiet } from "./RubatoMemoryParts";

type Props = {
  environmentId: Parameters<typeof rubatoMemory.mePages>[0];
  shared: readonly UserMemoryItem[];
  refresh: () => Promise<void>;
};

type PagesProps = Props & {
  companionId?: string;
  version?: number;
  lines?: { id: string; title: string; content: ReactNode } | undefined;
};

export function MePages(props: PagesProps) {
  if (props.environmentId === null) return <Quiet>Reading private memories…</Quiet>;
  return <ConnectedPages key={props.environmentId} {...props} />;
}

function ConnectedPages({ environmentId, shared, refresh, version, lines, companionId }: PagesProps) {
  const [companions, setCompanions] = useState<MeCompanion[] | null>(null);
  const [error, setError] = useState(false);
  const request = useRef(0);
  const load = useCallback(async () => {
    const current = ++request.current;
    try {
      const result = await rubatoMemory.mePages(environmentId);
      if (current !== request.current) return;
      setCompanions(result.companions);
      setError(false);
    } catch {
      if (current === request.current) setError(true);
    }
  }, [environmentId]);
  useEffect(() => { void load(); }, [load, version]);
  if (!companions && !error) return <Quiet>Reading private memories…</Quiet>;
  const groups = (companions ?? []).filter((entry) => !companionId || entry.id === companionId);
  const missing = lines && !groups.some((group) => group.id === lines.id);
  if (!groups.length && !missing && !error) return null;
  const reload = async () => { await Promise.all([load(), refresh()]); };
  return (
    <MemorySection title={companionId ? "Private memories about me" : "Private companion notes"} footer="These memories stay with that companion unless you share them with other agents.">
      {error ? (
        <Quiet error>
          <span>Could not load private memories</span>
          <Button variant="outline" size="xs" onClick={() => void load()}>Try again</Button>
        </Quiet>
      ) : null}
      <MemoryList>
        {groups.map((group) => (
          <PrivateGroup key={group.id} {...group} environmentId={environmentId} shared={shared} refresh={reload}>
            {lines?.id === group.id ? lines.content : null}
          </PrivateGroup>
        ))}
        {missing && lines ? (
          <PrivateGroup id={lines.id} title={lines.title} pages={[]} environmentId={environmentId} shared={shared} refresh={reload}>
            {lines.content}
          </PrivateGroup>
        ) : null}
      </MemoryList>
    </MemorySection>
  );
}

function PrivateGroup({ title, id, pages, children, ...props }: MeCompanion & Props & { children: ReactNode }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <ListRow>
      <button type="button" data-me-companion={id} className="flex min-h-6 w-full items-center gap-2 rounded-[var(--rb-radius-control)] text-left hover:bg-accent" aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}>
        <span className="min-w-0 flex-1 truncate font-medium" translate="no">{id === "segno" && title === "Segno" ? uiText(title) : title}</span>
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          <span>Notes</span> · {pages.length}
        </span>
        <ChevronRightIcon aria-hidden className={`size-3.5 shrink-0 text-muted-foreground ${expanded ? "rotate-90" : ""}`} />
      </button>
      <div hidden={!expanded} className="pt-1">
        {!pages.length && !children ? <Muted>No private memories yet</Muted> : null}
        <MemoryList>
          {pages.map((page) => (
            <PrivatePage key={`${page.path}:${page.revision}`} page={page} companionId={id} {...props} />
          ))}
        </MemoryList>
        {children}
      </div>
    </ListRow>
  );
}

function PrivatePage({ page, companionId, environmentId, shared, refresh }: Props & { page: MePage; companionId: string }) {
  const [mode, setMode] = useState<"closed" | "read" | "edit" | "share" | "forget">("closed");
  const [draft, setDraft] = useState(page.text);
  const [selection, setSelection] = useState("");
  const [sharedPath, setSharedPath] = useState("");
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const headingRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const title = page.title || page.description || uiText("Untitled memory");
  useEffect(() => {
    if (mode === "edit") fieldRef.current?.focus();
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
      setMode("closed");
      setSelection("");
      await refresh();
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };
  const target = shared.find((item) => item.path === sharedPath);
  const ambiguous = selection.trim() && page.text.indexOf(selection) !== page.text.lastIndexOf(selection);
  return (
    <div role="listitem" className="min-w-0 space-y-2 py-2 ps-4">
      <button type="button" ref={headingRef} data-me-page={page.path} className="flex w-full items-center gap-2 rounded-[var(--rb-radius-control)] text-left hover:bg-accent" disabled={saving} aria-expanded={mode !== "closed"}
        onClick={() => { setSelection(""); setFailed(false); setMode(mode === "closed" ? "read" : "closed"); }}>
        <span className="min-w-0 flex-1">
          <span className="block truncate" translate={page.description || /^# /m.test(page.text) ? "no" : undefined}>{title}</span>
          {page.description && page.description !== title ? (
            <span translate="no" className="line-clamp-2 text-xs wrap-anywhere text-muted-foreground">{page.description}</span>
          ) : null}
        </span>
        <ChevronRightIcon aria-hidden className={`size-3.5 shrink-0 text-muted-foreground ${mode === "closed" ? "" : "rotate-90"}`} />
      </button>
      {mode !== "closed" ? (
        <>
          {mode === "read" || mode === "edit" ? (
            <Textarea ref={fieldRef} translate="no" aria-label={title} rows={8} className="max-h-80 select-text text-[13px]"
              readOnly={mode === "read"} disabled={saving} value={mode === "edit" ? draft : page.text}
              onChange={(event) => setDraft(event.currentTarget.value)}
              onSelect={({ currentTarget: field }) => {
                // Textareas expose LF indices even for a Windows document. Send the original bytes.
                if (mode !== "read") return;
                const offset = (index: number) => {
                  if (!page.text.includes("\r")) return index;
                  let raw = 0;
                  for (let i = 0; i < index; i++) raw += page.text.startsWith("\r\n", raw) ? 2 : 1;
                  return raw;
                };
                setSelection(page.text.slice(offset(field.selectionStart), offset(field.selectionEnd)));
              }} />
          ) : null}
          {mode === "read" ? <Muted>{ambiguous ? "These words appear more than once. Select more context." :
            selection.length > 16000 ? "Select up to 16,000 characters." : "Select the exact words you want to share."}</Muted> : null}
          {mode === "share" ? (
            <>
              <blockquote translate="no" className="max-h-40 overflow-auto text-[13px] whitespace-pre-wrap wrap-anywhere">{selection}</blockquote>
              <Select disabled={saving} value={sharedPath} onValueChange={(value) => setSharedPath(value ?? "")}>
                <SelectTrigger size="sm" aria-label="Shared memory destination" className="w-full min-w-0">
                  <SelectValue>{target ? <span translate="no" className="truncate">{target.text}</span> : "New shared memory"}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="start" alignItemWithTrigger={false}>
                  <SelectItem value="">New shared memory</SelectItem>
                  {shared.map((item) => (
                    <SelectItem key={item.path} value={item.path}><span translate="no" className="max-w-[60vw] truncate">{item.text}</span></SelectItem>
                  ))}
                </SelectPopup>
              </Select>
              <Muted>{target
                ? "Replace these words with a link to the existing memory. Nothing will be added to it."
                : "All agents will see these words. A link will replace them on this private page."}</Muted>
            </>
          ) : null}
          {mode === "forget" ? <p className="text-[13px]">Delete this private note? Shared memories will stay.</p> : null}
          <div className="flex flex-wrap gap-1.5">
            {mode === "read" ? (
              <>
                <Button size="xs" variant="outline" data-me-action="edit" onClick={() => { setSelection(""); setMode("edit"); }}>Edit</Button>
                <Button size="xs" variant="outline" data-me-action="share" disabled={!selection.trim() || !!ambiguous || selection.length > 16000}
                  onClick={() => { setSharedPath(""); setMode("share"); }}>Share selection</Button>
                <Button size="xs" variant="ghost" data-me-action="forget" onClick={() => { setSelection(""); setMode("forget"); }}>Forget</Button>
              </>
            ) : (
              <>
                <Button size="xs" variant={mode === "forget" ? "destructive" : "default"} data-me-action="confirm" disabled={saving || (mode === "edit" && (!draft.trim() || draft === page.text)) || (!!sharedPath && mode === "share" && !target)}
                  onClick={() => void save()}>
                  {saving ? <Spinner className="size-3" /> : null}
                  {mode === "forget" ? "Delete note" : mode === "share" ? target ? "Link to shared note" : "Share with all agents" : "Save"}
                </Button>
                <Button ref={confirmRef} size="xs" variant="ghost" data-me-action="cancel" disabled={saving} onClick={() => {
                  setDraft(page.text); setSelection(""); setMode("read"); setFailed(false); headingRef.current?.focus();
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
        </>
      ) : null}
    </div>
  );
}
