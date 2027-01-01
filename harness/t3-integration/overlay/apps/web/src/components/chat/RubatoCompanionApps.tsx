import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts";
import {
  appGlyph,
  type CompanionApp,
  type CompanionAppOpenParams,
  type CompanionAppRequest,
  type CompanionAppResponse,
  type CompanionAppTheme,
  type CompanionAppsListResult,
  type CompanionTab,
  type CompanionTabsResult,
} from "@t3tools/shared/rubatoCompanionApps";
import { startRoomPoll } from "@t3tools/shared/rubatoRoomPoll";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  EllipsisIcon,
  HomeIcon,
  LayoutGridIcon,
  Loader2Icon,
  MaximizeIcon,
  MinimizeIcon,
  PanelTopIcon,
  PencilIcon,
  PinIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SquareIcon,
  SquarePenIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { createPortal } from "react-dom";

import { useComposerDraftStore } from "../../composerDraftStore";
import { useRubatoRoomVisible } from "../../hooks/useRubatoRoomVisible";
import { subscribeUiLanguage, uiLanguage } from "../../rubatoI18n";
import { retainEqual } from "../../state/rubatoRoomCache";
import { postRubato } from "../../state/rubatoHttp";
import { readPreparedConnection } from "../../state/session";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { focusRoomComposer } from "./RubatoCompanionFace";

interface Room { environmentId: EnvironmentId; companionId: string }
export type AppOpenMode = NonNullable<CompanionAppOpenParams["mode"]>;

export interface Tools {
  apps: CompanionApp[] | undefined;
  tabs?: CompanionTab[];
  defaultTab?: string;
  activeTabId?: string;
  failed?: boolean;
  refresh?: () => void;
  open: (app: CompanionApp, mode?: AppOpenMode) => void;
  openById?: (appId: string, mode?: AppOpenMode) => boolean;
  selectTab?: (tabId: string) => void;
  saveTabs?: (tabs: CompanionTab[], defaultTab?: string) => Promise<void>;
  active: boolean;
}
export const RoomApps = createContext<Tools | null>(null);

const KO = {
  title: "미니앱",
  tabChat: "대화",
  tabApps: "미니앱",
  tabsAria: "컴패니언 탭",
  customizeTabs: "탭 구성",
  currentTabs: "현재 탭",
  addTab: "탭에 추가",
  addToTopTabs: "상단 탭에 추가",
  removeFromTopTabs: "상단 탭에서 빼기",
  defaultTab: "시작 탭",
  setDefaultTab: "시작 탭으로 설정",
  renameTab: "이름 바꾸기",
  save: "저장",
  moveUp: "앞으로 이동",
  moveDown: "뒤로 이동",
  removeTab: "탭에서 빼기",
  tabUpdateFailed: "탭 구성을 저장할 수 없어요. 다시 시도해 보세요.",
  tabsHint: "컴패니언에게 탭 구성을 부탁할 수도 있어요.",
  newApps: "새 미니앱",
  pinned: "고정됨",
  empty: "필요한 기능을 컴패니언에게 이야기해 보세요. 함께 만든 미니앱이 여기에 표시돼요.",
  missing: "더 이상 사용할 수 없는 미니앱이에요.",
  offline: "미니앱 상태를 확인할 수 없어요.",
  loadFailed: "미니앱 목록을 불러올 수 없어요.",
  openFailed: "이 미니앱을 열 수 없어요.",
  updateFailed: "미니앱을 변경할 수 없어요. 다시 시도해 보세요.",
  loading: "불러오는 중…",
  startingApp: "미니앱을 시작하는 중…",
  open: "열기",
  close: "닫기",
  reload: "새로고침",
  tweak: "변경 요청하기",
  askToFix: "고쳐 달라고 하기",
  more: "더 보기",
  pin: "고정하기",
  unpin: "고정 해제",
  restart: "다시 시작",
  stop: "중지",
  remove: "제거하기",
  removeConfirm: "이 미니앱을 제거할까요?",
  cancel: "취소하기",
  retry: "다시 시도",
  expand: "전체 화면으로 보기",
  exitFull: "전체 화면 종료",
  ready: "준비됨",
  starting: "시작 중…",
  running: "실행 중",
  stopped: "대기 중",
  error: "확인 필요",
  tweakPrompt: "‘{name}’ 미니앱에서 바꾸고 싶은 게 있어요. ",
  tweakErrorPrompt: "‘{name}’ 미니앱에 문제가 있어요. 확인하고 고쳐 주세요.",
} as const;

const EN: Record<keyof typeof KO, string> = {
  title: "Mini apps",
  tabChat: "Chat",
  tabApps: "Mini apps",
  tabsAria: "Companion tabs",
  customizeTabs: "Customize tabs",
  currentTabs: "Current tabs",
  addTab: "Add tab",
  addToTopTabs: "Add to top tabs",
  removeFromTopTabs: "Remove from top tabs",
  defaultTab: "Default tab",
  setDefaultTab: "Set as default tab",
  renameTab: "Rename",
  save: "Save",
  moveUp: "Move earlier",
  moveDown: "Move later",
  removeTab: "Remove tab",
  tabUpdateFailed: "Could not save tab layout. Try again.",
  tabsHint: "You can also ask your companion to arrange tabs.",
  newApps: "New mini apps",
  pinned: "Pinned",
  empty: "Tell your companion what you need. Mini apps you make together will appear here.",
  missing: "This mini app is no longer available.",
  offline: "Could not check mini apps.",
  loadFailed: "Could not load mini apps.",
  openFailed: "Could not open this mini app.",
  updateFailed: "Could not update this mini app. Try again.",
  loading: "Loading…",
  startingApp: "Starting mini app…",
  open: "Open",
  close: "Close",
  reload: "Reload",
  tweak: "Ask for changes",
  askToFix: "Ask to fix",
  more: "More actions",
  pin: "Pin",
  unpin: "Unpin",
  restart: "Restart",
  stop: "Stop",
  remove: "Remove",
  removeConfirm: "Remove this mini app?",
  cancel: "Cancel",
  retry: "Try again",
  expand: "Expand to full screen",
  exitFull: "Exit full screen",
  ready: "Ready",
  starting: "Starting…",
  running: "Running",
  stopped: "Sleeping",
  error: "Needs attention",
  tweakPrompt: "I'd like to change something in ‘{name}’: ",
  tweakErrorPrompt: "‘{name}’ ran into a problem. Please check and fix it.",
};

type CopyKey = keyof typeof KO;
type Copy = (key: CopyKey) => string;

function useMiniAppsCopy(): Copy {
  const locale = useSyncExternalStore(subscribeUiLanguage, uiLanguage, uiLanguage);
  return useCallback((key: CopyKey) => (locale === "ko" ? KO[key] : EN[key]), [locale]);
}

const DEFAULT_CHAT_TAB: CompanionTab = { id: "chat", kind: "chat", label: "Chat" };
const DEFAULT_APPS_TAB: CompanionTab = { id: "apps", kind: "apps", label: "Mini apps" };

export function resolveCompanionTabs(
  rawTabs: readonly CompanionTab[] | undefined,
  apps: readonly CompanionApp[],
  rawDefaultTab?: string,
): { readonly tabs: CompanionTab[]; readonly defaultTab: string } {
  const seen = new Set<string>();
  const tabs: CompanionTab[] = [];
  if (Array.isArray(rawTabs) && rawTabs.length > 0) {
    for (const tab of rawTabs) {
      if (!tab || typeof tab.id !== "string" || !tab.id.trim() || seen.has(tab.id)) continue;
      if (tab.kind !== "chat" && tab.kind !== "apps" && tab.kind !== "app") continue;
      if (tab.kind === "app" && (typeof tab.appId !== "string" || !tab.appId.trim())) continue;
      seen.add(tab.id);
      tabs.push({
        id: tab.id,
        kind: tab.kind,
        label: typeof tab.label === "string" ? tab.label : "",
        ...(tab.appId ? { appId: tab.appId } : {}),
        ...(tab.icon ? { icon: tab.icon } : {}),
      });
    }
  } else {
    tabs.push(DEFAULT_CHAT_TAB);
    if (apps.length > 0) tabs.push(DEFAULT_APPS_TAB);
  }
  if (!tabs.some(tab => tab.kind === "chat")) {
    tabs.unshift(DEFAULT_CHAT_TAB);
  }
  const chatId = tabs.find(tab => tab.kind === "chat")!.id;
  const defaultTab = rawDefaultTab && tabs.some(tab => tab.id === rawDefaultTab) ? rawDefaultTab : chatId;
  return { tabs, defaultTab };
}

export function displayTabLabel(tab: CompanionTab, apps: readonly CompanionApp[], t: Copy): string {
  const trimmed = tab.label?.trim() ?? "";
  if (tab.kind === "chat") {
    return !trimmed || trimmed === "Chat" || trimmed === "대화" ? t("tabChat") : trimmed;
  }
  if (tab.kind === "apps") {
    return !trimmed || trimmed === "Mini apps" || trimmed === "Apps" || trimmed === "미니앱" ? t("tabApps") : trimmed;
  }
  return trimmed || apps.find(app => app.id === tab.appId)?.name || tab.appId || "";
}

export function isAppInTabs(tabs: readonly CompanionTab[], appId: string): boolean {
  return tabs.some(tab => tab.kind === "app" && tab.appId === appId);
}

export function addAppTab(
  tabs: readonly CompanionTab[],
  defaultTab: string,
  app: CompanionApp,
): CompanionTabsResult {
  if (isAppInTabs(tabs, app.id)) return { tabs: [...tabs], defaultTab };
  const id = tabs.some(tab => tab.id === app.id) ? `app-${app.id}` : app.id;
  const next: CompanionTab = {
    id,
    kind: "app",
    label: app.name,
    appId: app.id,
    ...(app.icon ? { icon: app.icon } : {}),
  };
  return { tabs: [...tabs, next], defaultTab };
}

export function removeAppTab(
  tabs: readonly CompanionTab[],
  defaultTab: string,
  appId: string,
): CompanionTabsResult {
  const nextTabs = tabs.filter(tab => !(tab.kind === "app" && tab.appId === appId));
  const chatId = nextTabs.find(tab => tab.kind === "chat")?.id ?? "chat";
  return {
    tabs: nextTabs,
    defaultTab: nextTabs.some(tab => tab.id === defaultTab) ? defaultTab : chatId,
  };
}

export function addAppsGridTab(
  tabs: readonly CompanionTab[],
  defaultTab: string,
): CompanionTabsResult {
  if (tabs.some(tab => tab.kind === "apps")) return { tabs: [...tabs], defaultTab };
  const next = [...tabs];
  const chatIndex = next.findIndex(tab => tab.kind === "chat");
  next.splice(chatIndex >= 0 ? chatIndex + 1 : 0, 0, DEFAULT_APPS_TAB);
  return { tabs: next, defaultTab };
}

export function removeTabById(
  tabs: readonly CompanionTab[],
  defaultTab: string,
  tabId: string,
): CompanionTabsResult {
  const target = tabs.find(tab => tab.id === tabId);
  if (!target || target.kind === "chat") return { tabs: [...tabs], defaultTab };
  const nextTabs = tabs.filter(tab => tab.id !== tabId);
  const chatId = nextTabs.find(tab => tab.kind === "chat")?.id ?? "chat";
  return {
    tabs: nextTabs,
    defaultTab: nextTabs.some(tab => tab.id === defaultTab) ? defaultTab : chatId,
  };
}

export function renameTab(tabs: readonly CompanionTab[], tabId: string, label: string): CompanionTab[] {
  const trimmed = label.trim();
  if (!trimmed) return [...tabs];
  return tabs.map(tab => (tab.id === tabId ? { ...tab, label: trimmed } : tab));
}

export function moveTab(tabs: readonly CompanionTab[], tabId: string, delta: -1 | 1): CompanionTab[] {
  const index = tabs.findIndex(tab => tab.id === tabId);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= tabs.length) return [...tabs];
  const next = [...tabs];
  const [item] = next.splice(index, 1);
  next.splice(target, 0, item!);
  return next;
}

function isLocalApp(app: CompanionApp): boolean {
  const source = (app as CompanionApp & { source?: unknown }).source;
  return !source || source === "local" || (typeof source === "object" && (source as { type?: unknown }).type === "local");
}

function errorMessage(cause: unknown): string {
  if (cause instanceof Error && cause.message.trim()) return cause.message;
  if (typeof cause === "string" && cause.trim()) return cause;
  return "Request failed";
}

function appendComposerDraft(environmentId: EnvironmentId, threadId: string, text: string) {
  const ref = scopeThreadRef(environmentId, ThreadId.make(threadId));
  const store = useComposerDraftStore.getState();
  const draft = store.getComposerDraft(ref)?.prompt ?? "";
  store.setPrompt(ref, draft ? `${draft}\n\n${text}` : text);
  focusRoomComposer();
}

function request<T>(room: Room, action: string, args: Record<string, unknown>, signal?: AbortSignal) {
  return postRubato<T>(room.environmentId, "/rubato/companion", "apps", { companionId: room.companionId, action, ...args }, "mini apps", signal);
}

function Icon({ app, size = "md" }: { app: CompanionApp; size?: "sm" | "md" | "lg" }) {
  const glyph = appGlyph(app.icon);
  const textSize = size === "lg" ? "text-2xl leading-none" : size === "sm" ? "text-sm leading-none" : "text-xl leading-none";
  const iconSize = size === "lg" ? "size-6" : size === "sm" ? "size-3.5" : "size-5";
  return <span aria-hidden className={`shrink-0 ${textSize}`} translate="no">{glyph ?? <LayoutGridIcon className={`${iconSize} text-primary`} />}</span>;
}

export function AppLaunchCard({ id }: { id: string }) {
  const tools = useContext(RoomApps);
  const t = useMiniAppsCopy();
  const app = tools?.apps?.find(item => item.id === id);
  if (!app) {
    if (!tools?.apps && tools?.failed) {
      return (
        <div className="mx-2 mt-2 flex items-center gap-2 text-sm text-muted-foreground" role="status">
          <span>{t("offline")}</span>
          {tools.refresh ? (
            <Button size="sm" variant="ghost" onClick={tools.refresh}>{t("retry")}</Button>
          ) : null}
        </div>
      );
    }
    return <p className="mx-2 mt-2 text-sm text-muted-foreground">{t(tools?.apps ? "missing" : "loading")}</p>;
  }
  const detail = app.description;
  return (
    <button type="button" data-rubato-present-card="" data-rubato-app-card="" onClick={() => tools?.open(app)}>
      <span className="flex items-center gap-3">
        <Icon app={app} />
        <span className="min-w-0 flex-1" translate="no">
          <strong className="block truncate font-semibold">{app.name}</strong>
          {detail && <span className="mt-0.5 block truncate text-muted-foreground">{detail}</span>}
        </span>
        <span className="flex items-center text-xs font-medium text-primary">{t("open")}<ChevronRightIcon aria-hidden size={14} /></span>
      </span>
    </button>
  );
}

export function useCompanionAppsShell({
  room,
  visible,
  onRemoved,
}: {
  room: Room | null;
  visible: boolean;
  onRemoved?: (appId: string) => void;
}) {
  const environmentId = room?.environmentId ?? null;
  const companionId = room?.companionId ?? "";
  const roomKey = environmentId ? `${environmentId}:${companionId}` : null;
  const storageKey = roomKey ? `rubato:mini-apps:${roomKey}` : null;
  const legacyKey = roomKey ? `rubato:tools:${roomKey}` : null;

  const [apps, setApps] = useState<CompanionApp[]>();
  const [rawTabs, setRawTabs] = useState<CompanionTab[]>();
  const [rawDefaultTab, setRawDefaultTab] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [revision, setRevision] = useState(0);
  const [seen, setSeen] = useState<string[]>([]);
  const activeVisible = useRubatoRoomVisible(visible);

  useEffect(() => {
    setApps(undefined);
    setRawTabs(undefined);
    setRawDefaultTab(undefined);
    setFailed(false);
    setLoaded(false);
    if (!storageKey) {
      setSeen([]);
      return;
    }
    try {
      const saved = localStorage.getItem(storageKey) ?? (legacyKey ? localStorage.getItem(legacyKey) : null);
      setSeen(saved ? saved.split(",").filter(Boolean) : []);
    } catch {
      setSeen([]);
    }
  }, [storageKey, legacyKey]);

  const refresh = useCallback(() => setRevision(n => n + 1), []);

  useEffect(() => {
    if (!activeVisible || !environmentId || busy) return;
    return startRoomPoll(3000, async (signal) => {
      try {
        const result = await request<Partial<CompanionAppsListResult>>(
          { environmentId, companionId },
          "list",
          {},
          signal,
        );
        if (signal.aborted) return;
        setApps(current => retainEqual(current, result.apps ?? []));
        if (Array.isArray(result.tabs)) {
          setRawTabs(current => retainEqual(current, result.tabs!));
        } else {
          setRawTabs(undefined);
        }
        setRawDefaultTab(typeof result.defaultTab === "string" ? result.defaultTab : undefined);
        setFailed(false);
        setLoaded(true);
      } catch {
        if (!signal.aborted) {
          setFailed(true);
        }
      }
    });
  }, [environmentId, companionId, activeVisible, busy, revision]);

  const resolved = resolveCompanionTabs(rawTabs, apps ?? [], rawDefaultTab);
  const fresh = Boolean(apps?.some(app => !seen.includes(app.id)));

  const markSeen = useCallback(() => {
    if (!apps || !storageKey) return;
    const ids = apps.map(app => app.id);
    setSeen(ids);
    try { localStorage.setItem(storageKey, ids.join(",")); } catch { /* Remember for this session only. */ }
  }, [apps, storageKey]);

  const saveTabs = useCallback(async (nextTabs: CompanionTab[], nextDefaultTab?: string) => {
    if (!environmentId) return;
    const prevTabs = rawTabs;
    const prevDefault = rawDefaultTab;
    setRawTabs(nextTabs);
    if (nextDefaultTab !== undefined) setRawDefaultTab(nextDefaultTab);
    setBusy(true);
    try {
      const result = await request<CompanionTabsResult>(
        { environmentId, companionId },
        "set_tabs",
        { tabs: nextTabs, ...(nextDefaultTab !== undefined ? { defaultTab: nextDefaultTab } : {}) },
      );
      if (Array.isArray(result?.tabs)) setRawTabs(result.tabs);
      if (typeof result?.defaultTab === "string") setRawDefaultTab(result.defaultTab);
      refresh();
    } catch (error) {
      setRawTabs(prevTabs);
      setRawDefaultTab(prevDefault);
      throw error;
    } finally {
      setBusy(false);
    }
  }, [environmentId, companionId, rawTabs, rawDefaultTab, refresh]);

  const changeApp = useCallback(async (action: "pin" | "remove" | "restart" | "stop", app: CompanionApp) => {
    if (!environmentId) return;
    setBusy(true);
    try {
      await request(
        { environmentId, companionId },
        action,
        { appId: app.id, ...(action === "pin" && { pinned: !app.pinned }) },
      );
      if (action === "remove") onRemoved?.(app.id);
      refresh();
    } finally {
      setBusy(false);
    }
  }, [environmentId, companionId, onRemoved, refresh]);

  return {
    apps,
    tabs: resolved.tabs,
    defaultTab: resolved.defaultTab,
    loaded,
    failed,
    busy,
    fresh,
    seen,
    markSeen,
    refresh,
    saveTabs,
    changeApp,
  };
}

export function RoomTabBar({
  tabs,
  defaultTab,
  activeTabId,
  apps,
  fresh,
  busy,
  onSelectTab,
  onSaveTabs,
}: {
  tabs: readonly CompanionTab[];
  defaultTab: string;
  activeTabId: string;
  apps: readonly CompanionApp[];
  fresh: boolean;
  busy?: boolean;
  onSelectTab: (tabId: string) => void;
  onSaveTabs: (nextTabs: CompanionTab[], nextDefaultTab?: string) => Promise<void>;
}) {
  const t = useMiniAppsCopy();
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftLabel, setDraftLabel] = useState("");
  const [error, setError] = useState(false);

  const commit = async (nextTabs: CompanionTab[], nextDefaultTab?: string) => {
    setError(false);
    try {
      await onSaveTabs(nextTabs, nextDefaultTab);
    } catch {
      setError(true);
    }
  };

  const startRename = (tab: CompanionTab) => {
    setEditingId(tab.id);
    setDraftLabel(displayTabLabel(tab, apps, t));
  };

  const commitRename = async () => {
    if (!editingId) return;
    const id = editingId;
    const value = draftLabel.trim();
    setEditingId(null);
    if (!value) return;
    await commit(renameTab(tabs, id, value), defaultTab);
  };

  const hasAppsTab = tabs.some(tab => tab.kind === "apps");
  const addableApps = apps.filter(app => !isAppInTabs(tabs, app.id));

  return (
    <div className="flex min-w-0 items-center gap-1 [-webkit-app-region:no-drag]">
      <div
        role="tablist"
        aria-label={t("tabsAria")}
        data-rubato-room-tabs=""
        className="flex max-w-[min(56vw,34rem)] items-center gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {tabs.map((tab) => {
          const active = tab.id === activeTabId;
          const matchedApp = tab.kind === "app" ? apps.find(item => item.id === tab.appId) : undefined;
          const glyph = tab.kind === "app" ? appGlyph(tab.icon ?? matchedApp?.icon) : undefined;
          const label = displayTabLabel(tab, apps, t);
          const showFresh = tab.kind === "apps" && fresh && !active;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              data-rubato-room-tab={tab.id}
              data-tab-kind={tab.kind}
              data-active={active ? "" : undefined}
              onClick={() => onSelectTab(tab.id)}
              className="relative inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 px-2.5 text-[13px] leading-none transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              {glyph ? (
                <span aria-hidden className="text-sm leading-none" translate="no">{glyph}</span>
              ) : tab.kind === "app" ? (
                <LayoutGridIcon aria-hidden className="size-3.5 text-muted-foreground" />
              ) : null}
              <span className="max-w-[9rem] truncate" translate={tab.kind === "app" ? "no" : undefined}>{label}</span>
              {showFresh ? (
                <span className="size-1.5 shrink-0 rounded-full bg-primary" title={t("newApps")}>
                  <span className="sr-only">{t("newApps")}</span>
                </span>
              ) : null}
            </button>
          );
        })}
      </div>
      <Popover
        open={editorOpen}
        onOpenChange={(next) => {
          setEditorOpen(next);
          setEditingId(null);
          setError(false);
        }}
      >
        <PopoverTrigger
          data-rubato-tab-customize=""
          aria-label={t("customizeTabs")}
          title={t("customizeTabs")}
          render={
            <Button
              type="button"
              size="icon-sm"
              variant="ghost"
              className="size-7 text-muted-foreground hover:text-foreground"
            />
          }
        >
          <PlusIcon aria-hidden className="size-3.5" />
        </PopoverTrigger>
        <PopoverPopup padding="none" width="md" align="end" aria-label={t("customizeTabs")}>
          <div data-rubato-tab-editor="" className="bg-card p-3 text-sm text-foreground">
            <div className="flex items-center justify-between pb-2">
              <h2 className="text-[13px] font-semibold">{t("customizeTabs")}</h2>
            </div>
            {error ? <p role="alert" className="pb-2 text-xs text-destructive">{t("tabUpdateFailed")}</p> : null}
            <div className="space-y-1">
              <p className="px-1 text-[11px] font-medium text-muted-foreground">{t("currentTabs")}</p>
              <div className="max-h-[min(38vh,15rem)] space-y-0.5 overflow-y-auto">
                {tabs.map((tab, index) => {
                  const matchedApp = tab.kind === "app" ? apps.find(item => item.id === tab.appId) : undefined;
                  const glyph = tab.kind === "app" ? appGlyph(tab.icon ?? matchedApp?.icon) : undefined;
                  const isDefault = tab.id === defaultTab;
                  const isEditing = editingId === tab.id;
                  return (
                    <div
                      key={tab.id}
                      data-rubato-tab-editor-row={tab.id}
                      className="flex min-h-8 items-center gap-1 rounded-[var(--rb-radius-item,6px)] px-1.5 py-1 hover:bg-muted/60"
                    >
                      {isEditing ? (
                        <div className="flex min-w-0 flex-1 items-center gap-1">
                          <Input
                            size="sm"
                            autoFocus
                            value={draftLabel}
                            aria-label={t("renameTab")}
                            onChange={e => setDraftLabel(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") { e.preventDefault(); void commitRename(); }
                              else if (e.key === "Escape") { e.preventDefault(); setEditingId(null); }
                            }}
                            className="h-7 min-w-0 flex-1 text-xs"
                          />
                          <Button size="icon-xs" variant="ghost" aria-label={t("save")} onClick={() => void commitRename()}>
                            <CheckIcon className="size-3.5" />
                          </Button>
                        </div>
                      ) : (
                        <>
                          <span className="flex min-w-0 flex-1 items-center gap-1.5 truncate text-[13px]">
                            {glyph ? <span aria-hidden className="text-sm" translate="no">{glyph}</span> : null}
                            <span className="truncate" translate={tab.kind === "app" ? "no" : undefined}>
                              {displayTabLabel(tab, apps, t)}
                            </span>
                          </span>
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            disabled={busy}
                            aria-pressed={isDefault}
                            aria-label={t(isDefault ? "defaultTab" : "setDefaultTab")}
                            title={t(isDefault ? "defaultTab" : "setDefaultTab")}
                            onClick={() => void commit([...tabs], tab.id)}
                          >
                            <HomeIcon className={`size-3.5 ${isDefault ? "text-primary" : "text-muted-foreground"}`} />
                          </Button>
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            disabled={busy}
                            aria-label={t("renameTab")}
                            title={t("renameTab")}
                            onClick={() => startRename(tab)}
                          >
                            <PencilIcon className="size-3 text-muted-foreground" />
                          </Button>
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            disabled={busy || index === 0}
                            aria-label={t("moveUp")}
                            title={t("moveUp")}
                            onClick={() => void commit(moveTab(tabs, tab.id, -1), defaultTab)}
                          >
                            <ChevronUpIcon className="size-3.5 text-muted-foreground" />
                          </Button>
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            disabled={busy || index === tabs.length - 1}
                            aria-label={t("moveDown")}
                            title={t("moveDown")}
                            onClick={() => void commit(moveTab(tabs, tab.id, 1), defaultTab)}
                          >
                            <ChevronDownIcon className="size-3.5 text-muted-foreground" />
                          </Button>
                          {tab.kind !== "chat" ? (
                            <Button
                              size="icon-xs"
                              variant="ghost"
                              disabled={busy}
                              aria-label={t("removeTab")}
                              title={t("removeTab")}
                              onClick={() => {
                                const next = removeTabById(tabs, defaultTab, tab.id);
                                void commit(next.tabs, next.defaultTab);
                              }}
                            >
                              <XIcon className="size-3.5 text-muted-foreground" />
                            </Button>
                          ) : (
                            <span className="inline-block size-6 shrink-0" />
                          )}
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            <div data-rubato-segno-divider="" className="mt-2.5 pt-2.5">
              <p className="px-1 pb-1 text-[11px] font-medium text-muted-foreground">{t("addTab")}</p>
              {!hasAppsTab || addableApps.length > 0 ? (
                <div className="max-h-[min(30vh,12rem)] space-y-0.5 overflow-y-auto">
                  {!hasAppsTab ? (
                    <button
                      type="button"
                      disabled={busy}
                      data-rubato-tab-add="apps"
                      className="flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-[var(--rb-radius-item,6px)] px-2 py-1 text-left text-[13px] hover:bg-muted/60"
                      onClick={() => {
                        const next = addAppsGridTab(tabs, defaultTab);
                        void commit(next.tabs, next.defaultTab);
                      }}
                    >
                      <LayoutGridIcon aria-hidden className="size-3.5 text-primary" />
                      <span className="min-w-0 flex-1 truncate">{t("tabApps")}</span>
                      <PlusIcon aria-hidden className="size-3.5 text-muted-foreground" />
                    </button>
                  ) : null}
                  {addableApps.map((app) => (
                    <button
                      key={app.id}
                      type="button"
                      disabled={busy}
                      data-rubato-tab-add={app.id}
                      className="flex min-h-8 w-full cursor-pointer items-center gap-2 rounded-[var(--rb-radius-item,6px)] px-2 py-1 text-left text-[13px] hover:bg-muted/60"
                      onClick={() => {
                        const next = addAppTab(tabs, defaultTab, app);
                        void commit(next.tabs, next.defaultTab).then(() => {
                          const added = next.tabs.find(tab => tab.kind === "app" && tab.appId === app.id);
                          if (added) onSelectTab(added.id);
                        });
                      }}
                    >
                      <Icon app={app} size="sm" />
                      <span className="min-w-0 flex-1 truncate" translate="no">{app.name}</span>
                      <PlusIcon aria-hidden className="size-3.5 text-muted-foreground" />
                    </button>
                  ))}
                </div>
              ) : (
                <p className="px-1 py-1 text-xs text-muted-foreground">{t("tabsHint")}</p>
              )}
            </div>
          </div>
        </PopoverPopup>
      </Popover>
    </div>
  );
}

export function AppsGridView({
  apps,
  tabs,
  defaultTab,
  failed,
  busy,
  onOpenApp,
  onChangeApp,
  onSaveTabs,
  onRefresh,
}: {
  apps: readonly CompanionApp[] | undefined;
  tabs: readonly CompanionTab[];
  defaultTab: string;
  failed: boolean;
  busy: boolean;
  onOpenApp: (app: CompanionApp) => void;
  onChangeApp: (action: "pin" | "remove" | "restart" | "stop", app: CompanionApp) => Promise<void>;
  onSaveTabs: (nextTabs: CompanionTab[], nextDefaultTab?: string) => Promise<void>;
  onRefresh: () => void;
}) {
  const t = useMiniAppsCopy();
  const [confirmId, setConfirmId] = useState<string>();
  const [actionError, setActionError] = useState(false);

  const run = async (fn: () => Promise<void>) => {
    setActionError(false);
    try {
      await fn();
      setConfirmId(undefined);
    } catch {
      setActionError(true);
    }
  };

  const ordered = apps
    ? [...apps].sort((a, b) => Number(b.pinned) - Number(a.pinned))
    : [];

  return (
    <section
      aria-label={t("title")}
      data-rubato-apps-canvas=""
      className="flex flex-col overflow-y-auto bg-background text-foreground [-webkit-app-region:no-drag]"
    >
      <div className="@container/apps-grid mx-auto w-full max-w-[960px] px-7 py-6">
        <div className="mb-5 flex items-baseline justify-between gap-2">
          <h2 className="text-[15px] font-semibold tracking-tight text-foreground">{t("title")}</h2>
          {ordered.length > 0 ? (
            <span className="text-xs text-muted-foreground tabular-nums">{ordered.length}</span>
          ) : null}
        </div>

        {actionError ? (
          <p role="alert" className="mb-4 text-xs text-destructive">{t("updateFailed")}</p>
        ) : null}

        {failed && !ordered.length ? (
          <div role="alert" className="flex flex-col items-center justify-center gap-3 py-20 text-center text-sm text-muted-foreground">
            <p>{t("loadFailed")}</p>
            <Button size="sm" variant="outline" onClick={onRefresh}>{t("retry")}</Button>
          </div>
        ) : !ordered.length ? (
          <div className="flex flex-col items-center justify-center py-20 text-center text-sm text-muted-foreground">
            <p className="max-w-sm leading-relaxed">{t(apps ? "empty" : "loading")}</p>
          </div>
        ) : (
          <div
            data-rubato-app-grid=""
            className="grid grid-cols-2 gap-3.5 @min-[520px]/apps-grid:grid-cols-3 @min-[780px]/apps-grid:grid-cols-4"
          >
            {ordered.map((app) => {
              const inTabs = isAppInTabs(tabs, app.id);
              const isRunning = app.status === "running" || app.status === "starting";
              const isError = app.status === "error";
              const canStop = app.mode === "server" && isRunning;
              const description = app.description?.trim();
              const errorDetail = isError ? app.error?.trim() : undefined;
              return (
                <div
                  key={app.id}
                  data-rubato-app-tile={app.id}
                  className="group relative flex flex-col bg-card p-4 transition-colors"
                >
                  {confirmId === app.id ? (
                    <div className="flex flex-1 flex-col justify-between gap-3">
                      <div>
                        <p className="truncate text-sm font-semibold text-foreground" translate="no">{app.name}</p>
                        <p className="mt-1 text-xs text-muted-foreground">{t("removeConfirm")}</p>
                      </div>
                      <div className="flex items-center justify-end gap-1.5">
                        <Button size="xs" variant="ghost" onClick={() => setConfirmId(undefined)}>{t("cancel")}</Button>
                        <Button size="xs" variant="destructive" disabled={busy} onClick={() => void run(() => onChangeApp("remove", app))}>
                          {t("remove")}
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="flex items-start justify-between gap-2">
                        <button
                          type="button"
                          disabled={busy}
                          aria-label={`${app.name}, ${t("open")}`}
                          onClick={() => onOpenApp(app)}
                          className="flex size-12 shrink-0 cursor-pointer items-center justify-center rounded-[12px] bg-[var(--rb-fill-quiet)] shadow-[inset_0_0_0_0.5px_var(--rb-hairline)] transition-transform active:scale-[0.97]"
                        >
                          <Icon app={app} size="lg" />
                        </button>
                        <div className="flex items-center gap-1">
                          {isRunning || isError ? (
                            <span
                              title={t(app.status)}
                              className={`size-2 shrink-0 rounded-full ${isError ? "bg-destructive" : "bg-primary"}`}
                            >
                              <span className="sr-only">{t(app.status)}</span>
                            </span>
                          ) : null}
                          {app.pinned ? (
                            <PinIcon aria-label={t("pinned")} className="size-3.5 text-muted-foreground" />
                          ) : null}
                          <Menu>
                            <MenuTrigger
                              aria-label={`${app.name} ${t("more")}`}
                              data-rubato-app-tile-menu={app.id}
                              render={
                                <Button
                                  type="button"
                                  size="icon-xs"
                                  variant="ghost"
                                  disabled={busy}
                                  className="size-7 text-muted-foreground opacity-70 transition-opacity hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100"
                                />
                              }
                            >
                              <EllipsisIcon className="size-4" />
                            </MenuTrigger>
                            <MenuPopup align="end">
                              <MenuItem
                                onClick={() => {
                                  const next = inTabs
                                    ? removeAppTab(tabs, defaultTab, app.id)
                                    : addAppTab(tabs, defaultTab, app);
                                  void run(() => onSaveTabs(next.tabs, next.defaultTab));
                                }}
                              >
                                <PanelTopIcon />
                                {t(inTabs ? "removeFromTopTabs" : "addToTopTabs")}
                              </MenuItem>
                              <MenuItem onClick={() => void run(() => onChangeApp("pin", app))}>
                                <PinIcon />
                                {t(app.pinned ? "unpin" : "pin")}
                              </MenuItem>
                              {app.mode === "server" ? (
                                <MenuItem onClick={() => void run(() => onChangeApp("restart", app))}>
                                  <RotateCcwIcon />
                                  {t("restart")}
                                </MenuItem>
                              ) : null}
                              {canStop ? (
                                <MenuItem onClick={() => void run(() => onChangeApp("stop", app))}>
                                  <SquareIcon />
                                  {t("stop")}
                                </MenuItem>
                              ) : null}
                              <MenuSeparator />
                              <MenuItem variant="destructive" onClick={() => setConfirmId(app.id)}>
                                <Trash2Icon />
                                {t("remove")}
                              </MenuItem>
                            </MenuPopup>
                          </Menu>
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => onOpenApp(app)}
                        className="mt-3.5 block w-full cursor-pointer text-left outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-[4px]"
                      >
                        <span className="block truncate text-[14px] font-semibold leading-5 text-foreground" translate="no">
                          {app.name}
                        </span>
                        {description ? (
                          <span className="mt-1 line-clamp-2 text-xs leading-[1.45] text-muted-foreground" translate="no">
                            {description}
                          </span>
                        ) : null}
                        {isRunning ? (
                          <span className="mt-2 block text-[11px] font-medium text-primary">{t(app.status)}</span>
                        ) : isError ? (
                          <span className="mt-2 block truncate text-[11px] font-medium text-destructive" title={errorDetail} translate="no">
                            {errorDetail || t("error")}
                          </span>
                        ) : null}
                      </button>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}

function theme(): CompanionAppTheme {
  const root = document.documentElement;
  const styles = getComputedStyle(root);
  const roles = ["background", "foreground", "card", "muted", "muted-foreground", "primary", "primary-foreground", "border", "accent", "destructive"];
  return {
    mode: root.classList.contains("dark") ? "dark" : "light",
    palette: root.dataset.themeId ?? "standard",
    locale: uiLanguage(),
    colors: Object.fromEntries(roles.map(role => [role, styles.getPropertyValue(`--${role}`).trim()])),
  };
}

async function host(
  room: Room,
  app: CompanionApp,
  threadId: string | null,
  { method, params }: CompanionAppRequest,
  signal: AbortSignal,
  onOpenApp?: (params: CompanionAppOpenParams) => boolean,
  onTabsChanged?: () => void,
) {
  if (method === "theme") return theme();
  const safeParams = params && typeof params === "object" ? params : {};
  const local = isLocalApp(app);
  if (method === "apps.open") {
    const appId = typeof safeParams.appId === "string" ? safeParams.appId.trim() : "";
    if (!appId) throw new Error("Missing appId");
    const mode = safeParams.mode === "split" || safeParams.mode === "tab" || safeParams.mode === "fullscreen"
      ? safeParams.mode
      : undefined;
    if (!onOpenApp) throw new Error("App navigation unavailable");
    const opened = onOpenApp({ appId, ...(mode ? { mode } : {}) });
    if (!opened) throw new Error("Mini app not found");
    return true;
  }
  if (method === "share" || method === "clipboard" || method === "notify") {
    if (!local && !app.permissions.includes(method)) throw new Error("Not allowed");
    const title = typeof safeParams.title === "string" ? safeParams.title : app.name;
    if (method === "notify") {
      if (typeof safeParams.text !== "string" || !safeParams.text.trim()) throw new Error("Missing text");
      if (typeof Notification === "undefined") throw new Error("Notifications unavailable");
      if (await Notification.requestPermission() !== "granted") throw new Error("Notification permission denied");
      new Notification(title, { body: safeParams.text });
    } else if (method === "share") {
      const url = typeof safeParams.url === "string" && safeParams.url.trim() ? safeParams.url.trim() : undefined;
      const text = typeof safeParams.text === "string" && safeParams.text.trim() ? safeParams.text : undefined;
      if (!text && !url) throw new Error("Missing text or url");
      if (typeof navigator.share === "function") {
        await navigator.share({ title, ...(text && { text }), ...(url && { url }) });
      } else if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text && url ? `${text}\n${url}` : (text ?? url!));
      } else {
        throw new Error("Sharing unavailable");
      }
    } else {
      if (typeof safeParams.text !== "string") throw new Error("Missing text");
      if (!navigator.clipboard?.writeText) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(safeParams.text);
    }
    return true;
  }
  if (method === "message") {
    if (!local && !app.permissions.includes("message")) throw new Error("Not allowed");
    if (typeof safeParams.text !== "string" || !safeParams.text.trim()) throw new Error("Missing text");
    if (safeParams.draft === true) {
      if (!threadId) throw new Error("No companion thread");
      appendComposerDraft(room.environmentId, threadId, safeParams.text);
      return true;
    }
  }
  const { result } = await request<{ result: unknown }>(room, "host", { appId: app.id, method, params: safeParams }, signal);
  if (method === "tabs.set") onTabsChanged?.();
  return result;
}

function AppFrame({
  room,
  app,
  threadId,
  src,
  onOpenApp,
  onTabsChanged,
}: {
  room: Room;
  app: CompanionApp;
  threadId: string | null;
  src: string;
  onOpenApp?: (params: CompanionAppOpenParams) => boolean;
  onTabsChanged?: () => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const appRef = useRef(app);
  appRef.current = app;
  const onOpenAppRef = useRef(onOpenApp);
  onOpenAppRef.current = onOpenApp;
  const onTabsChangedRef = useRef(onTabsChanged);
  onTabsChangedRef.current = onTabsChanged;
  const { environmentId, companionId } = room;
  useLayoutEffect(() => {
    const child = frame.current?.contentWindow;
    if (!child) return;
    const controller = new AbortController();
    let allowedOrigin: string | null = null;
    try {
      const parsed = new URL(src, window.location.href);
      if (parsed.origin && parsed.origin !== "null") allowedOrigin = parsed.origin;
    } catch { /* fall back to opaque origin only */ }
    // Match this exact child frame window and its expected origin (or "null" for opaque/data frames).
    const send = (message: CompanionAppResponse) => {
      if (frame.current?.contentWindow === child && !controller.signal.aborted) child.postMessage(message, "*");
    };
    const sync = () => send({ type: "rubato-theme", theme: theme() });
    const receive = (event: MessageEvent<CompanionAppRequest>) => {
      if (event.source !== child || event.data?.type !== "rubato-app") return;
      if (event.origin !== "null" && (!allowedOrigin || event.origin !== allowedOrigin)) return;
      const { id, method } = event.data;
      if (typeof id !== "string" || typeof method !== "string") return;
      void host(
        { environmentId, companionId },
        appRef.current,
        threadId,
        event.data,
        controller.signal,
        (openParams) => onOpenAppRef.current?.(openParams) ?? false,
        () => onTabsChangedRef.current?.(),
      ).then(
        result => send({ type: "rubato-result", id, result }),
        cause => send({ type: "rubato-result", id, error: errorMessage(cause) }),
      );
    };
    window.addEventListener("message", receive);
    const unsubscribe = subscribeUiLanguage(sync);
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme-id", "class", "style"] });
    // Re-sync live theme & locale when Activity reveals a previously hidden iframe.
    sync();
    return () => {
      controller.abort();
      window.removeEventListener("message", receive);
      observer.disconnect();
      unsubscribe();
    };
  }, [environmentId, companionId, app.id, src, threadId]);
  return (
    <iframe
      ref={frame}
      src={src}
      title={app.name}
      referrerPolicy="no-referrer"
      sandbox="allow-scripts allow-same-origin allow-forms allow-modals allow-downloads allow-popups allow-popups-to-escape-sandbox"
      allow="clipboard-read; clipboard-write; geolocation; camera; microphone; fullscreen; autoplay"
      className="min-h-0 w-full flex-1 border-0 bg-background"
    />
  );
}

export function AppRunner({
  room,
  app,
  threadId,
  container,
  variant = "split",
  splitRect,
  width,
  initialFull = false,
  onOpenApp,
  onTabsChanged,
  onTweak,
  close,
}: {
  room: Room;
  app: CompanionApp;
  threadId: string | null;
  container?: HTMLDivElement | null;
  variant?: "split" | "canvas";
  splitRect?: { readonly sideBySide: boolean; readonly left: number; readonly width: number };
  width?: number;
  initialFull?: boolean;
  onOpenApp?: (params: CompanionAppOpenParams) => boolean;
  onTabsChanged?: () => void;
  onTweak?: (prompt: string) => void;
  close?: () => void;
}) {
  const { environmentId, companionId } = room;
  const t = useMiniAppsCopy();
  const appRef = useRef(app);
  appRef.current = app;
  const [full, setFull] = useState(initialFull);
  useEffect(() => {
    if (initialFull) setFull(true);
  }, [initialFull]);
  const [session, setSession] = useState<{ app: CompanionApp; url: string }>();
  const [phase, setPhase] = useState<"loading" | "starting" | "ready" | "error">("loading");
  const [errorDetail, setErrorDetail] = useState<string>();
  const [attempt, load] = useState(() => ({ restart: false, seq: 0 }));
  const loadedAttempt = useRef<object | null>(null);
  const [composerClearance, setComposerClearance] = useState(88);
  const sectionRef = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    if (variant !== "split" || splitRect?.sideBySide) return;
    const root = container ?? sectionRef.current?.parentElement;
    if (!root) return;
    const composer = root.querySelector<HTMLElement>("[data-chat-composer-overlay]");
    if (!composer) return;
    const measure = () => {
      const height = Math.round(composer.getBoundingClientRect().height);
      if (height > 0) setComposerClearance(height);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(composer);
    return () => observer.disconnect();
  }, [container, variant, splitRect?.sideBySide]);

  useEffect(() => {
    if (!full) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setFull(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [full]);

  useEffect(() => {
    if (loadedAttempt.current === attempt) return;
    const controller = new AbortController();
    const { signal } = controller;
    setErrorDetail(undefined);
    const current = appRef.current;
    const needsStart = current.mode === "server" && current.status !== "running";
    setPhase(attempt.restart || needsStart ? "starting" : "loading");
    const launch = async () => {
      const base = readPreparedConnection(environmentId)?.httpBaseUrl;
      if (!base) throw new Error("Disconnected");
      const target = { environmentId, companionId };
      if (attempt.restart) {
        await request(target, "restart", { appId: app.id }, signal);
      } else if (needsStart) {
        await request(target, "start", { appId: app.id }, signal);
      }
      let opened = await request<{ app: CompanionApp; url: string }>(target, "open", { appId: app.id }, signal);
      if (!attempt.restart && !needsStart && opened.app.mode === "server" && opened.app.status !== "running") {
        if (!signal.aborted) setPhase("starting");
        await request(target, "start", { appId: app.id }, signal);
        opened = await request<{ app: CompanionApp; url: string }>(target, "open", { appId: app.id }, signal);
      }
      if (!signal.aborted) {
        loadedAttempt.current = attempt;
        setSession({ app: opened.app, url: new URL(opened.url, base).href });
        setPhase("ready");
      }
    };
    void launch().catch((cause: unknown) => {
      if (!signal.aborted) {
        setErrorDetail(errorMessage(cause));
        setPhase("error");
      }
    });
    return () => controller.abort();
  }, [environmentId, companionId, app.id, attempt]);

  const reload = (restart: boolean) => {
    loadedAttempt.current = null;
    setSession(undefined);
    setErrorDetail(undefined);
    setPhase(restart ? "starting" : "loading");
    load(prev => ({ restart, seq: prev.seq + 1 }));
  };
  const tweak = (withError = false) => {
    if (!threadId) return;
    const text = t(withError ? "tweakErrorPrompt" : "tweakPrompt").replace("{name}", app.name);
    if (full) setFull(false);
    appendComposerDraft(environmentId, threadId, text);
    onTweak?.(text);
  };
  const failed = phase === "error";
  const expand = t(full ? "exitFull" : "expand");
  const isSideBySide = variant === "split" && Boolean(splitRect?.sideBySide);
  const windowStyle = full
    ? undefined
    : variant === "canvas"
      ? undefined
      : splitRect
        ? ({
            left: splitRect.left,
            width: splitRect.width,
            ...(splitRect.sideBySide ? {} : { "--rubato-app-bottom": `${composerClearance}px` }),
          } as CSSProperties)
        : ({
            width: `min(960px, ${Math.max(0, (width ?? 800) - 32)}px)`,
            left: (width ?? 800) / 2,
            "--rubato-app-bottom": `${composerClearance}px`,
          } as CSSProperties);
  const content = (
    <section
      ref={sectionRef}
      role="region"
      aria-label={app.name}
      data-rubato-app-window=""
      data-mode={variant}
      data-side-by-side={isSideBySide ? "" : undefined}
      data-full={full || undefined}
      className="flex flex-col overflow-hidden bg-background text-foreground outline-none [-webkit-app-region:no-drag]"
      style={windowStyle}
    >
      <header
        data-rubato-app-strip=""
        className={
          variant === "canvas" && !full
            ? "flex h-9 shrink-0 items-center gap-1 bg-background px-3"
            : "dropdown-glass flex shrink-0 items-center gap-1 px-3 py-1.5"
        }
      >
        <span className="mr-auto flex min-w-0 items-center gap-2 pl-1">
          <Icon app={app} size="sm" />
          <h2 translate="no" className="truncate text-[13px] font-semibold">{app.name}</h2>
        </span>
        {threadId ? (
          <Button variant="ghost" size="sm" title={t("tweak")} aria-label={t("tweak")} onClick={() => tweak(failed)}>
            <SquarePenIcon /><span className="hidden @md:inline">{t("tweak")}</span>
          </Button>
        ) : null}
        <Button size="icon-sm" variant="ghost" title={t("reload")} aria-label={t("reload")} onClick={() => reload(false)}><RefreshCwIcon /></Button>
        {app.mode === "server" ? (
          <Button size="icon-sm" variant="ghost" disabled={!failed && !session} title={t("restart")} aria-label={t("restart")} onClick={() => reload(true)}><RotateCcwIcon /></Button>
        ) : null}
        <Button size="icon-sm" variant="ghost" title={expand} aria-label={expand} onClick={() => setFull(!full)}>
          {full ? <MinimizeIcon /> : <MaximizeIcon />}
        </Button>
        {close ? (
          <Button size="icon-sm" variant="ghost" title={t("close")} aria-label={t("close")} onClick={close}><XIcon /></Button>
        ) : null}
      </header>
      {session ? (
        <AppFrame
          room={room}
          app={session.app}
          threadId={threadId}
          src={session.url}
          onOpenApp={onOpenApp}
          onTabsChanged={onTabsChanged}
        />
      ) : (
        <div role="status" className="flex flex-1 flex-col items-center justify-center gap-3 bg-background px-6 text-center text-sm text-muted-foreground">
          {failed ? (
            <>
              <p className="font-medium text-foreground">{t("openFailed")}</p>
              {errorDetail ? <p className="max-w-md truncate text-xs text-muted-foreground" title={errorDetail} translate="no">{errorDetail}</p> : null}
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button size="sm" onClick={() => reload(false)}>{t("retry")}</Button>
                {app.mode === "server" ? (
                  <Button size="sm" variant="outline" onClick={() => reload(true)}>{t("restart")}</Button>
                ) : null}
                {threadId ? (
                  <Button size="sm" variant="outline" onClick={() => tweak(true)}>{t("askToFix")}</Button>
                ) : null}
              </div>
            </>
          ) : (
            <div className="flex items-center gap-2">
              <Loader2Icon aria-hidden className="size-4 animate-spin" />
              <span>{t(phase === "starting" ? "startingApp" : "loading")}</span>
            </div>
          )}
        </div>
      )}
    </section>
  );
  return container ? createPortal(content, container) : content;
}
