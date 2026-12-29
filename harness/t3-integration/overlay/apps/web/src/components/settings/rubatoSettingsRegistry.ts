// Rubato's settings registration: every setting, sidebar entry and scope rule
// Rubato adds to T3's settings lives here as data. settings-layout-edits.mjs
// hooks this one module into upstream settingsSearch.ts, SettingsSidebarNav.tsx
// and SettingsScopeSentence.tsx, so feature modules only patch their own UI.
import { msg, type Msg } from "gt-react";
import type { ComponentType } from "react";
import {
  ActivityIcon,
  BellIcon,
  BrainIcon,
  CalendarClockIcon,
  FileTextIcon,
  PanelLeftIcon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
  SmartphoneIcon,
  SparklesIcon,
} from "lucide-react";

import { RubatoSegnoIcon } from "../sidebar/RubatoSegnoIcon";
import type { SettingsPath, SettingsSearchItem, SettingsSearchScope } from "./settingsSearch";

/** Settings routes Rubato adds to T3's SettingsPath union. */
export const RUBATO_SETTINGS_PATHS = [
  "/settings/onboarding",
  "/settings/models",
  "/settings/notifications",
  "/settings/sidebar",
  "/settings/companion",
  "/settings/prompts",
  "/settings/permissions",
  "/settings/stats",
  "/settings/memory",
  "/settings/scheduled",
  "/settings/phone",
] as const;

export type RubatoSettingsPath = (typeof RUBATO_SETTINGS_PATHS)[number];

/** Rubato's routes that appear in the settings sidebar (the rest open from the rail). */
export const RUBATO_SETTINGS_NAV_PATHS: ReadonlyArray<RubatoSettingsPath> = [
  "/settings/onboarding",
  "/settings/models",
  "/settings/notifications",
  "/settings/sidebar",
  "/settings/companion",
  "/settings/prompts",
  "/settings/permissions",
];

/** Page titles and search-result section labels for Rubato's routes. */
export const RUBATO_SETTINGS_SECTION_LABELS: Readonly<Record<RubatoSettingsPath, string | Msg>> = {
  "/settings/onboarding": msg("Getting started"),
  "/settings/models": msg("Models"),
  "/settings/notifications": msg("Notifications & Confirmations"),
  "/settings/sidebar": msg("Sidebar"),
  "/settings/companion": msg("Companion"),
  "/settings/prompts": msg("Prompts"),
  "/settings/permissions": msg("Permissions & Computer Use"),
  "/settings/stats": msg("Stats"),
  "/settings/memory": msg("Memory"),
  "/settings/scheduled": msg("Scheduled Tasks"),
  "/settings/phone": msg("Phone"),
};

/** Settings scope for each Rubato route (none of Rubato's pages are scoped). */
export const RUBATO_SETTINGS_SCOPES: Readonly<
  Record<RubatoSettingsPath, SettingsSearchScope | null>
> = {
  "/settings/onboarding": null,
  "/settings/models": null,
  "/settings/notifications": null,
  "/settings/sidebar": null,
  "/settings/companion": null,
  "/settings/prompts": null,
  "/settings/permissions": null,
  "/settings/stats": null,
  "/settings/memory": null,
  "/settings/scheduled": null,
  "/settings/phone": null,
};

/** Pages that pick their own environment, so the scope sentence is hidden. */
export const RUBATO_SETTINGS_DEVICE_ONLY_PATHS: ReadonlyArray<SettingsPath> = [
  "/settings/permissions",
  "/settings/providers",
  "/settings/memory",
  "/settings/scheduled",
  "/settings/companion",
  "/settings/phone",
  "/settings/prompts",
  "/settings/stats",
];

/** Sidebar labels for Rubato's reorganized tabs. */
export const RUBATO_SETTINGS_NAV_LABEL_OVERRIDES: Readonly<Partial<Record<SettingsPath, string | Msg>>> = {
  "/settings/companion": msg("Companion"),
  "/settings/threads": msg("Sessions & Threads"),
  "/settings/permissions": msg("Permissions & Computer Use"),
  "/settings/connections": msg("Connections & Devices"),
  "/settings/appearance": msg("Display"),
  "/settings/sidebar": msg("Sidebar"),
  "/settings/notifications": msg("Notifications & Confirmations"),
  "/settings/source-control": msg({ context: "settings navigation item" })`Git & Worktrees`,
  "/settings/maintenance": msg("Advanced"),
};

/** Icons for the sidebar entries Rubato adds. */
export const RUBATO_SETTINGS_NAV_ICONS: Readonly<
  Record<RubatoSettingsPath, ComponentType<{ className?: string }>>
> = {
  "/settings/onboarding": SparklesIcon,
  "/settings/models": SlidersHorizontalIcon,
  "/settings/notifications": BellIcon,
  "/settings/sidebar": PanelLeftIcon,
  "/settings/companion": RubatoSegnoIcon,
  "/settings/prompts": FileTextIcon,
  "/settings/permissions": ShieldCheckIcon,
  "/settings/stats": ActivityIcon,
  "/settings/memory": BrainIcon,
  "/settings/scheduled": CalendarClockIcon,
  "/settings/phone": SmartphoneIcon,
};

export interface SettingsNavGroup {
  readonly heading: string;
  readonly headingHidden?: true;
  readonly paths: ReadonlyArray<SettingsPath>;
}

/** Upstream T3 pages absorbed into Rubato's composite pages (never listed on their own). */
export const RUBATO_MERGED_UPSTREAM_PATHS: ReadonlySet<string> = new Set([
  "/settings/general",
  "/settings/diffs",
  "/settings/worktrees",
  "/settings/devices",
  "/settings/phone",
  "/settings/access",
  "/settings/secrets",
  "/settings/snap-shot",
  "/settings/labs",
  "/settings/archived",
  "/settings/stats",
]);

/**
 * Upstream pages T3's own nav shows but Rubato's settings nav leaves out:
 * T3's Scheduled tasks page shares its address with Rubato's Scheduled Tasks
 * rail page, so the sidebar shows only the rail page's successor.
 */
const RUBATO_OMITTED_UPSTREAM_NAV_PATHS: ReadonlySet<string> = new Set([
  "/settings/scheduled-tasks",
]);

const RUBATO_NAV_GROUPS: ReadonlyArray<{
  readonly heading: string;
  readonly headingHidden?: true;
  readonly paths: ReadonlyArray<string>;
}> = [
  {
    heading: msg("Getting started"),
    headingHidden: true,
    paths: ["/settings/onboarding"],
  },
  {
    heading: msg("AI"),
    paths: [
      "/settings/providers",
      "/settings/models",
      "/settings/companion",
      "/settings/prompts",
      "/settings/chat",
      "/settings/threads",
    ],
  },
  {
    heading: msg("Tools & Permissions"),
    paths: [
      "/settings/tools",
      "/settings/browser",
      "/settings/permissions",
      "/settings/voice",
      "/settings/connections",
    ],
  },
  {
    heading: msg("Appearance & Alerts"),
    paths: [
      "/settings/appearance",
      "/settings/sidebar",
      "/settings/notifications",
      "/settings/keybindings",
    ],
  },
  {
    heading: msg("Dev & System"),
    paths: [
      "/settings/projects",
      "/settings/source-control",
      "/settings/maintenance",
      "/settings/about",
    ],
  },
];

/** T3's menu pages in Rubato's 4-group cognitive layout. */
export function rubatoSettingsNavGroups(
  upstream: ReadonlyArray<SettingsNavGroup>,
): ReadonlyArray<SettingsNavGroup> {
  const present = [...upstream.flatMap((group) => group.paths), ...RUBATO_SETTINGS_NAV_PATHS];
  const placed = new Set<string>();
  const groups = RUBATO_NAV_GROUPS.map((group) => {
    const paths = present.filter((path) => group.paths.includes(path));
    paths.sort((a, b) => group.paths.indexOf(a) - group.paths.indexOf(b));
    for (const path of paths) placed.add(path);
    return { ...group, paths };
  });
  const unplaced = present.filter(
    (path) =>
      !placed.has(path) &&
      !RUBATO_MERGED_UPSTREAM_PATHS.has(path) &&
      !RUBATO_OMITTED_UPSTREAM_NAV_PATHS.has(path),
  );
  const last = groups.length - 1;
  groups[last] = { ...groups[last]!, paths: [...groups[last]!.paths, ...unplaced] };
  return groups.filter((group) => group.paths.length > 0);
}

/**
 * Rubato's search entries, each placed before the upstream entry it sits
 * beside so the result order matches the page order.
 */
export const RUBATO_SETTINGS_SEARCH_ITEMS = [
  {
    before: "storage-worktrees",
    items: [
      {
        id: "rubato-stats",
        title: "Stats",
        to: "/settings/stats",
        searchTerms: [
          "stats statistics usage history sessions messages tokens cache models speed streak heatmap thinking 통계 사용량 기록 잔디",
        ],
      },
    ],
  },
  {
    before: "diff-color-scheme",
    items: [
      {
        id: "sidebar-material",
        title: "Sidebar material",
        to: "/settings/appearance",
        searchTerms: [
          "opaque translucent transparent vibrancy blur desktop wallpaper macos right panel",
        ],
        desktopOnly: true,
        macOnly: true,
      },
    ],
  },
  {
    before: "prompt-font",
    items: [
      {
        id: "section-sizes",
        title: "Section sizes",
        to: "/settings/appearance",
        searchTerms: [
          "scale zoom size bigger smaller rail recent cards tabs messages sidebar home",
        ],
      },
    ],
  },
  {
    before: "snap-shot-enabled",
    items: [
      {
        id: "rubato-permissions",
        title: "Permissions & Computer Use",
        to: "/settings/permissions",
        searchTerms: [
          "permissions privacy screen recording accessibility full disk access automation computer use cua driver health repair anonymous diagnostics background services launchd scheduler remote hub 화면 기록 손쉬운 사용 전체 디스크 자동화 권한 컴퓨터 유즈 백그라운드 서비스 예약",
        ],
        desktopOnly: true,
      },
    ],
  },
  {
    before: "in-app-notifications",
    items: [
      {
        id: "rubato-companion-thread-notifications",
        title: "Companion-created thread notifications",
        to: "/settings/notifications",
        searchTerms: ["companion work completion failure alerts 알림 컴패니언 작업 완료 실패"],
      },
      {
        id: "rubato-mute-mobile-when-desktop-focused",
        title: "Mute mobile notifications while using desktop",
        to: "/settings/notifications",
        searchTerms: ["mobile phone mute desktop focus duplicate alerts 모바일 알림 중복 포커스"],
      },
      {
        id: "notification-completion-sound",
        title: "Completion sound",
        to: "/settings/general",
        searchTerms: [
          "notification sound chime alert done finished completion macos 알림 효과음 소리 완료",
        ],
      },
      {
        id: "notification-input-sound",
        title: "Input sound",
        to: "/settings/general",
        searchTerms: [
          "notification sound chime alert input approval failed macos 알림 효과음 소리 입력 승인",
        ],
      },
      {
        id: "notification-companion-sound",
        title: "Companion message sound",
        to: "/settings/general",
        searchTerms: ["companion message chime notification 컴패니언 메시지 알림 소리"],
      },
    ],
  },
  {
    before: "agent-browser-access",
    items: [
      {
        id: "rubato-phone",
        title: "Phone",
        to: "/settings/phone",
        searchTerms: ["phone android apk mobile tailscale qr pair 핸드폰 휴대폰 안드로이드 연결"],
      },
      {
        id: "rubato-scheduled-tasks",
        title: "Scheduled tasks",
        to: "/settings/scheduled",
        searchTerms: [
          "scheduled tasks automation cron recurring daily weekly every hours run later timer 예약 작업 자동화 매일",
        ],
      },
    ],
  },
  {
    before: "boring-sidebar",
    items: [
      {
        id: "legacy-context-window-indicator",
        title: msg("Context window indicator (legacy)"),
        to: "/settings/labs",
        searchTerms: [
          msg("composer meter usage tokens circle old ring prompt cache 컨텍스트 링 캐시"),
        ],
      },
    ],
  },
  {
    before: "project-grouping",
    items: [
      {
        id: "rubato-voice",
        title: "Voice input",
        to: "/settings/voice",
        searchTerms: [
          "voice dictation microphone speech to text stt transcription openai api key whisper shortcut 음성 입력 받아쓰기 마이크 전사 키",
        ],
      },
      {
        id: "rubato-home-projects",
        title: "Projects on the new-thread screen",
        to: "/settings/projects",
        searchTerms: [
          "home new thread draft project tabs recent threads list bottom row 새 스레드 프로젝트 목록 세션",
        ],
      },
      {
        id: "rubato-onboarding",
        title: "Getting started",
        to: "/settings/onboarding",
        searchTerms: ["onboarding setup getting started 시작하기 온보딩 초기 설정"],
      },
      {
        id: "rubato-user-agents",
        title: "User AGENTS.md",
        to: "/settings/prompts",
        searchTerms: [
          "agents.md user instructions system prompt append 사용자 지침 시스템프롬프트 프롬프트",
        ],
      },
      {
        id: "rubato-lead-system-prompt",
        title: "Lead system prompt",
        to: "/settings/prompts",
        searchTerms: [
          "lead system prompt edit reset default 리드 시스템프롬프트 기본값 되돌리기 편집",
        ],
      },
      {
        id: "rubato-session-prompts",
        title: "New conversation system prompts",
        to: "/settings/prompts",
        searchTerms: [
          "system prompt register file new conversation helena soul 시스템프롬프트 등록 파일 새 대화 헬레나",
        ],
      },
      {
        id: "rubato-models",
        title: "Models",
        to: "/settings/models",
        searchTerms: [
          "models role task effort dream title browser worker 모델 역할 추론 강도 드림 제목 브라우저",
        ],
      },
      {
        id: "rubato-browser-agent",
        title: "Browser agent",
        to: "/settings/browser",
        searchTerms: [
          "browser agent aside ego lite worker model 브라우저 에이전트 에고 어사이드",
        ],
      },
      {
        id: "rubato-auto-compact",
        title: "Auto-compact",
        to: "/settings/threads",
        searchTerms: [
          "auto compact context window pre-expiry nudge 오토컴팩트 자동 압축 컨텍스트",
        ],
      },
      {
        id: "rubato-auto-compact-enabled",
        title: msg("Auto-compact by default"),
        to: "/settings/threads",
        searchTerms: ["auto compact default global on off 자동 압축 기본값"],
      },
      {
        id: "rubato-auto-compact-threshold",
        title: msg("Auto-compact nudge threshold"),
        to: "/settings/threads",
        searchTerms: [msg("auto compact context threshold nudge 자동 압축 임계점 90%")],
      },
      {
        id: "rubato-auto-compact-pre-expiry",
        title: msg("Pre-expiry auto-compact minimum context"),
        to: "/settings/threads",
        searchTerms: [msg("auto compact cache expiry minimum tokens 자동 압축 캐시 식기전 250k")],
      },
      {
        id: "rubato-companion",
        title: "Companion",
        to: "/settings/companion",
        searchTerms: [
          "segno companion always on assistant prompt soul reach out 세뇨 컴패니언 선톡",
        ],
      },
      {
        id: "rubato-title-models",
        title: "Titles and summaries",
        to: "/settings/models",
        searchTerms: [
          "session title model fallback summary stats longest think text generation 제목 요약 모델 language 언어",
        ],
      },
      {
        id: "rubato-show-companion-leads",
        title: "Show companion-created threads",
        to: "/settings/general",
        searchTerms: ["sidebar visibility hide companion work 사이드바 숨기기 컴패니언 작업"],
      },
    ],
  },
  {
    before: "working-shelf",
    items: [
      {
        id: "rubato-recent-limit",
        title: "Threads in Recent",
        to: "/settings/general",
        searchTerms: ["recent count number rows sidebar all projects 최근 개수"],
      },
      {
        id: "rubato-sidebar-blocks",
        title: "Sidebar section order",
        to: "/settings/general",
        searchTerms: [
          "sidebar section order drag move reorder recent working settled reset 순서 섹션",
        ],
      },
      {
        id: "rubato-working-agents",
        title: "Agents in Working",
        to: "/settings/general",
        searchTerms: [
          "working section agents team subagents running sidebar 작업 중 에이전트 팀 서브에이전트",
        ],
      },
      {
        id: "rubato-working-density",
        title: "Working threads",
        to: "/settings/general",
        searchTerms: [
          "working card compact slim two lines density sidebar 작업 중 카드 중간 슬림 표시",
        ],
      },
      {
        id: "rubato-companion-density",
        title: "Companion leads",
        to: "/settings/general",
        searchTerms: [
          "companion leads card compact slim two lines density sidebar 컴패니언 리드 카드 중간 슬림 표시",
        ],
      },
    ],
  },
] as const satisfies ReadonlyArray<{
  readonly before: string;
  readonly items: ReadonlyArray<SettingsSearchItem>;
}>;

export type RubatoSettingsSearchItemId =
  (typeof RUBATO_SETTINGS_SEARCH_ITEMS)[number]["items"][number]["id"];

/** Upstream search entries whose search terms Rubato extends. */
const RUBATO_SETTINGS_SEARCH_ITEM_PATCHES: Readonly<
  Record<string, Partial<SettingsSearchItem>>
> = {
  "project-order": {
    searchTerms: [
      msg("sort projects sidebar manual created recent"),
      "reorder drag hide remove add new list my other projects 프로젝트 순서 목록 편집 숨기기 추가 삭제",
    ],
  },
};

/**
 * T3's search entries with Rubato's placed beside the entries they belong
 * near. Fails loudly if a pin bump renames an anchor so no entry silently
 * disappears from search.
 */
export function rubatoMergeSettingsSearchItems(
  upstream: ReadonlyArray<SettingsSearchItem>,
): ReadonlyArray<SettingsSearchItem> {
  const merged: SettingsSearchItem[] = [...upstream];
  for (const placement of RUBATO_SETTINGS_SEARCH_ITEMS) {
    const index = merged.findIndex((item) => item.id === placement.before);
    if (index < 0) {
      throw new Error(`Rubato settings search anchor is missing: ${placement.before}`);
    }
    merged.splice(index, 0, ...placement.items);
  }
  return merged.map((item) => {
    const patch = RUBATO_SETTINGS_SEARCH_ITEM_PATCHES[item.id];
    return patch ? { ...item, ...patch } : item;
  });
}
