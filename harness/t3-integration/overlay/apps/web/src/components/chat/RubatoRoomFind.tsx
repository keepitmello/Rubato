import { retainEqual } from "../../state/rubatoRoomCache";
import { useRubatoRoomVisible } from "../../hooks/useRubatoRoomVisible";
import type { EnvironmentId } from "@t3tools/contracts";
import type { CompanionTimeline, CompanionTimelineMatch } from "@t3tools/shared/rubatoCompanionTimeline";
import { startRoomPoll } from "@t3tools/shared/rubatoRoomPoll";
import { SearchIcon } from "lucide-react";
import { createContext, useContext, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useStore } from "zustand";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { findStepFromShortcut } from "../../keybindings";
import { subscribeUiLanguage, uiLanguage } from "../../rubatoI18n";
import { postRubato } from "../../state/rubatoHttp";
import { Button } from "../ui/button";
import { ThreadFindBar } from "./ThreadFindBar";
import { stepThreadFindIndex } from "./threadFind";
import { CLOSED_THREAD_FIND, closeThreadFindIn, setThreadFindQuery, threadFindStoreOf } from "./threadFindStore";

/**
 * When mounted inside RubatoSegnoSpace, ChatHeader's search trigger registers itself here
 * so Search lives inside the room's calm `···` overflow menu instead of crowding the header.
 */
export const CompanionHeaderSearchContext = createContext<((handler: (() => void) | null) => void) | null>(null);

export function RubatoRoomSearchButton({ onClick }: { onClick: () => void }) {
  const register = useContext(CompanionHeaderSearchContext);
  const onClickRef = useRef(onClick);
  onClickRef.current = onClick;
  useEffect(() => {
    if (!register) return;
    const invoke = () => onClickRef.current();
    register(invoke);
    return () => register(null);
  }, [register]);
  const language = useSyncExternalStore(subscribeUiLanguage, uiLanguage, uiLanguage);
  if (register) return null;
  const label = language === "ko" ? "대화 검색" : "Search conversation";
  return (
    <Button type="button" variant="ghost" size="icon" className="[-webkit-app-region:no-drag]"
      aria-label={label} title={label} onClick={onClick}>
      <SearchIcon className="size-[18px]" />
    </Button>
  );
}

interface Page {
  readonly data: CompanionTimeline;
  readonly query: string;
}

/** A single request supplies the counts, hit order, and one day's lightweight marks. In
 * particular, a room never counts a match from T3's work log that it can't show in a bubble. */
export function useRoomFind(input: {
  threadKey?: string | undefined;
  threadId?: string | undefined;
  environmentId?: EnvironmentId | undefined;
  revision: string;
  hidden: boolean;
}) {
  const { threadKey, threadId, environmentId, revision, hidden } = input;
  const ownerWindow = useOwnerWindow();
  const find = useStore(threadFindStoreOf(ownerWindow), (state) =>
    state.threadKey === threadKey ? state : CLOSED_THREAD_FIND,
  );
  const visible = useRubatoRoomVisible(!hidden);
  const open = find !== CLOSED_THREAD_FIND && visible;
  const raw = open ? find.query.trim() : "";
  const [settled, setSettled] = useState("");
  useEffect(() => {
    if (!raw) { setSettled(""); return; }
    const timer = window.setTimeout(() => setSettled(raw), 120);
    return () => window.clearTimeout(timer);
  }, [raw]);
  const query = raw ? settled : "";
  const [selection, setSelection] = useState({ request: -1, id: "", navigation: 0 });
  const [dayKey, setDayKey] = useState<string | null>(null);
  const [page, setPage] = useState<Page | null>(null);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const stepRef = useRef<(delta: 1 | -1) => void>(() => {});
  const data = page?.data;
  const ready = page?.query === raw;
  const matches = ready ? page.data.matches : [];
  const selected = selection.request === find.navigationId ? selection.id : find.start?.entryId;
  const index = matches.findIndex((hit) => hit.entryId === selected);
  const activeIndex = Math.max(0, index);
  const active = matches[activeIndex] ?? null;
  const navigation = find.navigationId + selection.navigation;
  const choose = (hit: CompanionTimelineMatch) => {
    setSelection((old) => ({ request: find.navigationId, id: hit.entryId, navigation: old.navigation + 1 }));
  };
  const step = (delta: -1 | 1) => {
    // The field also sends Enter while results are pending or empty.
    const hit = matches[stepThreadFindIndex(activeIndex, matches.length, delta)];
    if (hit) choose(hit);
  };

  // Companion rooms disable ThreadFind, so useChatShortcuts' window listener calls preventDefault()
  // on Cmd/Ctrl+G with a null findStepRef before this sibling listener runs. Listen on ownerWindow
  // (stopPropagation does not block same-target listeners) and step the room's own find bar.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      const delta = findStepFromShortcut(event);
      if (delta === null) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target && !target.closest("[data-thread-find-bar]") && target.closest('[role="search"], [role="searchbox"], input[type="search"]')) {
        return;
      }
      if (ownerWindow.document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) {
        return;
      }
      stepRef.current(delta);
      event.preventDefault();
      event.stopPropagation();
    };
    ownerWindow.addEventListener("keydown", onKeyDown, true);
    return () => ownerWindow.removeEventListener("keydown", onKeyDown, true);
  }, [open, ownerWindow]);

  // Cancel superseded days, edits and searches. Refresh sparse classifications after the
  // background worker catches up, even if there has been no new message in the meantime.
  useEffect(() => {
    if (!visible || !threadId || !environmentId || raw !== query) return;
    return startRoomPoll(30_000, async (signal) => {
      try {
        const result = await postRubato<CompanionTimeline>(environmentId, "/rubato/companion", "timeline", {
          threadId, ...(dayKey ? { dayKey } : {}), ...(query ? { query } : {}),
        }, "companion messages", signal);
        if (signal.aborted) return;
        setError(false);
        setPage((previous) => retainEqual(previous, { data: result, query }));
        if (dayKey && !result.days.some((day) => day.dayKey === dayKey)) setDayKey(null);
      } catch {
        if (!signal.aborted) setError(true);
      }
    });
  }, [environmentId, threadId, dayKey, query, raw, visible, revision, retry]);

  return {
    data, matches, active, choose, dayKey, setDayKey, error, retry: () => setRetry((n) => n + 1),
    timeline: {
      findOpen: open, findExpanded: !!query, findQuery: query,
      activeFindMatch: active ? { entryId: active.entryId, occurrence: 0, runId: null } : null,
      findNavigationId: navigation,
    },
    bar: open && threadKey ? (
      <div data-rubato-room-find="">
        <ThreadFindBar open query={find.query} matchCount={matches.length} activeIndex={activeIndex}
          status={error ? "error" : raw && !ready ? "loading" : null}
          onRetry={() => { setError(false); setRetry((n) => n + 1); }}
          navigationId={navigation} settled={ready || error} focusRequestId={find.focusRequestId}
          onQueryChange={(value) => setThreadFindQuery(threadKey, value)}
          stepRef={stepRef}
          onStep={(delta) => step(delta)}
          onClose={() => closeThreadFindIn(threadKey)} />
      </div>
    ) : null,
  };
}
