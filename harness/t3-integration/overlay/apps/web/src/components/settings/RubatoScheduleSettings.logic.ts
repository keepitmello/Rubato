import type { ServerProvider, ServerSettings } from "@t3tools/contracts";
import { companionModelAccounts } from "@t3tools/shared/rubatoCompanionModelChoice";
import { isIsolatedAgy } from "@t3tools/shared/rubatoAgyAccounts";
import type {
  ConditionMode,
  ConditionState,
  RunStatus,
  Schedule,
  ScheduledTask,
  ScheduleKind,
  ScheduleRun,
  TaskConditionInput,
  TaskInput,
  TaskSystemPrompt,
  TaskSystemPromptInput,
  Weekday,
} from "../../state/rubatoSchedule";

export type ScheduleLang = "en" | "ko";
export type AutomationScope = "all" | "personal" | "companion";
export type AutomationStatusFilter = "active" | "conditional" | "inactive" | "all";
export type AutomationGroupMode = "grouped" | "list";
export type AutomationCategory = "personal" | "companion";

// Every word this page shows lives in COPY / COPY_KO so English and Korean stay
// 100% consistent with zero mixed-language copy.
export const COPY = {
  pageTitle: "Scheduled tasks",
  sectionTasks: "Tasks",
  newTask: "New task",
  refresh: "Refresh",
  loading: "Loading scheduled tasks",
  loadFailed: "Could not load scheduled tasks",
  schedulerOff: "The scheduler is not running",
  schedulerOffBody:
    "Scheduled tasks run inside the Rubato engine. Until it runs, tasks will not start, and times missed meanwhile are recorded as skipped.",
  startScheduler: "Start scheduler",
  startingScheduler: "Starting…",
  schedulerStarted: "Scheduler started",
  schedulerStartFailed: "Could not start the scheduler",
  schedulerTerminalHint: "Manual setup: run `rubato schedule install` in Terminal.",
  emptyTitle: "No scheduled tasks yet",
  emptyBody:
    "A scheduled task starts a normal Rubato session in a project at the times you pick. Its sessions show up in the sidebar, where you can read and continue them.",
  emptyHint: "You can also ask in any session, like “every weekday at 9 AM, check this repo’s dependencies”.",
  filteredEmptyTitle: "No matching scheduled tasks",
  filteredEmptyBody: "Try clearing the search query or switching the status filter.",
  resetFilters: "Reset filters",
  tabs: {
    all: "All",
    personal: "Personal",
    companion: "Companion",
  } satisfies Record<AutomationScope, string>,
  sections: {
    personal: "Personal scheduled tasks",
    personalHint: "Project threads",
    companion: "Companion scheduled tasks",
    companionHint: "Existing conversations",
  },
  filters: {
    active: "Active",
    conditional: "Conditional",
    inactive: "Paused & done",
    all: "All",
  } satisfies Record<AutomationStatusFilter, string>,
  searchPlaceholder: "Search name, project, model…",
  clearSearch: "Clear search",
  groupMode: {
    grouped: "Grouped",
    list: "List",
  } satisfies Record<AutomationGroupMode, string>,
  tags: {
    conditional: "Conditional",
    recentFailure: "Recent failure",
  },
  inactiveDrawer: (count: number) => `Paused & done · ${count}`,
  drawerShow: "Show",
  drawerHide: "Hide",
  done: "Done",
  editModelAndSettings: "Edit model & settings",
  companionConversation: "Companion conversation",
  existingConversation: "Existing conversation",
  destinations: {
    session: "Start a session",
    companion: "Message Segno",
    conversation: "Message a conversation",
  } satisfies Record<Destination, string>,
  kinds: {
    daily: "Every day",
    weekdays: "Weekdays",
    weekly: "Pick days",
    interval: "Repeat",
    once: "Once",
  } satisfies Record<ScheduleKind, string>,
  fields: {
    action: "What it does",
    actionHint: {
      session: "Each run starts a new session that shows up in the sidebar.",
      companion: "Each run hands the message to Segno’s conversation. No new session or thread, and no model runs for it.",
      conversation: "Each run hands the message to this conversation. No new session or thread, and no model runs for it.",
    } satisfies Record<Destination, string>,
    conversation: "Conversation id",
    conversationPlaceholder: "01a1…",
    message: "Message",
    messageHint: "Arrives as a scheduled message from Rubato; the conversation answers in its own turn.",
    messagePlaceholder: "Time for the evening report: what got done today, what is coming, what you will take on.",
    name: "Name",
    namePlaceholder: "Morning research digest",
    project: "Project folder",
    projectHint: "The session runs in this folder.",
    chooseProject: "Choose a project",
    otherFolder: "Other folder…",
    browse: "Choose…",
    folderPlaceholder: "/Users/you/project",
    prompt: "Prompt",
    promptHint: "Sent as the session’s first message.",
    promptPlaceholder: "Summarize what changed in this repo since yesterday.",
    model: "Model",
    modelHint: "Default follows your default model at the time it runs.",
    defaultModel: "Default model",
    thinking: "Reasoning",
    defaultThinking: "Model default",
    systemPrompt: "System prompt",
    systemPromptHint: "Optional. Replaces Rubato’s default system prompt for each run’s session.",
    systemPromptDefault: "Rubato default",
    systemPromptCustom: "Custom text…",
    systemPromptCustomFallback: "Custom prompt",
    systemPromptLabel: "Label (optional)",
    systemPromptLabelPlaceholder: "Security reviewer",
    systemPromptText: "Prompt text",
    systemPromptTextPlaceholder: "Write the full system prompt for each run’s session.",
    systemPromptMissingWarning:
      "This registered prompt is missing or was removed in Settings › Prompts. Runs will fail until you restore it or choose another prompt.",
    systemPromptMissingBadge: "Missing",
    systemPromptUnregisteredBadge: "Removed",
    systemPromptLoadError:
      "Could not load registered prompts from Settings › Prompts. Your saved selection is kept, and you can still choose Rubato default or enter custom text.",
    schedule: "Schedule",
    time: "Time",
    days: "Days",
    every: "Every",
    minutes: (n: number) => `${n} minutes`,
    hours: (n: number) => (n === 1 ? "hour" : `${n} hours`),
    window: "Only between",
    windowTo: "and",
    date: "Date",
    condition: "Pre-run condition",
    conditionHint: "Optional check before running. Skips quietly and uses no quota when not met.",
    conditionSummary: "Summary",
    conditionSummaryPlaceholder: "3+ open PRs or 1 older than 24h",
    conditionMode: "Trigger mode",
    conditionModes: {
      on_change: "Only when changed",
      every_match: "Every match",
    } satisfies Record<ConditionMode, string>,
    conditionCommand: "Shell command",
    conditionCommandHint: "Runs only when this command succeeds (exit code 0) and output changes.",
    conditionCommandPlaceholder: "gh pr list --label review --json number --jq 'length >= 3'",
    conditionTimeout: "Timeout (sec)",
    conditionPassOutput: "Pass output to prompt",
    conditionTest: "Test condition",
    conditionTesting: "Testing…",
  },
  conditionFallbackSummary: "Pre-run check",
  conditionChecked: "Checked",
  conditionMatched: "Matched",
  conditionUnmet: "Not met",
  conditionUnchanged: "Unchanged",
  conditionError: "Check failed",
  conditionWouldRun: "Would run",
  conditionWouldSkip: "Would skip",
  conditionShowCommand: "Show command",
  conditionHideCommand: "Hide command",
  conditionTestFailed: "Could not test condition",
  checkCondition: "Check condition",
  nextRun: "Next run",
  noNextRun: "Not scheduled",
  off: "Off",
  save: "Save",
  create: "Create task",
  cancel: "Cancel",
  back: "Scheduled tasks",
  editTitle: "Edit task",
  createTitle: "New task",
  menu: { edit: "Edit", runNow: "Run now", delete: "Delete" },
  taskOptions: (name: string) => `${name} options`,
  enabledLabel: (name: string) => `Run ${name} on schedule`,
  deleteConfirm: (name: string) =>
    `Delete “${name}”? Its run history goes too. Sessions it already started stay in the sidebar.`,
  deleted: (name: string) => `Deleted ${name}`,
  started: (name: string) => `Starting ${name}`,
  startedBody: "Its session shows up in the sidebar in a few seconds.",
  sent: (name: string) => `Sending ${name}`,
  sentBody: (target: string) => `${target} gets it in a few seconds.`,
  segno: "Segno",
  companionNamed: (id: string) => `Companion ${id}`,
  conversation: (id: string) => `Conversation ${id.slice(0, 8)}`,
  noSession: "No new session",
  history: "Run history",
  historyEmpty: "No runs yet.",
  historyLoading: "Loading runs",
  manual: "Manual run",
  never: "Never run",
  status: {
    running: "Running",
    success: "Succeeded",
    failed: "Failed",
    skipped: "Skipped",
  } satisfies Record<RunStatus, string>,
  openThread: "Open thread",
  openConversation: "Open conversation",
  retry: "Retry",
  runNow: "Run now",
  threadPending: "This session is not in the sidebar yet. Try again in a few seconds.",
  reasons: {
    sleep: "Mac was asleep",
    "not-running": "Didn’t run (Mac off or scheduler not running)",
    overlap: "Previous run was still going",
    "condition-unmet": "Condition not met",
    "condition-unchanged": "Condition unchanged since last run",
    "condition-error": "Condition check failed",
    "cwd-missing": "Project folder is missing",
    "engine-unavailable": "Rubato engine was not available",
    "start-failed": "Session could not start",
    model: "Model could not be used",
    "turn-error": "The session ended with an error",
    aborted: "Stopped",
    interrupted: "Interrupted",
    "no-target": "No conversation to send to",
    "delivery-failed": "The conversation did not take the message",
    "system-prompt": "System prompt could not be loaded",
  } as Record<string, string>,
  errors: {
    name: "Give the task a name.",
    cwd: "Choose the project folder.",
    cwdAbsolute: "Enter the full path to the project folder.",
    prompt: "Write what the session should do.",
    message: "Write the message to send.",
    conversation: "Paste the conversation’s id.",
    systemPromptChoice: "Choose a system prompt.",
    systemPromptText: "Write the system prompt text.",
    systemPromptLabel: "Keep the label under 200 characters.",
    systemPromptTooLong: "Keep the system prompt under 524,288 characters.",
    days: "Pick at least one day.",
    time: "Pick a time.",
    date: "Pick a date.",
    window: "The end has to be after the start, on the same day.",
    conditionCommand: "Write a shell command to check the condition.",
    conditionSummary: "Keep the summary under 160 characters.",
    conditionTimeout: "Enter a timeout between 1 and 60 seconds.",
  },
  saveFailed: "Could not save the task",
  toggleFailed: "Could not change the task",
  runFailed: "Could not start the task",
  deleteFailed: "Could not delete the task",
  threadFailed: "Could not open the thread",
} as const;

type WidenCopy<T> = T extends string
  ? string
  : T extends (...args: infer A) => infer R
    ? (...args: A) => R
    : T extends Record<string, unknown>
      ? { readonly [K in keyof T]: WidenCopy<T[K]> }
      : T;

export type ScheduleCopy = WidenCopy<typeof COPY>;

export const COPY_KO: ScheduleCopy = {
  pageTitle: "예약 작업",
  sectionTasks: "작업",
  newTask: "새 작업",
  refresh: "새로고침",
  loading: "예약 작업을 불러오는 중",
  loadFailed: "예약 작업을 불러올 수 없습니다",
  schedulerOff: "스케줄러가 실행 중이 아닙니다",
  schedulerOffBody:
    "예약 작업은 Rubato 엔진 안에서 실행됩니다. 스케줄러가 꺼져 있는 동안에는 작업이 시작되지 않으며 지나친 시각은 건너뜀으로 기록됩니다.",
  startScheduler: "스케줄러 시작하기",
  startingScheduler: "시작 중…",
  schedulerStarted: "스케줄러가 시작되었습니다",
  schedulerStartFailed: "스케줄러를 시작할 수 없습니다",
  schedulerTerminalHint: "수동 설정: 터미널에서 `rubato schedule install`을 실행하세요.",
  emptyTitle: "아직 등록된 예약 작업이 없습니다",
  emptyBody:
    "예약 작업은 정해진 시각에 프로젝트 폴더에서 일반 Rubato 세션을 자동으로 실행합니다. 실행된 세션은 사이드바 스레드에서 확인하고 이어갈 수 있습니다.",
  emptyHint: "일반 대화에서도 “평일 오전 9시마다 이 저장소 의존성 확인해 줘”처럼 바로 등록할 수 있습니다.",
  filteredEmptyTitle: "조건에 맞는 작업이 없습니다",
  filteredEmptyBody: "검색어를 지우거나 상태 필터를 바꾸세요.",
  resetFilters: "필터 초기화하기",
  tabs: {
    all: "전체",
    personal: "개인 예약 작업",
    companion: "컴패니언 예약 작업",
  },
  sections: {
    personal: "개인 예약 작업",
    personalHint: "프로젝트 스레드",
    companion: "컴패니언 예약 작업",
    companionHint: "기존 대화로 전달",
  },
  filters: {
    active: "활성",
    conditional: "조건부",
    inactive: "일시중지·완료",
    all: "모두",
  },
  searchPlaceholder: "이름, 프로젝트, 모델 검색…",
  clearSearch: "검색어 지우기",
  groupMode: {
    grouped: "그룹",
    list: "목록",
  },
  tags: {
    conditional: "조건부",
    recentFailure: "최근 실패",
  },
  inactiveDrawer: (count: number) => `일시중지 · 완료된 작업 ${count}개`,
  drawerShow: "펼치기",
  drawerHide: "접기",
  done: "완료",
  editModelAndSettings: "모델 · 설정 편집하기",
  companionConversation: "컴패니언 대화",
  existingConversation: "기존 대화",
  destinations: {
    session: "새 스레드 시작하기",
    companion: "세뇨에게 보내기",
    conversation: "기존 대화로 보내기",
  },
  kinds: {
    daily: "매일",
    weekdays: "평일",
    weekly: "요일 선택",
    interval: "반복",
    once: "1회",
  },
  fields: {
    action: "실행 방식",
    actionHint: {
      session: "실행할 때마다 사이드바에 새 스레드가 열립니다.",
      companion: "새 스레드를 열지 않고 세뇨 대화로 메시지를 전달합니다.",
      conversation: "새 스레드를 열지 않고 지정한 대화로 메시지를 전달합니다.",
    },
    conversation: "대화 ID",
    conversationPlaceholder: "01a1…",
    message: "메시지",
    messageHint: "예약 시각에 Rubato 예약 메시지로 전달되며, 대상 대화가 자신의 턴에서 답합니다.",
    messagePlaceholder: "저녁 보고 시간입니다. 오늘 끝낸 일과 내일 이어갈 일을 정리해 주세요.",
    name: "이름",
    namePlaceholder: "아침 리서치 요약",
    project: "프로젝트 폴더",
    projectHint: "세션이 이 폴더에서 실행됩니다.",
    chooseProject: "프로젝트 선택",
    otherFolder: "다른 폴더…",
    browse: "찾아보기…",
    folderPlaceholder: "/Users/you/project",
    prompt: "프롬프트",
    promptHint: "세션이 시작될 때 첫 메시지로 전달됩니다.",
    promptPlaceholder: "어제 이후 이 저장소에서 바뀐 내용을 요약해 줘.",
    model: "모델",
    modelHint: "기본값은 실행 시점의 기본 모델을 따릅니다.",
    defaultModel: "기본 모델",
    thinking: "추론 수준",
    defaultThinking: "모델 기본값",
    systemPrompt: "시스템 프롬프트",
    systemPromptHint: "선택 사항입니다. 실행될 때마다 Rubato 기본 시스템 프롬프트 대신 사용됩니다.",
    systemPromptDefault: "Rubato 기본값",
    systemPromptCustom: "직접 입력…",
    systemPromptCustomFallback: "직접 쓴 프롬프트",
    systemPromptLabel: "이름 (선택)",
    systemPromptLabelPlaceholder: "보안 리뷰어",
    systemPromptText: "프롬프트 내용",
    systemPromptTextPlaceholder: "각 실행 세션에 적용할 전체 시스템 프롬프트를 입력하세요.",
    systemPromptMissingWarning:
      "등록된 프롬프트를 찾을 수 없거나 설정 › 프롬프트에서 제거되었습니다. 파일을 복구하거나 다른 프롬프트를 선택하지 않으면 실행이 실패합니다.",
    systemPromptMissingBadge: "파일 없음",
    systemPromptUnregisteredBadge: "등록 해제됨",
    systemPromptLoadError:
      "설정 › 프롬프트에서 등록된 프롬프트를 불러올 수 없습니다. 저장된 선택은 유지되며, Rubato 기본값이나 직접 입력은 그대로 사용할 수 있습니다.",
    schedule: "실행 주기",
    time: "시각",
    days: "요일",
    every: "간격",
    minutes: (n: number) => `${n}분`,
    hours: (n: number) => `${n}시간`,
    window: "허용 시간대",
    windowTo: "~",
    date: "날짜",
    condition: "실행 전 조건",
    conditionHint: "실행 전에 조건을 먼저 확인합니다. 조건이 맞지 않으면 할당량을 쓰지 않고 조용히 건너뜁니다.",
    conditionSummary: "조건 요약",
    conditionSummaryPlaceholder: "열린 PR 3개 이상 또는 24시간 넘은 PR",
    conditionMode: "실행 방식",
    conditionModes: {
      on_change: "상태 바뀔 때만",
      every_match: "맞을 때마다",
    },
    conditionCommand: "확인 명령어",
    conditionCommandHint: "명령이 성공(종료 코드 0)하고 출력이 바뀔 때만 실행합니다.",
    conditionCommandPlaceholder: "gh pr list --label review --json number --jq 'length >= 3'",
    conditionTimeout: "제한 시간 (초)",
    conditionPassOutput: "결과를 프롬프트에 전달",
    conditionTest: "조건 시험하기",
    conditionTesting: "확인 중…",
  },
  conditionFallbackSummary: "실행 전 확인",
  conditionChecked: "확인",
  conditionMatched: "조건 충족",
  conditionUnmet: "조건 미충족",
  conditionUnchanged: "변화 없음",
  conditionError: "확인 오류",
  conditionWouldRun: "실행 예정",
  conditionWouldSkip: "건너뛸 예정",
  conditionShowCommand: "명령 보기",
  conditionHideCommand: "명령 숨기기",
  conditionTestFailed: "조건을 시험할 수 없습니다",
  checkCondition: "조건 시험하기",
  nextRun: "다음 실행",
  noNextRun: "예약 없음",
  off: "꺼짐",
  save: "저장하기",
  create: "작업 만들기",
  cancel: "취소하기",
  back: "예약 작업",
  editTitle: "작업 수정",
  createTitle: "새 작업",
  menu: { edit: "편집하기", runNow: "지금 실행하기", delete: "삭제하기" },
  taskOptions: (name: string) => `${name} 옵션`,
  enabledLabel: (name: string) => `${name} 예약 실행`,
  deleteConfirm: (name: string) =>
    `“${name}” 작업을 삭제할까요? 실행 기록도 함께 지워집니다. 이미 열린 스레드는 사이드바에 그대로 남습니다.`,
  deleted: (name: string) => `${name} 삭제됨`,
  started: (name: string) => `${name} 시작 중`,
  startedBody: "잠시 뒤 사이드바에 새 스레드가 열립니다.",
  sent: (name: string) => `${name} 전송 중`,
  sentBody: (target: string) => `잠시 뒤 ${target} 대화로 전달됩니다.`,
  segno: "세뇨",
  companionNamed: (id: string) => `컴패니언 ${id}`,
  conversation: (id: string) => `대화 ${id.slice(0, 8)}`,
  noSession: "기존 대화로 전달",
  history: "최근 실행 기록",
  historyEmpty: "아직 실행 기록이 없습니다.",
  historyLoading: "실행 기록을 불러오는 중",
  manual: "수동 실행",
  never: "실행 기록 없음",
  status: {
    running: "실행 중",
    success: "성공",
    failed: "실패",
    skipped: "건너뜀",
  },
  openThread: "스레드 열기",
  openConversation: "대화 열기",
  retry: "다시 시도하기",
  runNow: "지금 실행하기",
  threadPending: "이 세션이 아직 사이드바에 표시되지 않았습니다. 잠시 뒤 다시 시도하세요.",
  reasons: {
    sleep: "Mac이 잠자기 상태였습니다",
    "not-running": "실행되지 않음 (Mac 꺼짐 또는 스케줄러 중지)",
    overlap: "이전 실행이 아직 진행 중이었습니다",
    "condition-unmet": "조건 미충족",
    "condition-unchanged": "이전 실행과 조건 결과 동일",
    "condition-error": "조건 확인 실패",
    "cwd-missing": "프로젝트 폴더를 찾을 수 없습니다",
    "engine-unavailable": "Rubato 엔진에 연결할 수 없습니다",
    "start-failed": "세션을 시작할 수 없습니다",
    model: "모델을 사용할 수 없습니다",
    "turn-error": "세션이 오류로 종료되었습니다",
    aborted: "중단됨",
    interrupted: "중간에 끊김",
    "no-target": "전달할 대화가 없습니다",
    "delivery-failed": "대화로 메시지를 전달할 수 없습니다",
    "system-prompt": "시스템 프롬프트를 불러올 수 없습니다",
  },
  errors: {
    name: "작업 이름을 입력하세요.",
    cwd: "프로젝트 폴더를 선택하세요.",
    cwdAbsolute: "프로젝트 폴더의 전체 경로를 입력하세요.",
    prompt: "세션이 수행할 프롬프트를 입력하세요.",
    message: "보낼 메시지를 입력하세요.",
    conversation: "대화 ID를 붙여 넣으세요.",
    systemPromptChoice: "시스템 프롬프트를 선택하세요.",
    systemPromptText: "시스템 프롬프트 내용을 입력하세요.",
    systemPromptLabel: "이름은 200자 이내로 입력하세요.",
    systemPromptTooLong: "시스템 프롬프트는 524,288자 이내로 입력하세요.",
    days: "요일을 하나 이상 선택하세요.",
    time: "시각을 선택하세요.",
    date: "날짜를 선택하세요.",
    window: "종료 시각은 같은 날 시작 시각보다 뒤여야 합니다.",
    conditionCommand: "조건을 확인할 셸 명령어를 입력하세요.",
    conditionSummary: "조건 요약은 160자 이내로 입력하세요.",
    conditionTimeout: "제한 시간은 1~60초 사이로 입력하세요.",
  },
  saveFailed: "작업을 저장할 수 없습니다",
  toggleFailed: "작업 상태를 바꿀 수 없습니다",
  runFailed: "작업을 시작할 수 없습니다",
  deleteFailed: "작업을 삭제할 수 없습니다",
  threadFailed: "스레드를 열 수 없습니다",
};

export function copyFor(lang: ScheduleLang): ScheduleCopy {
  return lang === "ko" ? COPY_KO : COPY;
}

export const SYSTEM_PROMPT_LIMIT = 512 * 1024;
export const SYSTEM_PROMPT_LABEL_LIMIT = 200;

export type SystemPromptMode = "default" | "registered" | "inline";
export type SystemPromptLibraryStatus = "loading" | "ready" | "error";

export interface SystemPromptLibraryEntry {
  readonly id: string;
  readonly label: string;
  readonly source: string;
  readonly missing?: true;
}

export interface SystemPromptDisplay {
  readonly kind: "registered" | "inline";
  readonly label: string;
  readonly source?: string;
  readonly status: "ok" | "missing" | "unregistered";
}

function promptStemFromId(id: string): string {
  const raw = id.startsWith("file:") ? id.slice("file:".length) : id;
  const trimmed = raw.replace(/\/+$/, "");
  const slash = trimmed.lastIndexOf("/");
  const base = slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
  return base.replace(/\.(md|markdown|txt)$/i, "") || id;
}

/** Quiet display metadata for a task's non-default system prompt; null when using Rubato's default. */
export function systemPromptDisplay(
  systemPrompt: TaskSystemPrompt | null | undefined,
  library: readonly SystemPromptLibraryEntry[],
  lang: ScheduleLang = "en",
  libraryState: SystemPromptLibraryStatus | boolean = "ready",
): SystemPromptDisplay | null {
  if (!systemPrompt) return null;
  const copy = copyFor(lang);
  if ("id" in systemPrompt) {
    const entry = library.find((item) => item.id === systemPrompt.id);
    if (entry) {
      return {
        kind: "registered",
        label: entry.label,
        source: entry.source,
        status: entry.missing ? "missing" : "ok",
      };
    }
    const source = systemPrompt.id.startsWith("file:") ? systemPrompt.id.slice("file:".length) : undefined;
    const confirmedLoaded = libraryState === "ready" || libraryState === true;
    return {
      kind: "registered",
      label: promptStemFromId(systemPrompt.id),
      ...(source ? { source } : {}),
      status: confirmedLoaded ? "unregistered" : "ok",
    };
  }
  const label = systemPrompt.label?.trim() || copy.fields.systemPromptCustomFallback;
  return { kind: "inline", label, status: "ok" };
}

export const EVERY_HOURS = [1, 2, 3, 4, 6, 12] as const;
export const EVERY_MINUTES = [5, 10, 15, 30] as const;

export interface IntervalPreset {
  readonly value: string;
  readonly everyMinutes: number | null;
  readonly everyHours: number;
  readonly label: string;
}

export const INTERVAL_PRESETS: readonly IntervalPreset[] = [
  ...EVERY_MINUTES.map((m) => ({
    value: `m:${m}`,
    everyMinutes: m,
    everyHours: 1,
    label: COPY.fields.minutes(m),
  })),
  ...EVERY_HOURS.map((h) => ({
    value: `h:${h}`,
    everyMinutes: null,
    everyHours: h,
    label: COPY.fields.hours(h),
  })),
];

export function intervalPresetLabel(preset: IntervalPreset, lang: ScheduleLang = "en"): string {
  const copy = copyFor(lang);
  return preset.everyMinutes !== null ? copy.fields.minutes(preset.everyMinutes) : copy.fields.hours(preset.everyHours);
}

export function intervalPresetValue(form: Pick<TaskForm, "everyMinutes" | "everyHours">): string {
  return form.everyMinutes !== null ? `m:${form.everyMinutes}` : `h:${form.everyHours}`;
}

export function intervalFromPreset(value: string): { readonly everyMinutes: number | null; readonly everyHours: number } | null {
  const preset = INTERVAL_PRESETS.find((entry) => entry.value === value);
  return preset ? { everyMinutes: preset.everyMinutes, everyHours: preset.everyHours } : null;
}

export const CONDITION_MODES: readonly ConditionMode[] = ["on_change", "every_match"];
export const WEEK: ReadonlyArray<{ day: Weekday; label: string }> = [
  { day: "mon", label: "Mon" },
  { day: "tue", label: "Tue" },
  { day: "wed", label: "Wed" },
  { day: "thu", label: "Thu" },
  { day: "fri", label: "Fri" },
  { day: "sat", label: "Sat" },
  { day: "sun", label: "Sun" },
];
const WEEK_KO: Record<Weekday, string> = {
  mon: "월",
  tue: "화",
  wed: "수",
  thu: "목",
  fri: "금",
  sat: "토",
  sun: "일",
};
export function weekDayLabel(day: Weekday, lang: ScheduleLang = "en"): string {
  if (lang === "ko") return WEEK_KO[day];
  return WEEK.find((entry) => entry.day === day)?.label ?? day;
}
const JS_DAY: readonly Weekday[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MONTH_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const WEEKDAYS_ONLY: readonly Weekday[] = ["mon", "tue", "wed", "thu", "fri"];

/** Where a run goes: a new session (folder, model), or a message into Segno or one conversation. */
export type Destination = "session" | "companion" | "conversation";
export const COMPANION = "companion";

export function destinationOf(sendTo: string | null): Destination {
  return sendTo === null ? "session" : sendTo === COMPANION ? "companion" : "conversation";
}

/** Who a message task reaches, in a few words. */
export function targetLabel(sendTo: string, lang: ScheduleLang = "en"): string {
  const copy = copyFor(lang);
  if (sendTo === COMPANION) return copy.segno;
  if (sendTo.startsWith(`${COMPANION}:`)) return copy.companionNamed(sendTo.slice(COMPANION.length + 1));
  return copy.conversation(sendTo);
}

/** Two-tier automation category: Personal (project thread) vs Companion (existing conversation). */
export function classifyTask(task: Pick<ScheduledTask, "sendTo">): AutomationCategory {
  return task.sendTo ? "companion" : "personal";
}

/** A one-off task that already ran/expired and auto-disabled. */
export function isCompletedOnceTask(task: Pick<ScheduledTask, "enabled" | "schedule" | "lastRun">): boolean {
  return !task.enabled && task.schedule.kind === "once" && task.lastRun !== null;
}

/** Any disabled or completed task. */
export function isInactiveTask(task: Pick<ScheduledTask, "enabled">): boolean {
  return !task.enabled;
}

/** True when the latest run failed or the latest condition check errored. */
export function taskHasRecentFailure(task: Pick<ScheduledTask, "lastRun" | "conditionState">): boolean {
  return task.lastRun?.status === "failed" || Boolean(task.conditionState?.lastError);
}

/** Plain counts for Layer 1 top tabs (All / Personal / Companion). */
export function scopeCounts(tasks: readonly ScheduledTask[]): Record<AutomationScope, number> {
  let personal = 0;
  let companion = 0;
  for (const task of tasks) {
    if (classifyTask(task) === "companion") companion += 1;
    else personal += 1;
  }
  return { all: tasks.length, personal, companion };
}

/** Last path segment of a project folder for group headings. */
export function folderBasename(cwd: string | null): string {
  if (!cwd) return "";
  const trimmed = cwd.replace(/\/+$/, "");
  if (!trimmed) return "/";
  const slash = trimmed.lastIndexOf("/");
  return slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
}

export function matchesSearch(
  task: ScheduledTask,
  query: string,
  options: {
    readonly modelName: string;
    readonly home: string | null;
    readonly lang?: ScheduleLang | undefined;
    readonly systemPromptLabel?: string | null | undefined;
  },
): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const lang = options.lang ?? "en";
  const haystacks = [
    task.name,
    task.cwd ?? "",
    tildePath(task.cwd, options.home),
    folderBasename(task.cwd),
    task.sendTo ?? "",
    task.sendTo ? targetLabel(task.sendTo, lang) : "",
    task.sendTo ? targetLabel(task.sendTo, "en") : "",
    task.model ?? "",
    options.modelName,
    options.systemPromptLabel ?? "",
    task.systemPrompt && "text" in task.systemPrompt ? (task.systemPrompt.label ?? "") : "",
    task.systemPrompt && "id" in task.systemPrompt ? promptStemFromId(task.systemPrompt.id) : "",
    task.condition?.summary ?? "",
  ];
  return haystacks.some((value) => value.toLowerCase().includes(needle));
}

function compareTasks(a: ScheduledTask, b: ScheduledTask): number {
  if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
  if (a.enabled) {
    const aNext = a.nextRunAt ? Date.parse(a.nextRunAt) : Number.POSITIVE_INFINITY;
    const bNext = b.nextRunAt ? Date.parse(b.nextRunAt) : Number.POSITIVE_INFINITY;
    if (aNext !== bNext) return aNext - bNext;
  } else {
    const aLast = a.lastRun?.finishedAt ?? a.lastRun?.startedAt ?? a.lastRun?.scheduledFor ?? "";
    const bLast = b.lastRun?.finishedAt ?? b.lastRun?.startedAt ?? b.lastRun?.scheduledFor ?? "";
    if (aLast !== bLast) return bLast.localeCompare(aLast);
  }
  return a.name.localeCompare(b.name);
}

export interface FilteredTasksResult {
  readonly primary: readonly ScheduledTask[];
  readonly inactive: readonly ScheduledTask[];
}

/**
 * Applies Layer 1 scope tab, Layer 2 status filter, and search query.
 * Under the default "active" filter, active tasks appear in `primary` and disabled/completed
 * tasks matching the scope & search are split into `inactive` for the collapsed bottom bar.
 */
export function filterTasks(
  tasks: readonly ScheduledTask[],
  options: {
    readonly scope: AutomationScope;
    readonly status: AutomationStatusFilter;
    readonly search: string;
    readonly modelNameOf: (slug: string | null) => string;
    readonly systemPromptLabelOf?: ((task: ScheduledTask) => string | null) | undefined;
    readonly home: string | null;
    readonly lang?: ScheduleLang | undefined;
  },
): FilteredTasksResult {
  const scoped = tasks.filter((task) => {
    if (options.scope !== "all" && classifyTask(task) !== options.scope) return false;
    return matchesSearch(task, options.search, {
      modelName: options.modelNameOf(task.model),
      systemPromptLabel: options.systemPromptLabelOf?.(task),
      home: options.home,
      lang: options.lang,
    });
  });

  switch (options.status) {
    case "active": {
      const primary = scoped.filter((task) => task.enabled).toSorted(compareTasks);
      const inactive = scoped.filter((task) => !task.enabled).toSorted(compareTasks);
      return { primary, inactive };
    }
    case "conditional":
      return { primary: scoped.filter((task) => Boolean(task.condition)).toSorted(compareTasks), inactive: [] };
    case "inactive":
      return { primary: scoped.filter((task) => !task.enabled).toSorted(compareTasks), inactive: [] };
    case "all":
      return { primary: scoped.toSorted(compareTasks), inactive: [] };
  }
}

export interface TaskGroup {
  readonly key: string;
  readonly title: string;
  readonly subtitle: string | null;
  readonly category: AutomationCategory;
  readonly tasks: readonly ScheduledTask[];
}

export interface PartitionedGroups {
  readonly personal: readonly TaskGroup[];
  readonly companion: readonly TaskGroup[];
  readonly personalCount: number;
  readonly companionCount: number;
}

/** Splits tasks into Personal vs Companion sections and groups by project folder or destination. */
export function partitionAndGroup(
  tasks: readonly ScheduledTask[],
  options: {
    readonly groupMode: AutomationGroupMode;
    readonly home: string | null;
    readonly projectTitleOf?: ((cwd: string) => string | undefined) | undefined;
    readonly lang?: ScheduleLang | undefined;
  },
): PartitionedGroups {
  const lang = options.lang ?? "en";
  const copy = copyFor(lang);
  const personalTasks = tasks.filter((task) => classifyTask(task) === "personal");
  const companionTasks = tasks.filter((task) => classifyTask(task) === "companion");

  const personal: TaskGroup[] = [];
  if (personalTasks.length > 0) {
    if (options.groupMode === "list") {
      personal.push({
        key: "__personal_flat__",
        title: copy.sections.personal,
        subtitle: null,
        category: "personal",
        tasks: personalTasks,
      });
    } else {
      const map = new Map<string, ScheduledTask[]>();
      for (const task of personalTasks) {
        const key = task.cwd ?? "";
        const bucket = map.get(key) ?? [];
        bucket.push(task);
        map.set(key, bucket);
      }
      for (const [cwd, bucket] of map.entries()) {
        const title = (cwd ? options.projectTitleOf?.(cwd) : undefined) || folderBasename(cwd) || cwd;
        personal.push({
          key: `cwd:${cwd}`,
          title,
          subtitle: cwd ? tildePath(cwd, options.home) : null,
          category: "personal",
          tasks: bucket,
        });
      }
      personal.sort((a, b) => a.title.localeCompare(b.title));
    }
  }

  const companion: TaskGroup[] = [];
  if (companionTasks.length > 0) {
    if (options.groupMode === "list") {
      companion.push({
        key: "__companion_flat__",
        title: copy.sections.companion,
        subtitle: null,
        category: "companion",
        tasks: companionTasks,
      });
    } else {
      const map = new Map<string, ScheduledTask[]>();
      for (const task of companionTasks) {
        const key = task.sendTo ?? COMPANION;
        const bucket = map.get(key) ?? [];
        bucket.push(task);
        map.set(key, bucket);
      }
      for (const [sendTo, bucket] of map.entries()) {
        const isComp = sendTo === COMPANION || sendTo.startsWith(`${COMPANION}:`);
        companion.push({
          key: `sendTo:${sendTo}`,
          title: targetLabel(sendTo, lang),
          subtitle: isComp ? copy.companionConversation : copy.existingConversation,
          category: "companion",
          tasks: bucket,
        });
      }
      companion.sort((a, b) => a.title.localeCompare(b.title));
    }
  }

  return {
    personal,
    companion,
    personalCount: personalTasks.length,
    companionCount: companionTasks.length,
  };
}

export interface TaskForm {
  readonly name: string;
  readonly destination: Destination;
  /** The conversation id when the destination is one conversation. */
  readonly conversation: string;
  readonly cwd: string;
  readonly prompt: string;
  readonly model: string | null;
  readonly thinking: string | null;
  readonly systemPromptMode: SystemPromptMode;
  readonly systemPromptId: string;
  readonly systemPromptLabel: string;
  readonly systemPromptText: string;
  readonly kind: ScheduleKind;
  readonly time: string;
  readonly days: readonly Weekday[];
  readonly everyMinutes: number | null;
  readonly everyHours: number;
  readonly windowOn: boolean;
  readonly windowStart: string;
  readonly windowEnd: string;
  readonly date: string;
  readonly conditionOn: boolean;
  readonly conditionSummary: string;
  readonly conditionCommand: string;
  readonly conditionMode: ConditionMode;
  readonly conditionTimeoutSec: string;
  readonly conditionPassOutput: boolean;
}

export type FormField =
  | "name"
  | "conversation"
  | "cwd"
  | "prompt"
  | "model"
  | "thinking"
  | "systemPrompt"
  | "systemPromptLabel"
  | "systemPromptText"
  | "days"
  | "time"
  | "date"
  | "window"
  | "schedule"
  | "conditionCommand"
  | "conditionSummary"
  | "conditionTimeout";
export type FormErrors = Partial<Record<FormField, string>>;

const pad = (n: number) => String(n).padStart(2, "0");
export const localDate = (date: Date) =>
  `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

export function emptyForm(now: Date, cwd = ""): TaskForm {
  const soon = new Date(now.getTime() + 60 * 60_000);
  return {
    name: "",
    destination: "session",
    conversation: "",
    cwd,
    prompt: "",
    model: null,
    thinking: null,
    systemPromptMode: "default",
    systemPromptId: "",
    systemPromptLabel: "",
    systemPromptText: "",
    kind: "daily",
    time: "09:00",
    days: [JS_DAY[now.getDay()]!],
    everyMinutes: null,
    everyHours: 2,
    windowOn: false,
    windowStart: "09:00",
    windowEnd: "18:00",
    date: localDate(soon),
    conditionOn: false,
    conditionSummary: "",
    conditionCommand: "",
    conditionMode: "on_change",
    conditionTimeoutSec: "15",
    conditionPassOutput: true,
  };
}

/** The form for an existing task; inputs its schedule kind does not use keep their defaults. */
export function formFromTask(task: ScheduledTask, now: Date): TaskForm {
  const sp = task.systemPrompt ?? null;
  const systemPromptFields = sp === null
    ? { systemPromptMode: "default" as const, systemPromptId: "", systemPromptLabel: "", systemPromptText: "" }
    : "id" in sp
      ? { systemPromptMode: "registered" as const, systemPromptId: sp.id, systemPromptLabel: "", systemPromptText: "" }
      : { systemPromptMode: "inline" as const, systemPromptId: "", systemPromptLabel: sp.label ?? "", systemPromptText: sp.text };
  const base: TaskForm = {
    ...emptyForm(now, task.cwd ?? ""),
    name: task.name,
    destination: destinationOf(task.sendTo),
    conversation: task.sendTo !== null && task.sendTo !== COMPANION ? task.sendTo : "",
    prompt: task.prompt,
    model: task.model,
    thinking: task.thinking,
    ...systemPromptFields,
    conditionOn: Boolean(task.condition),
    conditionSummary: task.condition?.summary ?? "",
    conditionCommand: task.condition?.command ?? "",
    conditionMode: task.condition?.mode ?? "on_change",
    conditionTimeoutSec: String(task.condition?.timeoutSec ?? 15),
    conditionPassOutput: task.condition?.passOutput ?? true,
  };
  const schedule = task.schedule;
  switch (schedule.kind) {
    case "daily":
    case "weekdays":
      return { ...base, kind: schedule.kind, time: schedule.time };
    case "weekly":
      return { ...base, kind: "weekly", time: schedule.time, days: [...schedule.days] };
    case "interval":
      return {
        ...base,
        kind: "interval",
        everyMinutes: typeof schedule.everyMinutes === "number" ? schedule.everyMinutes : null,
        everyHours: typeof schedule.everyHours === "number" ? schedule.everyHours : base.everyHours,
        windowOn: Boolean(schedule.window),
        windowStart: schedule.window?.start ?? base.windowStart,
        windowEnd: schedule.window?.end ?? base.windowEnd,
      };
    case "once":
      return { ...base, kind: "once", date: schedule.date, time: schedule.time };
  }
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The schedule the form describes, for the live preview; null while its inputs are incomplete. */
export function scheduleFromForm(form: TaskForm): Schedule | null {
  switch (form.kind) {
    case "daily":
    case "weekdays":
      return TIME.test(form.time) ? { kind: form.kind, time: form.time } : null;
    case "weekly": {
      if (!TIME.test(form.time) || form.days.length === 0) return null;
      const days = WEEK.map((entry) => entry.day).filter((day) => form.days.includes(day));
      return { kind: "weekly", days, time: form.time };
    }
    case "interval":
      if (form.everyMinutes !== null) {
        if (!form.windowOn) return { kind: "interval", everyMinutes: form.everyMinutes };
        if (!TIME.test(form.windowStart) || !TIME.test(form.windowEnd) || form.windowEnd <= form.windowStart)
          return null;
        return {
          kind: "interval",
          everyMinutes: form.everyMinutes,
          window: { start: form.windowStart, end: form.windowEnd },
        };
      }
      if (!form.windowOn) return { kind: "interval", everyHours: form.everyHours };
      if (!TIME.test(form.windowStart) || !TIME.test(form.windowEnd) || form.windowEnd <= form.windowStart)
        return null;
      return {
        kind: "interval",
        everyHours: form.everyHours,
        window: { start: form.windowStart, end: form.windowEnd },
      };
    case "once":
      return DATE.test(form.date) && TIME.test(form.time)
        ? { kind: "once", date: form.date, time: form.time }
        : null;
  }
}

function parseConditionTimeout(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) return 15;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1 || n > 60) return null;
  return n;
}

export function conditionInputFromForm(form: TaskForm): TaskConditionInput | null {
  if (!form.conditionOn) return null;
  const command = form.conditionCommand.trim();
  const timeoutSec = parseConditionTimeout(form.conditionTimeoutSec);
  const summary = form.conditionSummary.trim();
  if (!command || timeoutSec === null || summary.length > 160) return null;
  return {
    command,
    summary: summary || null,
    mode: form.conditionMode,
    timeoutSec,
    passOutput: form.conditionPassOutput,
  };
}

export function systemPromptInputFromForm(form: TaskForm): TaskSystemPromptInput | null {
  if (form.destination !== "session" || form.systemPromptMode === "default") return null;
  if (form.systemPromptMode === "registered") {
    const id = form.systemPromptId.trim();
    return id ? { id } : null;
  }
  if (!form.systemPromptText.trim() || form.systemPromptText.length > SYSTEM_PROMPT_LIMIT) return null;
  const label = form.systemPromptLabel.trim();
  if (label.length > SYSTEM_PROMPT_LABEL_LIMIT) return null;
  return label ? { text: form.systemPromptText, label } : { text: form.systemPromptText };
}

/** What the page can tell before asking the service; the service checks the rest (folder exists, time not past). */
export function validateForm(form: TaskForm, lang: ScheduleLang = "en"): FormErrors {
  const copy = copyFor(lang);
  const errors: FormErrors = {};
  if (!form.name.trim()) errors.name = copy.errors.name;
  if (form.destination === "session") {
    const cwd = form.cwd.trim();
    if (!cwd) errors.cwd = copy.errors.cwd;
    // The project folder belongs to the selected host, not necessarily to the browser's OS.
    else if (!/^(?:\/|[a-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+)/i.test(cwd)) errors.cwd = copy.errors.cwdAbsolute;
    if (form.systemPromptMode === "registered" && !form.systemPromptId.trim()) {
      errors.systemPrompt = copy.errors.systemPromptChoice;
    }
    if (form.systemPromptMode === "inline") {
      if (!form.systemPromptText.trim()) errors.systemPromptText = copy.errors.systemPromptText;
      else if (form.systemPromptText.length > SYSTEM_PROMPT_LIMIT) errors.systemPromptText = copy.errors.systemPromptTooLong;
      if (form.systemPromptLabel.trim().length > SYSTEM_PROMPT_LABEL_LIMIT) {
        errors.systemPromptLabel = copy.errors.systemPromptLabel;
      }
    }
  }
  if (form.destination === "conversation" && !form.conversation.trim()) errors.conversation = copy.errors.conversation;
  if (!form.prompt.trim()) errors.prompt = form.destination === "session" ? copy.errors.prompt : copy.errors.message;
  if (form.kind === "weekly" && form.days.length === 0) errors.days = copy.errors.days;
  if (form.kind !== "interval" && !TIME.test(form.time)) errors.time = copy.errors.time;
  if (form.kind === "once" && !DATE.test(form.date)) errors.date = copy.errors.date;
  if (form.kind === "interval" && form.windowOn && !(form.windowEnd > form.windowStart))
    errors.window = copy.errors.window;
  if (form.conditionOn) {
    if (!form.conditionCommand.trim()) errors.conditionCommand = copy.errors.conditionCommand;
    if (form.conditionSummary.trim().length > 160) errors.conditionSummary = copy.errors.conditionSummary;
    if (parseConditionTimeout(form.conditionTimeoutSec) === null) errors.conditionTimeout = copy.errors.conditionTimeout;
  }
  return errors;
}

/** What goes to the service; null while the form has errors. */
export function inputFromForm(form: TaskForm): TaskInput | null {
  if (Object.keys(validateForm(form)).length > 0) return null;
  const schedule = scheduleFromForm(form);
  if (!schedule) return null;
  const condition = form.conditionOn ? conditionInputFromForm(form) : null;
  if (form.conditionOn && !condition) return null;
  if (form.destination !== "session") {
    // A message task has no folder or model: the store refuses them, so they go as empty.
    return {
      name: form.name.trim(),
      sendTo: form.destination === "companion" ? COMPANION : form.conversation.trim(),
      cwd: null,
      prompt: form.prompt.trim(),
      model: null,
      thinking: null,
      systemPrompt: null,
      schedule,
      condition,
    };
  }
  return {
    name: form.name.trim(),
    sendTo: null,
    cwd: form.cwd.trim(),
    prompt: form.prompt.trim(),
    model: form.model,
    thinking: form.model ? form.thinking : null,
    systemPrompt: systemPromptInputFromForm(form),
    schedule,
    condition,
  };
}

/** The service names fields like `schedule.time`; the form shows them under its own inputs. */
export function formFieldOf(field: string | undefined): FormField | null {
  if (!field) return null;
  if (field === "systemPrompt" || field === "systemPrompt.id") return "systemPrompt";
  if (field === "systemPrompt.text") return "systemPromptText";
  if (field === "systemPrompt.label") return "systemPromptLabel";
  if (field === "condition" || field === "condition.command" || field === "condition.mode" || field === "condition.passOutput") {
    return "conditionCommand";
  }
  if (field === "condition.summary") return "conditionSummary";
  if (field === "condition.timeoutSec") return "conditionTimeout";
  const leaf = field.startsWith("schedule.") ? field.slice("schedule.".length) : field;
  switch (leaf) {
    case "sendTo":
      return "conversation";
    case "name":
    case "cwd":
    case "prompt":
    case "model":
    case "thinking":
    case "days":
    case "time":
    case "date":
    case "window":
    case "schedule":
      return leaf;
    case "everyHours":
    case "everyMinutes":
      return "schedule";
    default:
      return null;
  }
}

// ── Run history ─────────────────────────────────────────────────────────────

/** Why a run was skipped or failed, in the words of what the scheduler observed. */
export function reasonLabel(run: ScheduleRun, lang: ScheduleLang = "en"): string | null {
  if (!run.reason) return null;
  const copy = copyFor(lang);
  return copy.reasons[run.reason] ?? run.reason;
}

export function isQuietConditionSkip(run: ScheduleRun): boolean {
  return run.status === "skipped" && (run.reason === "condition-unmet" || run.reason === "condition-unchanged");
}

export function runBadgeVariant(run: ScheduleRun): BadgeVariant {
  return isQuietConditionSkip(run) ? "secondary" : STATUS_BADGE[run.status];
}

/**
 * What a history row offers. A thread only when a session exists — a run that
 * failed before starting one has nothing to open. A rerun after a failure or skip.
 */
export function runActions(run: ScheduleRun): { openThread: boolean; rerun: "retry" | "run-now" | null } {
  const openThread = run.sessionId !== null && run.status !== "skipped";
  const rerun = run.status === "failed"
    ? "retry"
    : run.status === "skipped" && !isQuietConditionSkip(run)
      ? "run-now"
      : null;
  return { openThread, rerun };
}

export interface ConditionStatusSummary {
  readonly label: string;
  readonly tone: "muted" | "success" | "error";
}

/** Quiet last-check status line for conditional tasks. */
export function conditionStatusText(
  state: ConditionState | null | undefined,
  now: Date,
  lang: ScheduleLang = "en",
): ConditionStatusSummary | null {
  if (!state?.lastCheckedAt) return null;
  const copy = copyFor(lang);
  const when = whenLabel(state.lastCheckedAt, now, lang);
  if (state.lastError) {
    return { label: `${copy.conditionChecked} ${when} · ${copy.conditionError}`, tone: "error" };
  }
  if (state.lastMatched) {
    return { label: `${copy.conditionChecked} ${when} · ${copy.conditionMatched}`, tone: "success" };
  }
  const suffix = state.unmetCount > 1 ? ` ×${state.unmetCount}` : "";
  return { label: `${copy.conditionChecked} ${when} · ${copy.conditionUnmet}${suffix}`, tone: "muted" };
}

export function durationLabel(run: ScheduleRun, nowMs: number, lang: ScheduleLang = "en"): string | null {
  if (!run.startedAt) return null;
  const start = Date.parse(run.startedAt);
  const end = run.finishedAt ? Date.parse(run.finishedAt) : run.status === "running" ? nowMs : Number.NaN;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  const seconds = Math.round((end - start) / 1000);
  if (seconds < 60) return lang === "ko" ? `${seconds}초` : `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return lang === "ko" ? `${minutes}분 ${seconds % 60}초` : `${minutes}m ${seconds % 60}s`;
  return lang === "ko" ? `${Math.floor(minutes / 60)}시간 ${minutes % 60}분` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

const timeFormat = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
const dayFormat = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric" });

/** Formats a local HH:MM string or Date into "9:00 AM" (en) or "오전 9:00" (ko). */
export function formatClockLocalized(value: string | Date, lang: ScheduleLang = "en"): string {
  let hour: number;
  let minute: number;
  if (value instanceof Date) {
    hour = value.getHours();
    minute = value.getMinutes();
  } else {
    const [h = "0", m = "0"] = value.split(":");
    hour = Number(h);
    minute = Number(m);
  }
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  const mm = String(minute).padStart(2, "0");
  if (lang === "ko") {
    return `${hour < 12 ? "오전" : "오후"} ${h12}:${mm}`;
  }
  return `${h12}:${mm} ${hour < 12 ? "AM" : "PM"}`;
}

function formatMonthDay(date: Date, now: Date, lang: ScheduleLang): string {
  const sameYear = date.getFullYear() === now.getFullYear();
  if (lang === "ko") {
    const base = `${date.getMonth() + 1}월 ${date.getDate()}일`;
    return sameYear ? base : `${date.getFullYear()}년 ${base}`;
  }
  const base = `${MONTH_EN[date.getMonth()]} ${date.getDate()}`;
  return sameYear ? base : `${base}, ${date.getFullYear()}`;
}

function formatDayWithWeekday(date: Date, now: Date, lang: ScheduleLang): string {
  const weekday = JS_DAY[date.getDay()]!;
  if (lang === "ko") {
    return `${formatMonthDay(date, now, "ko")}(${WEEK_KO[weekday]})`;
  }
  if (date.getFullYear() === now.getFullYear()) return dayFormat.format(date);
  return `${weekDayLabel(weekday, "en")}, ${formatMonthDay(date, now, "en")}`;
}

/** Localized schedule sentence so Korean never mixes English like "Every day at 1:00 AM". */
export function formatScheduleSummary(schedule: Schedule, now: Date, lang: ScheduleLang = "en"): string {
  if (lang === "ko") {
    switch (schedule.kind) {
      case "daily":
        return `매일 ${formatClockLocalized(schedule.time, "ko")}`;
      case "weekdays":
        return `평일(월–금) ${formatClockLocalized(schedule.time, "ko")}`;
      case "weekly": {
        const days = schedule.days;
        if (days.length === 7) return `매일 ${formatClockLocalized(schedule.time, "ko")}`;
        if (days.length === 5 && WEEKDAYS_ONLY.every((day) => days.includes(day))) {
          return `평일(월–금) ${formatClockLocalized(schedule.time, "ko")}`;
        }
        return `매주 ${days.map((day) => WEEK_KO[day]).join("·")} ${formatClockLocalized(schedule.time, "ko")}`;
      }
      case "interval": {
        const every = typeof schedule.everyMinutes === "number"
          ? `${schedule.everyMinutes}분마다`
          : `${schedule.everyHours}시간마다`;
        return schedule.window ? `${every} (${schedule.window.start}–${schedule.window.end})` : every;
      }
      case "once": {
        const [y = 0, mo = 1, d = 1] = schedule.date.split("-").map(Number);
        const at = new Date(y, mo - 1, d);
        return `${formatMonthDay(at, now, "ko")} ${formatClockLocalized(schedule.time, "ko")} (1회)`;
      }
    }
  }
  switch (schedule.kind) {
    case "daily":
      return `Every day at ${formatClockLocalized(schedule.time, "en")}`;
    case "weekdays":
      return `Weekdays (Mon–Fri) at ${formatClockLocalized(schedule.time, "en")}`;
    case "weekly": {
      const days = schedule.days;
      const label = days.length === 7
        ? "day"
        : days.length === 5 && WEEKDAYS_ONLY.every((day) => days.includes(day))
          ? "Mon–Fri"
          : days.map((day) => weekDayLabel(day, "en")).join(", ");
      return `Every ${label} at ${formatClockLocalized(schedule.time, "en")}`;
    }
    case "interval": {
      const every = typeof schedule.everyMinutes === "number"
        ? `Every ${schedule.everyMinutes} minutes`
        : schedule.everyHours === 1
          ? "Every hour"
          : `Every ${schedule.everyHours} hours`;
      return schedule.window ? `${every} (${schedule.window.start}–${schedule.window.end})` : every;
    }
    case "once": {
      const [y = 0, mo = 1, d = 1] = schedule.date.split("-").map(Number);
      const at = new Date(y, mo - 1, d);
      return `Once on ${formatMonthDay(at, now, "en")} at ${formatClockLocalized(schedule.time, "en")}`;
    }
  }
}

/** Localized next-run label from an ISO timestamp (eliminates "내일 at 1:00 AM" leaks). */
export function formatNextRunLocalized(iso: string | null | undefined, now: Date, lang: ScheduleLang = "en"): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const dayIndex = (value: Date) =>
    Date.UTC(value.getFullYear(), value.getMonth(), value.getDate()) / 86_400_000;
  const delta = dayIndex(date) - dayIndex(now);
  const clock = formatClockLocalized(date, lang);
  if (lang === "ko") {
    if (delta === 0) return `오늘 ${clock}`;
    if (delta === 1) return `내일 ${clock}`;
    return `${formatDayWithWeekday(date, now, "ko")} ${clock}`;
  }
  if (delta === 0) return `Today at ${clock}`;
  if (delta === 1) return `Tomorrow at ${clock}`;
  return `${formatDayWithWeekday(date, now, "en")} at ${clock}`;
}

/** Concise right-side status text for a task row (next run, Off, or Done). */
export function taskNextLabel(
  task: Pick<ScheduledTask, "enabled" | "schedule" | "nextRunAt" | "lastRun">,
  now: Date,
  lang: ScheduleLang = "en",
): { readonly text: string; readonly tone: "active" | "muted" } {
  const copy = copyFor(lang);
  if (!task.enabled) {
    return { text: isCompletedOnceTask(task) ? copy.done : copy.off, tone: "muted" };
  }
  const next = formatNextRunLocalized(task.nextRunAt, now, lang);
  return { text: next ?? copy.noNextRun, tone: next ? "active" : "muted" };
}

/** Compact inline summary of a task's latest run for Line 2 of a collapsed row. */
export function lastRunCompactLabel(
  run: ScheduleRun | null,
  now: Date,
  lang: ScheduleLang = "en",
  inactive = false,
): { readonly text: string; readonly tone: "running" | "success" | "failed" | "skipped" | "muted" } {
  const copy = copyFor(lang);
  if (!run) return { text: copy.never, tone: "muted" };
  const when = runTimeLabel(run, now, lang);
  if (run.status === "running") {
    return { text: `${copy.status.running} · ${when}`, tone: "running" };
  }
  if (isQuietConditionSkip(run)) {
    const reason = reasonLabel(run, lang) ?? copy.status.skipped;
    const count = run.skipCount > 1 ? ` ×${run.skipCount}` : "";
    return { text: `${reason}${count} · ${when}`, tone: "muted" };
  }
  const status = statusLabel(run, lang);
  if (inactive) {
    return { text: `${status} · ${when}`, tone: "muted" };
  }
  return { text: `${status} · ${when}`, tone: run.status };
}

/** When a past run happened: “Today 9:00 AM”, “Yesterday 9:00 AM”, “Wed, Sep 24 9:00 AM”. */
export function whenLabel(iso: string | null | undefined, now: Date, lang: ScheduleLang = "en"): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const days = Math.round(
    (new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime() -
      new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) /
      86_400_000,
  );
  const time = lang === "ko" ? formatClockLocalized(date, "ko") : timeFormat.format(date);
  if (lang === "ko") {
    if (days === 0) return `오늘 ${time}`;
    if (days === -1) return `어제 ${time}`;
    if (days === 1) return `내일 ${time}`;
    return `${formatDayWithWeekday(date, now, "ko")} ${time}`;
  }
  if (days === 0) return `Today ${time}`;
  if (days === -1) return `Yesterday ${time}`;
  if (days === 1) return `Tomorrow ${time}`;
  return `${dayFormat.format(date)} ${time}`;
}

/** The row's time: its slot, a folded skip's span, or the start of a manual run. */
export function runTimeLabel(run: ScheduleRun, now: Date, lang: ScheduleLang = "en"): string {
  if (run.status === "skipped" && run.skipCount > 1 && run.scheduledFor && run.lastScheduledFor) {
    const from = new Date(run.scheduledFor);
    const to = new Date(run.lastScheduledFor);
    return from.toDateString() === to.toDateString()
      ? `${whenLabel(run.scheduledFor, now, lang)}–${lang === "ko" ? formatClockLocalized(to, "ko") : timeFormat.format(to)}`
      : `${whenLabel(run.scheduledFor, now, lang)} – ${whenLabel(run.lastScheduledFor, now, lang)}`;
  }
  return whenLabel(run.scheduledFor ?? run.startedAt, now, lang);
}

/** “Skipped”, or “Skipped ×4” for a row that folds several missed times. */
export function statusLabel(run: ScheduleRun, lang: ScheduleLang = "en"): string {
  const label = copyFor(lang).status[run.status];
  return run.status === "skipped" && run.skipCount > 1 ? `${label} ×${run.skipCount}` : label;
}

export type BadgeVariant = "info" | "success" | "error" | "warning" | "secondary";
export const STATUS_BADGE: Record<RunStatus, BadgeVariant> = {
  running: "info",
  success: "success",
  failed: "error",
  skipped: "warning",
};

/** Tilde form of a folder under the home folder. */
export function tildePath(value: string | null, home: string | null): string {
  if (value === null) return "";
  return home && (value === home || value.startsWith(`${home}/`)) ? `~${value.slice(home.length)}` : value;
}

export interface RubatoModel {
  readonly slug: string;
  readonly name: string;
  readonly reasoning: ReadonlyArray<{ readonly id: string; readonly label: string }>;
}

/** Preserve Rubato's catalog, then offer agy's own catalog once per eligible login. */
export function scheduleModels(providers: readonly ServerProvider[], instances: ServerSettings["providerInstances"] | undefined): readonly RubatoModel[] {
  const choice = (model: ServerProvider["models"][number]) => {
    const descriptor = model.capabilities?.optionDescriptors?.find(
      (entry) => entry.id === "reasoningEffort" && entry.type === "select",
    );
    return {
      slug: model.slug,
      name: model.name,
      reasoning: descriptor && descriptor.type === "select" ? descriptor.options : [],
    };
  };
  const rubato = (providers.find((provider) => provider.driver === "rubato-pi")?.models ?? []).map(choice);
  const accounts = companionModelAccounts(providers, instances);
  return [...rubato, ...accounts.flatMap((account) => {
    const provider = providers.find((item) => item.instanceId === account.instanceId)!;
    const isolated = isIsolatedAgy(instances?.[provider.instanceId]?.environment);
    return provider.models.filter((model) => /^(?:gemini-(?:(?:[4-9]|[1-9]\d+)(?:[.-]|$)|helium(?:[.-]|$))|claude-(?:opus|sonnet)-5-5(?:-(?:minimal|low|medium|high|xhigh|max))?$)/i.test(model.slug)).map((model) => ({
      ...choice(model),
      slug: `rubato-agy-${isolated ? "profile" : "cli"}/${provider.instanceId}/${model.slug}`,
      name: `${account.label} · ${model.name}`,
    }));
  })];
}
