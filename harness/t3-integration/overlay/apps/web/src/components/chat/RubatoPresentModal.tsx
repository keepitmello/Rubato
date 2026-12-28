import { Dialog } from "@base-ui/react/dialog";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  presentationDocument, presentationUrl,
  type Presentation, type PresentationAction, type PresentationCard, type RoomReadState,
} from "@t3tools/shared/rubatoRoomDelivery";
import { startRoomPoll } from "@t3tools/shared/rubatoRoomPoll";
import { ArrowUpRightIcon, CheckIcon, ChevronRightIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";

import { getDocumentActivity, subscribeDocumentActivity } from "../../lib/documentActivity";
import { readLocalApi } from "../../localApi";
import { uiText } from "../../rubatoI18n";
import { rubatoCompanion } from "../../state/rubatoCompanion";
import { Button } from "../ui/button";
import type { SegnoChatItem } from "./rubatoSegnoRoom";

export function useRoomDelivery(environmentId: EnvironmentId | undefined, companionId: string | undefined, hidden: boolean) {
  const { visible, focused } = useSyncExternalStore(subscribeDocumentActivity, getDocumentActivity, getDocumentActivity);
  const [cards, setCards] = useState<readonly PresentationCard[]>([]);
  const reading = useRef<{ snapshot?: RoomReadState; check?: (() => void) | undefined }>({});
  const [opening, setOpening] = useState<RoomReadState | null>(null);
  const [key, setKey] = useState<string | null>(null);
  const [revision, refresh] = useState(0);
  const active = !hidden && visible && focused;
  useEffect(() => {
    if (!environmentId || !companionId || hidden || !visible) return;
    let first = true;
    return startRoomPoll(3_000, async (signal) => {
      const read = await rubatoCompanion.presentations(environmentId, companionId, signal);
      const { presentations } = read;
      if (signal.aborted) return false;
      setCards((current) => {
        const unchanged = presentations.length === current.length && presentations.every((card, index) => {
          const prior = current[index];
          return prior?.key === card.key && prior.updatedAt === card.updatedAt && prior.resolved?.at === card.resolved?.at;
        });
        return unchanged ? current : presentations;
      });
      if (active && first) setOpening(read.unreadCount ? read : null);
      if (active) {
        reading.current.snapshot = read;
        reading.current.check?.();
      }
      first = false;
    });
  }, [environmentId, companionId, hidden, visible, active, revision]);
  const card = cards.find((item) => item.key === key);
  const modal = card && environmentId && companionId && !hidden ? (
    <RubatoPresentModal key={`${card.key}:${card.updatedAt}:${card.resolved?.at ?? ""}`} card={card}
      environmentId={environmentId} companionId={companionId} onClose={() => setKey(null)}
      onResolved={(updated) => {
        // Abort a stale in-flight list request before it can put an answered choice back.
        refresh((value) => value + 1);
        setCards((current) => current.map((item) => item.key === updated.key && item.updatedAt === updated.updatedAt ? updated : item));
        setKey((open) => open === updated.key ? null : open);
      }} />
  ) : null;
  return { cards, opening, modal, open: setKey, reading: active && !modal ? reading : null };
}

/** Keep the arrival boundary for this visit, even after the server acknowledges it. */
export function firstUnread(items: readonly SegnoChatItem[], opening: RoomReadState | null): string | undefined {
  if (!opening?.unreadCount) return undefined;
  const since = Math.max(opening.lastReadAt, opening.lastUserMessageAt);
  const arrived = items.flatMap((item) => {
    const at = item.kind === "presentation" ? item.card.updatedAt :
      item.kind === "bubble" && item.side === "segno" ? item.at : 0;
    return at > since && at <= opening.asOf ? [{ id: item.id, at }] : [];
  });
  return arrived.sort((a, b) => a.at - b.at).slice(-opening.unreadCount)[0]?.id;
}

export function useReadAtBottom(
  scroller: RefObject<HTMLDivElement | null>,
  environmentId: EnvironmentId | undefined,
  companionId: string | undefined,
  source: RefObject<{ snapshot?: RoomReadState; check?: (() => void) | undefined }> | null,
  items: readonly SegnoChatItem[],
) {
  const acknowledged = useRef(0);
  const pending = useRef(false);
  useEffect(() => {
    const element = scroller.current;
    if (!source) acknowledged.current = 0;
    if (!element || !environmentId || !companionId || !source) return;
    const check = () => {
      const reading = source.current.snapshot;
      if (!reading || (acknowledged.current && !reading.unreadCount)) return;
      if (pending.current || acknowledged.current >= reading.asOf || !element.clientHeight ||
          element.scrollHeight - element.scrollTop - element.clientHeight > 2 ||
          !getDocumentActivity().focused || !getDocumentActivity().visible ||
          document.querySelector("[data-rubato-progress-list]")) return;
      if (reading.unreadCount && !firstUnread(items, reading)) return;
      pending.current = true;
      void rubatoCompanion.markRead(environmentId, companionId, reading.asOf)
        .then(() => { acknowledged.current = reading.asOf; })
        .catch(() => { /* A later visible snapshot retries. */ })
        .finally(() => { pending.current = false; });
    };
    let frame: number | undefined;
    const schedule = () => { frame ??= requestAnimationFrame(() => { frame = undefined; check(); }); };
    source.current.check = schedule;
    schedule();
    element.addEventListener("scroll", check);
    return () => {
      source.current.check = undefined;
      if (frame !== undefined) cancelAnimationFrame(frame);
      element.removeEventListener("scroll", check);
    };
  }, [environmentId, companionId, source, scroller, items]);
}

export function RubatoPresentCard({ card, onOpen }: { card: PresentationCard; onOpen: () => void }) {
  return (
    <button type="button" data-rubato-present-card="" onClick={onOpen}>
      <span className="flex items-center gap-3">
        <strong className="flex-1 truncate font-semibold" translate="no">{card.title}</strong>
        {card.resolved ? (
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            <CheckIcon aria-hidden size={13} />{uiText("Answered")}
          </span>
        ) : null}
        <span className="flex items-center text-xs font-medium text-primary">{uiText("Open")}<ChevronRightIcon aria-hidden size={14} /></span>
      </span>
      <span className="mt-1 block truncate text-muted-foreground" translate="no">{card.takeaway}</span>
    </button>
  );
}

function canvasDocument(html: string) {
  const root = document.documentElement;
  const styles = getComputedStyle(root);
  const role = (name: string) => styles.getPropertyValue(`--${name}`).trim();
  return presentationDocument(html, {
    dark: root.classList.contains("dark"),
    background: role("background"), foreground: role("foreground"), card: role("card"),
    muted: role("muted-foreground"), line: role("border"), raised: role("muted"),
    accent: role("primary"), onAccent: role("primary-foreground"),
  });
}

function Canvas({ presentation }: { presentation: Presentation }) {
  const [html, setHtml] = useState(() => canvasDocument(presentation.html));
  useEffect(() => {
    const sync = () => setHtml(canvasDocument(presentation.html));
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme-id", "class", "style"] });
    sync();
    return () => observer.disconnect();
  }, [presentation.html]);
  // An opaque origin; no forms, opener, top navigation, message listener or host capabilities.
  return <iframe sandbox="allow-scripts" referrerPolicy="no-referrer" title={presentation.title} srcDoc={html}
    className="min-h-0 w-full flex-1 border-0 bg-background" />;
}

function Actions({ presentation, environmentId, companionId, onResolved }: {
  presentation: Presentation;
  environmentId: EnvironmentId;
  companionId: string;
  onResolved: (card: PresentationCard) => void;
}) {
  const [confirm, setConfirm] = useState<PresentationAction | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const choose = async () => {
    if (!confirm || sending || presentation.resolved) return;
    setSending(true);
    setError(null);
    try {
      const result = await rubatoCompanion.choose(environmentId, companionId, presentation, confirm.id);
      onResolved(result.presentation);
    } catch {
      setError("Could not send your choice. Reopen the card and try again.");
      setSending(false);
    }
  };
  const open = async (url: string) => {
    setError(null);
    const api = readLocalApi();
    if (api) await api.shell.openExternal(url).catch(() => setError("Could not open this link."));
    else window.open(url, "_blank", "noopener,noreferrer");
  };
  const actions = presentation.actions.filter((action) => action.kind === "open" ? presentationUrl(action.target) : !presentation.resolved);
  if (!actions.length && !presentation.resolved) return null;
  return (
    <footer data-rubato-present-actions="">
      {error ? <p role="alert" className="w-full text-destructive">{uiText(error)}</p> : null}
      {presentation.resolved ? (
        <p className="mr-auto flex items-center gap-2" translate="no"><CheckIcon aria-hidden size={14} />{presentation.resolved.replyText}</p>
      ) : null}
      {confirm && !presentation.resolved ? (
        <>
          <p className="mr-auto min-w-0" translate="no">{confirm.replyText ?? confirm.label}</p>
          <Button size="sm" variant="ghost" disabled={sending} onClick={() => { setConfirm(null); setError(null); }}>{uiText("Cancel")}</Button>
          <Button size="sm" disabled={sending} onClick={() => void choose()}>{uiText("Send choice")}</Button>
        </>
      ) : actions.map((action) => (
        <Button key={action.id} size="sm" variant={action.primary ? "default" : "secondary"} onClick={() => {
          if (action.kind === "choose") setConfirm(action);
          else {
            const url = presentationUrl(action.target);
            if (url) void open(url);
          }
        }}>
          <span translate="no">{action.label}</span>
          {action.kind === "open" ? <ArrowUpRightIcon aria-hidden /> : null}
        </Button>
      ))}
    </footer>
  );
}

export function RubatoPresentModal({ card, environmentId, companionId, onClose, onResolved }: {
  card: PresentationCard;
  environmentId: EnvironmentId;
  companionId: string;
  onClose: () => void;
  onResolved: (card: PresentationCard) => void;
}) {
  const [presentation, setPresentation] = useState<Presentation | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void rubatoCompanion.presentation(environmentId, companionId, card.key, controller.signal)
      .then(({ presentation }) => { if (!controller.signal.aborted) setPresentation(presentation); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [environmentId, companionId, card.key, attempt]);
  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Backdrop data-rubato-present-backdrop="" />
        <Dialog.Popup data-rubato-present-modal="">
          <header>
            <Dialog.Title className="truncate text-[15px] font-semibold" translate="no">{presentation?.title ?? card.title}</Dialog.Title>
            <Dialog.Close aria-label={uiText("Close")} render={<Button size="icon-sm" variant="ghost" />}><XIcon /></Dialog.Close>
          </header>
          {presentation ? (
            <>
              <Canvas presentation={presentation} />
              <Actions presentation={presentation} environmentId={environmentId} companionId={companionId} onResolved={onResolved} />
            </>
          ) : (
            <div role="status" className="m-auto flex flex-col items-center gap-2 text-sm text-muted-foreground">
              {failed ? <>
                {uiText("Could not load this card.")}
                <Button size="sm" onClick={() => { setFailed(false); setAttempt((n) => n + 1); }}>{uiText("Try again")}</Button>
              </> : uiText("Loading…")}
            </div>
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
