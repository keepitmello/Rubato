import { agendaTime } from "@t3tools/shared/rubatoAgenda";
import type { ServerProvider, ServerSettings } from "@t3tools/contracts";
import { agyChoiceName, companionModelAccounts, scheduledAgyModelSlug } from "@t3tools/shared/rubatoCompanionModelChoice";

import type {
  ConditionState,
  Destination,
  RunStatus,
  Schedule,
  ScheduledTask,
  ScheduleKind,
  SchedulePreview,
  ScheduleLang,
  ScheduleModelChoice,
  ScheduleRun,
  ScheduleScope,
  ScheduleStatusFilter,
  SchedulerState,
  StatusTone,
  TaskCondition,
  TaskForm,
  TaskFormErrors,
  TaskInput,
  TaskList,
  Weekday,
} from "./scheduleTypes";

export const COMPANION_TARGET = "companion";

export const WEEKDAYS: readonly Weekday[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
export const WEEKDAYS_ONLY: readonly Weekday[] = ["mon", "tue", "wed", "thu", "fri"];
export const EVERY_MINUTES = [5, 10, 15, 30] as const;
export const EVERY_HOURS = [1, 2, 3, 4, 6, 12] as const;

export interface IntervalPreset {
  readonly value: string;
  readonly everyMinutes: number | null;
  readonly everyHours: number;
}

export const INTERVAL_PRESETS: readonly IntervalPreset[] = [
  ...EVERY_MINUTES.map((minutes) => ({ value: `m:${minutes}`, everyMinutes: minutes, everyHours: 1 })),
  ...EVERY_HOURS.map((hours) => ({ value: `h:${hours}`, everyMinutes: null, everyHours: hours })),
];

const SCHEDULE_KINDS: ReadonlySet<string> = new Set(["daily", "weekdays", "weekly", "interval", "once"]);
const WEEKDAY_SET: ReadonlySet<string> = new Set(WEEKDAYS);
const RUN_STATUS_SET: ReadonlySet<string> = new Set(["running", "success", "failed", "skipped"]);
const CONDITION_MODE_SET: ReadonlySet<string> = new Set(["on_change", "every_match"]);

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

export const COPY = {
  title: "Scheduled tasks",
  newTask: "New task",
  editTask: "Edit task",
  refresh: "Refresh",
  save: "Save",
  create: "Create task",
  cancel: "Cancel",
  close: "Close",
  delete: "Delete",
  deleting: "Deleting…",
  edit: "Edit",
  runNow: "Run now",
  retry: "Retry",
  loading: "Loading scheduled tasks…",
  loadFailed: "Could not load scheduled tasks",
  noComputerTitle: "No computer connected",
  noComputerDetail: "Connect a paired machine to view and manage Rubato scheduled tasks.",
  emptyTitle: "No scheduled tasks",
  emptyDetail: "Create a task to start a Rubato session or send a companion message on a schedule.",
  filteredEmptyTitle: "No matching tasks",
  filteredEmptyDetail: "Try clearing the search or switching the filter.",
  resetFilters: "Reset filters",
  searchPlaceholder: "Search tasks…",
  clearSearch: "Clear search",
  schedulerOffTitle: "Scheduler is not running",
  schedulerOffDetail: "Tasks will not run until the Rubato scheduler starts on this machine.",
  startScheduler: "Start scheduler",
  startingScheduler: "Starting…",
  schedulerStarted: "Scheduler started",
  schedulerStartFailed: "Could not start the scheduler",
  filters: {
    active: "Active",
    inactive: "Paused",
    all: "All",
  } satisfies Record<ScheduleStatusFilter, string>,
  sections: {
    personal: "Personal",
    companion: "Companion",
    details: "Details",
    actions: "Actions",
    history: "Run history",
    basics: "Basics",
    schedule: "Schedule",
    model: "Model",
    condition: "Pre-run condition",
  },
  fields: {
    name: "Name",
    namePlaceholder: "Morning research digest",
    destination: "Action",
    project: "Project folder",
    folderPlaceholder: "/Users/you/project",
    manualFolder: "Custom folder path",
    conversation: "Conversation ID",
    conversationPlaceholder: "01a1…",
    prompt: "Prompt",
    promptPlaceholder: "Summarize what changed in this repo since yesterday.",
    message: "Message",
    messagePlaceholder: "Time for the daily summary.",
    model: "Model",
    defaultModel: "Default model",
    kind: "Repeat",
    time: "Time (24h)",
    timePlaceholder: "09:00",
    days: "Days",
    date: "Date",
    datePlaceholder: "2026-12-26",
    every: "Every",
    window: "Only between hours",
    windowStart: "Start",
    windowEnd: "End",
    enabled: "Enabled",
    nextRun: "Next run",
    noNextRun: "Not scheduled",
    lastRun: "Last run",
    never: "Never run",
    scheduleSummary: "Schedule",
    keepCondition: "Keep existing condition",
    conditionHint: "Edit shell condition commands on desktop.",
  },
  destinations: {
    session: "New session",
    companion: "Segno",
    conversation: "Conversation",
  } satisfies Record<Destination, string>,
  kinds: {
    daily: "Every day",
    weekdays: "Weekdays",
    weekly: "Weekly",
    interval: "Repeat",
    once: "Once",
  } satisfies Record<ScheduleKind, string>,
  status: {
    running: "Running",
    success: "Succeeded",
    failed: "Failed",
    skipped: "Skipped",
  } satisfies Record<RunStatus, string>,
  tags: {
    conditional: "Conditional",
    off: "Paused",
    manual: "Manual",
  },
  historyLoading: "Loading runs…",
  historyEmpty: "No runs yet.",
  historyFailed: "Could not load run history.",
  startedToast: (name: string) => `Started ${name}`,
  sentToast: (name: string) => `Sending ${name}`,
  deleteConfirmTitle: (name: string) => `Delete “${name}”?`,
  deleteConfirmBody: "Its run history will be removed. Sessions already started stay in your list.",
  saveFailed: "Could not save the task",
  toggleFailed: "Could not update the task",
  runFailed: "Could not run the task",
  deleteFailed: "Could not delete the task",
  minutes: (n: number) => `${n} min`,
  hours: (n: number) => (n === 1 ? "1 hour" : `${n} hours`),
  segno: "Segno",
  companionNamed: (id: string) => `Companion ${id}`,
  conversationLabel: (_id: string) => "Existing conversation",
  weekdaysShort: {
    mon: "Mon",
    tue: "Tue",
    wed: "Wed",
    thu: "Thu",
    fri: "Fri",
    sat: "Sat",
    sun: "Sun",
  } satisfies Record<Weekday, string>,
  reasons: {
    sleep: "The device was asleep",
    "not-running": "Scheduler was not running",
    overlap: "Previous run was still going",
    "condition-unmet": "Condition not met",
    "condition-unchanged": "Condition unchanged",
    "condition-error": "Condition check failed",
    "cwd-missing": "Project folder is missing",
    "engine-unavailable": "Rubato engine unavailable",
    "start-failed": "Session could not start",
    model: "Model unavailable",
    "turn-error": "Session ended with an error",
    aborted: "Stopped",
    interrupted: "Interrupted",
    "no-target": "No conversation target",
    "delivery-failed": "Message delivery failed",
  } as Readonly<Record<string, string>>,
  errors: {
    name: "Enter a task name.",
    cwd: "Choose a project folder.",
    cwdAbsolute: "Enter the full path to the project folder.",
    prompt: "Enter a prompt for the session.",
    message: "Enter a message to send.",
    conversation: "Enter the conversation ID.",
    days: "Pick at least one day.",
    time: "Use HH:mm format (00:00–23:59).",
    date: "Use YYYY-MM-DD format.",
    window: "End time must be after start time.",
  },
};

type WidenCopy<T> = T extends string
  ? string
  : T extends (...args: infer A) => infer R
    ? (...args: A) => R
    : T extends Record<string, unknown>
      ? { readonly [K in keyof T]: WidenCopy<T[K]> }
      : T;

export type ScheduleCopy = WidenCopy<typeof COPY>;

export const COPY_KO: ScheduleCopy = {
  title: "예약 작업",
  newTask: "새 작업",
  editTask: "작업 수정",
  refresh: "새로고침",
  save: "저장하기",
  create: "만들기",
  cancel: "취소하기",
  close: "닫기",
  delete: "삭제하기",
  deleting: "삭제 중…",
  edit: "수정하기",
  runNow: "지금 실행하기",
  retry: "다시 시도하기",
  loading: "예약 작업을 불러오는 중…",
  loadFailed: "예약 작업을 불러올 수 없습니다",
  noComputerTitle: "연결된 컴퓨터가 없습니다",
  noComputerDetail: "예약 작업을 보고 관리하려면 페어링된 기기를 연결하세요.",
  emptyTitle: "예약 작업이 없습니다",
  emptyDetail: "정해진 시각에 새 Rubato 세션을 시작하거나 컴패니언에게 메시지를 보낼 수 있습니다.",
  filteredEmptyTitle: "조건에 맞는 작업이 없습니다",
  filteredEmptyDetail: "검색어를 지우거나 필터를 바꿔 보세요.",
  resetFilters: "필터 초기화하기",
  searchPlaceholder: "작업 검색…",
  clearSearch: "검색어 지우기",
  schedulerOffTitle: "스케줄러가 실행 중이 아닙니다",
  schedulerOffDetail: "이 기기에서 Rubato 스케줄러를 시작할 때까지 예약 작업이 실행되지 않습니다.",
  startScheduler: "스케줄러 시작하기",
  startingScheduler: "시작 중…",
  schedulerStarted: "스케줄러를 시작했습니다",
  schedulerStartFailed: "스케줄러를 시작할 수 없습니다",
  filters: {
    active: "활성",
    inactive: "일시중지",
    all: "전체",
  },
  sections: {
    personal: "개인",
    companion: "컴패니언",
    details: "세부 정보",
    actions: "동작",
    history: "실행 기록",
    basics: "기본",
    schedule: "주기",
    model: "모델",
    condition: "실행 전 조건",
  },
  fields: {
    name: "이름",
    namePlaceholder: "아침 리서치 요약",
    destination: "실행 방식",
    project: "프로젝트 폴더",
    folderPlaceholder: "/Users/you/project",
    manualFolder: "폴더 경로 직접 입력",
    conversation: "대화 ID",
    conversationPlaceholder: "01a1…",
    prompt: "프롬프트",
    promptPlaceholder: "어제 이후 바뀐 내용을 요약해 주세요.",
    message: "메시지",
    messagePlaceholder: "오늘 하루 정리 시간입니다.",
    model: "모델",
    defaultModel: "기본 모델",
    kind: "반복",
    time: "시각 (24시간)",
    timePlaceholder: "09:00",
    days: "요일",
    date: "날짜",
    datePlaceholder: "2026-12-26",
    every: "간격",
    window: "허용 시간대",
    windowStart: "시작",
    windowEnd: "종료",
    enabled: "사용",
    nextRun: "다음 실행",
    noNextRun: "예약 없음",
    lastRun: "마지막 실행",
    never: "실행 기록 없음",
    scheduleSummary: "실행 주기",
    keepCondition: "기존 조건 유지",
    conditionHint: "실행 전 조건 명령어는 데스크톱에서 수정하세요.",
  },
  destinations: {
    session: "새 세션",
    companion: "세뇨",
    conversation: "기존 대화",
  },
  kinds: {
    daily: "매일",
    weekdays: "평일",
    weekly: "요일 선택",
    interval: "반복",
    once: "1회",
  },
  status: {
    running: "실행 중",
    success: "성공",
    failed: "실패",
    skipped: "건너뜀",
  },
  tags: {
    conditional: "조건부",
    off: "일시중지",
    manual: "수동",
  },
  historyLoading: "실행 기록을 불러오는 중…",
  historyEmpty: "아직 실행 기록이 없습니다.",
  historyFailed: "실행 기록을 불러올 수 없습니다.",
  startedToast: (name: string) => `${name} 시작 중`,
  sentToast: (name: string) => `${name} 전송 중`,
  deleteConfirmTitle: (name: string) => `“${name}” 작업을 삭제할까요?`,
  deleteConfirmBody: "실행 기록도 함께 삭제됩니다. 이미 시작한 세션은 그대로 남습니다.",
  saveFailed: "작업을 저장할 수 없습니다",
  toggleFailed: "작업 상태를 바꿀 수 없습니다",
  runFailed: "작업을 실행할 수 없습니다",
  deleteFailed: "작업을 삭제할 수 없습니다",
  minutes: (n: number) => `${n}분`,
  hours: (n: number) => `${n}시간`,
  segno: "세뇨",
  companionNamed: (id: string) => `컴패니언 ${id}`,
  conversationLabel: (_id: string) => "기존 대화",
  weekdaysShort: {
    mon: "월",
    tue: "화",
    wed: "수",
    thu: "목",
    fri: "금",
    sat: "토",
    sun: "일",
  },
  reasons: {
    sleep: "기기가 잠자기 상태였습니다",
    "not-running": "스케줄러가 실행 중이 아니었습니다",
    overlap: "이전 실행이 아직 진행 중이었습니다",
    "condition-unmet": "조건 미충족",
    "condition-unchanged": "이전과 조건 결과 동일",
    "condition-error": "조건 확인 실패",
    "cwd-missing": "프로젝트 폴더를 찾을 수 없습니다",
    "engine-unavailable": "Rubato 엔진에 연결할 수 없습니다",
    "start-failed": "세션을 시작할 수 없습니다",
    model: "모델을 사용할 수 없습니다",
    "turn-error": "세션이 오류로 종료되었습니다",
    aborted: "중단됨",
    interrupted: "중간에 끊김",
    "no-target": "전달할 대화가 없습니다",
    "delivery-failed": "메시지를 전달할 수 없습니다",
  },
  errors: {
    name: "작업 이름을 입력하세요.",
    cwd: "프로젝트 폴더를 선택하세요.",
    cwdAbsolute: "프로젝트 폴더의 전체 경로를 입력하세요.",
    prompt: "프롬프트를 입력하세요.",
    message: "보낼 메시지를 입력하세요.",
    conversation: "대화 ID를 입력하세요.",
    days: "요일을 하나 이상 선택하세요.",
    time: "HH:mm 형식으로 입력하세요 (00:00–23:59).",
    date: "YYYY-MM-DD 형식으로 입력하세요.",
    window: "종료 시각은 시작 시각보다 뒤여야 합니다.",
  },
};

export function copyFor(lang: ScheduleLang): ScheduleCopy {
  return lang === "ko" ? COPY_KO : COPY;
}

export function destinationOf(sendTo: string | null): Destination {
  if (sendTo === null) return "session";
  if (sendTo === COMPANION_TARGET) return "companion";
  return "conversation";
}

export function classifyTask(task: Pick<ScheduledTask, "sendTo">): "personal" | "companion" {
  return task.sendTo ? "companion" : "personal";
}

export function targetLabel(sendTo: string, lang: ScheduleLang = "en"): string {
  const copy = copyFor(lang);
  if (sendTo === COMPANION_TARGET) return copy.segno;
  if (sendTo.startsWith(`${COMPANION_TARGET}:`)) return copy.companionNamed(sendTo.slice(COMPANION_TARGET.length + 1));
  return copy.conversationLabel(sendTo);
}

export function folderBasename(cwd: string | null): string {
  if (!cwd) return "";
  const trimmed = cwd.replace(/\/+$/, "");
  if (!trimmed) return "/";
  const slash = trimmed.lastIndexOf("/");
  return slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
}

export function tildePath(cwd: string | null, home: string | null): string {
  if (!cwd) return "";
  if (home && cwd === home) return "~";
  if (home && cwd.startsWith(`${home}/`)) return `~${cwd.slice(home.length)}`;
  return cwd;
}

export function isQuietConditionSkip(run: Pick<ScheduleRun, "status" | "reason"> | null): boolean {
  return run !== null && run.status === "skipped" && (run.reason === "condition-unmet" || run.reason === "condition-unchanged");
}

export function runStatusTone(run: Pick<ScheduleRun, "status" | "reason">): StatusTone {
  if (isQuietConditionSkip(run)) return "neutral";
  switch (run.status) {
    case "running":
      return "info";
    case "success":
      return "success";
    case "failed":
      return "danger";
    case "skipped":
      return "neutral";
  }
}

export function reasonLabel(reason: string | null, lang: ScheduleLang = "en"): string | null {
  if (!reason) return null;
  return copyFor(lang).reasons[reason] ?? null;
}

export function intervalPresetValue(form: Pick<TaskForm, "everyMinutes" | "everyHours">): string {
  return form.everyMinutes !== null ? `m:${form.everyMinutes}` : `h:${form.everyHours}`;
}

export function intervalFromPreset(
  value: string,
): { readonly everyMinutes: number | null; readonly everyHours: number } | null {
  const preset = INTERVAL_PRESETS.find((entry) => entry.value === value);
  return preset ? { everyMinutes: preset.everyMinutes, everyHours: preset.everyHours } : null;
}

export function intervalPresetLabel(preset: IntervalPreset, lang: ScheduleLang = "en"): string {
  const copy = copyFor(lang);
  return preset.everyMinutes !== null ? copy.minutes(preset.everyMinutes) : copy.hours(preset.everyHours);
}

export function formatTimeDisplay(hhmm: string, lang: ScheduleLang = "en"): string {
  const match = TIME_RE.exec(hhmm);
  if (!match) return hhmm;
  const hour = Number(match[1]);
  const minute = match[2]!;
  if (lang === "ko") {
    const period = hour < 12 ? "오전" : "오후";
    const h12 = hour % 12 === 0 ? 12 : hour % 12;
    return minute === "00" ? `${period} ${h12}시` : `${period} ${h12}:${minute}`;
  }
  const period = hour < 12 ? "AM" : "PM";
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${h12}:${minute} ${period}`;
}

export function formatScheduleSummary(schedule: Schedule, lang: ScheduleLang = "en"): string {
  const copy = copyFor(lang);
  switch (schedule.kind) {
    case "daily": {
      const time = formatTimeDisplay(schedule.time, lang);
      return lang === "ko" ? `매일 ${time}` : `Every day at ${time}`;
    }
    case "weekdays": {
      const time = formatTimeDisplay(schedule.time, lang);
      return lang === "ko" ? `평일 ${time}` : `Weekdays at ${time}`;
    }
    case "weekly": {
      const days = schedule.days.map((day) => copy.weekdaysShort[day]).join(lang === "ko" ? "·" : ", ");
      const time = formatTimeDisplay(schedule.time, lang);
      return lang === "ko" ? `${days} ${time}` : `${days} at ${time}`;
    }
    case "interval": {
      const unit =
        schedule.everyMinutes !== undefined ? copy.minutes(schedule.everyMinutes) : copy.hours(schedule.everyHours);
      const base = lang === "ko" ? `${unit}마다` : `Every ${unit}`;
      if (schedule.window) {
        const start = formatTimeDisplay(schedule.window.start, lang);
        const end = formatTimeDisplay(schedule.window.end, lang);
        return lang === "ko" ? `${base} (${start}–${end})` : `${base}, ${start}–${end}`;
      }
      return base;
    }
    case "once": {
      const time = formatTimeDisplay(schedule.time, lang);
      return lang === "ko" ? `${schedule.date} ${time}` : `${schedule.date} at ${time}`;
    }
  }
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

export function formatRunTimestamp(iso: string | null, lang: ScheduleLang = "en"): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const date = new Date(ms);
  const time = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  if (lang === "ko") {
    return `${date.getMonth() + 1}월 ${date.getDate()}일 ${time}`;
  }
  return `${date.getMonth() + 1}/${date.getDate()} ${time}`;
}

export function formatRelativeTime(iso: string | null, nowMs: number, lang: ScheduleLang = "en"): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const diffMs = ms - nowMs;
  const absMin = Math.round(Math.abs(diffMs) / 60_000);
  if (absMin < 1) {
    return lang === "ko" ? (diffMs >= 0 ? "곧" : "방금") : diffMs >= 0 ? "Soon" : "Just now";
  }
  if (absMin < 60) {
    return lang === "ko"
      ? diffMs >= 0
        ? `${absMin}분 후`
        : `${absMin}분 전`
      : diffMs >= 0
        ? `in ${absMin}m`
        : `${absMin}m ago`;
  }
  const absHours = Math.round(absMin / 60);
  if (absHours < 24) {
    return lang === "ko"
      ? diffMs >= 0
        ? `${absHours}시간 후`
        : `${absHours}시간 전`
      : diffMs >= 0
        ? `in ${absHours}h`
        : `${absHours}h ago`;
  }
  return formatRunTimestamp(iso, lang);
}

export function formatDuration(startedAt: string | null, finishedAt: string | null, lang: ScheduleLang = "en"): string {
  if (!startedAt || !finishedAt) return "";
  const start = Date.parse(startedAt);
  const end = Date.parse(finishedAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return "";
  const totalSec = Math.round((end - start) / 1000);
  if (totalSec < 60) return lang === "ko" ? `${totalSec}초` : `${totalSec}s`;
  const minutes = Math.floor(totalSec / 60);
  const seconds = totalSec % 60;
  if (minutes < 60) {
    return lang === "ko"
      ? seconds === 0
        ? `${minutes}분`
        : `${minutes}분 ${seconds}초`
      : seconds === 0
        ? `${minutes}m`
        : `${minutes}m ${seconds}s`;
  }
  const hours = Math.floor(minutes / 60);
  const remMin = minutes % 60;
  return lang === "ko" ? `${hours}시간 ${remMin}분` : `${hours}h ${remMin}m`;
}

export function compareTasks(a: ScheduledTask, b: ScheduledTask): number {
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

export function filterTasks(
  tasks: readonly ScheduledTask[],
  options: {
    readonly scope?: ScheduleScope;
    readonly status: ScheduleStatusFilter;
    readonly search: string;
    readonly home?: string | null;
    readonly lang?: ScheduleLang;
  },
): readonly ScheduledTask[] {
  const scope = options.scope ?? "all";
  const needle = options.search.trim().toLowerCase();
  const lang = options.lang ?? "en";
  return tasks
    .filter((task) => {
      if (scope !== "all" && classifyTask(task) !== scope) return false;
      if (options.status === "active" && !task.enabled) return false;
      if (options.status === "inactive" && task.enabled) return false;
      if (!needle) return true;
      const haystacks = [
        task.name,
        task.cwd ?? "",
        tildePath(task.cwd, options.home ?? null),
        folderBasename(task.cwd),
        task.sendTo ? targetLabel(task.sendTo, lang) : "",
        task.sendTo ? targetLabel(task.sendTo, "en") : "",
        task.model ?? "",
        task.summary,
      ];
      return haystacks.some((value) => value.toLowerCase().includes(needle));
    })
    .slice()
    .sort(compareTasks);
}

export function todayIsoDate(now: Date = new Date()): string {
  return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
}

export function emptyTaskForm(defaultCwd = "", now: Date = new Date()): TaskForm {
  return {
    name: "",
    destination: "session",
    conversation: "",
    cwd: defaultCwd,
    prompt: "",
    model: null,
    thinking: null,
    kind: "daily",
    time: "09:00",
    days: ["mon", "wed", "fri"],
    everyMinutes: null,
    everyHours: 1,
    windowOn: false,
    windowStart: "09:00",
    windowEnd: "18:00",
    date: todayIsoDate(now),
    condition: null,
    keepCondition: false,
  };
}

export function taskFormFromTask(task: ScheduledTask, now: Date = new Date()): TaskForm {
  const schedule = task.schedule;
  const destination = destinationOf(task.sendTo);
  return {
    name: task.name,
    destination,
    conversation: destination === "conversation" ? (task.sendTo ?? "") : "",
    cwd: task.cwd ?? "",
    prompt: task.prompt,
    model: task.model,
    thinking: task.thinking,
    kind: schedule.kind,
    time: schedule.kind === "interval" ? "09:00" : schedule.time,
    days: schedule.kind === "weekly" ? [...schedule.days] : ["mon", "wed", "fri"],
    everyMinutes: schedule.kind === "interval" && schedule.everyMinutes !== undefined ? schedule.everyMinutes : null,
    everyHours: schedule.kind === "interval" && schedule.everyHours !== undefined ? schedule.everyHours : 1,
    windowOn: schedule.kind === "interval" && Boolean(schedule.window),
    windowStart: schedule.kind === "interval" && schedule.window ? schedule.window.start : "09:00",
    windowEnd: schedule.kind === "interval" && schedule.window ? schedule.window.end : "18:00",
    date: schedule.kind === "once" ? schedule.date : todayIsoDate(now),
    condition: task.condition,
    keepCondition: task.condition !== null,
  };
}

export function isValidTime(value: string): boolean {
  return TIME_RE.test(value.trim());
}

export function isValidDate(value: string): boolean {
  const match = DATE_RE.exec(value.trim());
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function timeToMinutes(value: string): number {
  const [h, m] = value.trim().split(":");
  return Number(h) * 60 + Number(m);
}

export function validateTaskForm(form: TaskForm, lang: ScheduleLang = "en"): TaskFormErrors {
  const copy = copyFor(lang);
  const errors: Partial<Record<keyof TaskFormErrors | "name" | "conversation" | "cwd" | "prompt" | "days" | "time" | "date" | "window", string>> = {};
  if (form.name.trim() === "") errors.name = copy.errors.name;
  if (form.destination === "session") {
    const cwd = form.cwd.trim();
    if (cwd === "") errors.cwd = copy.errors.cwd;
    // The folder is on the paired host, not the phone.
    else if (!/^(?:\/|[a-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+)/i.test(cwd)) errors.cwd = copy.errors.cwdAbsolute;
    if (form.prompt.trim() === "") errors.prompt = copy.errors.prompt;
  } else {
    if (form.destination === "conversation" && form.conversation.trim() === "") {
      errors.conversation = copy.errors.conversation;
    }
    if (form.prompt.trim() === "") errors.prompt = copy.errors.message;
  }

  if (form.kind === "weekly" && form.days.length === 0) {
    errors.days = copy.errors.days;
  }
  if (form.kind === "interval") {
    if (form.windowOn) {
      if (!isValidTime(form.windowStart) || !isValidTime(form.windowEnd)) {
        errors.window = copy.errors.time;
      } else if (timeToMinutes(form.windowEnd) <= timeToMinutes(form.windowStart)) {
        errors.window = copy.errors.window;
      }
    }
  } else if (!isValidTime(form.time)) {
    errors.time = copy.errors.time;
  }

  if (form.kind === "once" && !isValidDate(form.date)) {
    errors.date = copy.errors.date;
  }
  return errors;
}

export function buildScheduleFromForm(form: TaskForm): Schedule {
  const time = form.time.trim();
  switch (form.kind) {
    case "daily":
      return { kind: "daily", time };
    case "weekdays":
      return { kind: "weekdays", time };
    case "weekly":
      return { kind: "weekly", days: WEEKDAYS.filter((day) => form.days.includes(day)), time };
    case "interval": {
      const window = form.windowOn
        ? { start: form.windowStart.trim(), end: form.windowEnd.trim() }
        : undefined;
      if (form.everyMinutes !== null) {
        return window
          ? { kind: "interval", everyMinutes: form.everyMinutes, window }
          : { kind: "interval", everyMinutes: form.everyMinutes };
      }
      return window
        ? { kind: "interval", everyHours: form.everyHours, window }
        : { kind: "interval", everyHours: form.everyHours };
    }
    case "once":
      return { kind: "once", date: form.date.trim(), time };
  }
}

export function buildTaskInputFromForm(form: TaskForm): TaskInput {
  const sendTo =
    form.destination === "session"
      ? null
      : form.destination === "companion"
        ? COMPANION_TARGET
        : form.conversation.trim();
  const condition =
    form.condition && form.keepCondition
      ? {
          command: form.condition.command,
          summary: form.condition.summary,
          mode: form.condition.mode,
          timeoutSec: form.condition.timeoutSec,
          passOutput: form.condition.passOutput,
        }
      : null;
  return {
    name: form.name.trim(),
    sendTo,
    cwd: sendTo === null ? form.cwd.trim() : null,
    prompt: form.prompt.trim(),
    model: sendTo === null ? form.model : null,
    thinking: sendTo === null ? form.thinking : null,
    schedule: buildScheduleFromForm(form),
    condition,
  };
}

// --- Defensive API response parsing ---

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function strOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function numOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function parseSchedule(raw: unknown): Schedule | null {
  if (!isRecord(raw) || typeof raw.kind !== "string" || !SCHEDULE_KINDS.has(raw.kind)) return null;
  switch (raw.kind) {
    case "daily":
      return typeof raw.time === "string" ? { kind: "daily", time: raw.time } : null;
    case "weekdays":
      return typeof raw.time === "string" ? { kind: "weekdays", time: raw.time } : null;
    case "weekly": {
      const days = Array.isArray(raw.days)
        ? raw.days.filter((d): d is Weekday => typeof d === "string" && WEEKDAY_SET.has(d))
        : [];
      return typeof raw.time === "string" ? { kind: "weekly", days, time: raw.time } : null;
    }
    case "interval": {
      const window =
        isRecord(raw.window) && typeof raw.window.start === "string" && typeof raw.window.end === "string"
          ? { start: raw.window.start, end: raw.window.end }
          : undefined;
      if (typeof raw.everyMinutes === "number" && Number.isFinite(raw.everyMinutes)) {
        return window
          ? { kind: "interval", everyMinutes: raw.everyMinutes, window }
          : { kind: "interval", everyMinutes: raw.everyMinutes };
      }
      if (typeof raw.everyHours === "number" && Number.isFinite(raw.everyHours)) {
        return window
          ? { kind: "interval", everyHours: raw.everyHours, window }
          : { kind: "interval", everyHours: raw.everyHours };
      }
      return null;
    }
    case "once":
      return typeof raw.date === "string" && typeof raw.time === "string"
        ? { kind: "once", date: raw.date, time: raw.time }
        : null;
    default:
      return null;
  }
}

function parseCondition(raw: unknown): TaskCondition | null {
  if (!isRecord(raw) || typeof raw.command !== "string") return null;
  return {
    command: raw.command,
    summary: strOrNull(raw.summary),
    mode: typeof raw.mode === "string" && CONDITION_MODE_SET.has(raw.mode) ? (raw.mode as TaskCondition["mode"]) : "on_change",
    timeoutSec: typeof raw.timeoutSec === "number" && Number.isFinite(raw.timeoutSec) ? raw.timeoutSec : 15,
    passOutput: Boolean(raw.passOutput),
  };
}

function parseConditionState(raw: unknown): ConditionState | null {
  if (!isRecord(raw)) return null;
  return {
    lastCheckedAt: strOrNull(raw.lastCheckedAt),
    lastMatched: typeof raw.lastMatched === "boolean" ? raw.lastMatched : null,
    lastFingerprint: strOrNull(raw.lastFingerprint),
    lastTriggeredFingerprint: strOrNull(raw.lastTriggeredFingerprint),
    lastOutputPreview: strOrNull(raw.lastOutputPreview),
    lastError: strOrNull(raw.lastError),
    unmetCount: typeof raw.unmetCount === "number" && Number.isFinite(raw.unmetCount) ? raw.unmetCount : 0,
  };
}

export function parseScheduleRun(raw: unknown): ScheduleRun | null {
  if (!isRecord(raw) || typeof raw.id !== "string" || typeof raw.taskId !== "string") return null;
  const status = typeof raw.status === "string" && RUN_STATUS_SET.has(raw.status) ? (raw.status as RunStatus) : "skipped";
  return {
    id: raw.id,
    taskId: raw.taskId,
    trigger: raw.trigger === "manual" ? "manual" : "schedule",
    scheduledFor: strOrNull(raw.scheduledFor),
    lastScheduledFor: strOrNull(raw.lastScheduledFor),
    skipCount: typeof raw.skipCount === "number" && Number.isFinite(raw.skipCount) ? raw.skipCount : 0,
    status,
    reason: strOrNull(raw.reason),
    detail: strOrNull(raw.detail),
    startedAt: strOrNull(raw.startedAt),
    finishedAt: strOrNull(raw.finishedAt),
    model: strOrNull(raw.model),
    thinking: strOrNull(raw.thinking),
    cwd: strOrNull(raw.cwd),
    ...(raw.kind === "message" ? { kind: "message" as const } : {}),
    sessionId: strOrNull(raw.sessionId),
    serverId: strOrNull(raw.serverId),
    title: strOrNull(raw.title),
    rerunOf: strOrNull(raw.rerunOf),
  };
}

export function parseScheduledTask(raw: unknown): ScheduledTask | null {
  if (!isRecord(raw) || typeof raw.id !== "string" || typeof raw.name !== "string") return null;
  const schedule = parseSchedule(raw.schedule);
  if (!schedule) return null;
  return {
    id: raw.id,
    name: raw.name,
    ...(typeof raw.updatedAt === "string" ? {updatedAt:raw.updatedAt} : {}),
    ...(typeof raw.targetTitle === "string" ? {targetTitle:raw.targetTitle} : {}),
    ...(isRecord(raw.movedTo) && typeof raw.movedTo.ticket === "string" && typeof raw.movedTo.destination === "string"
      ? {movedTo: {ticket:raw.movedTo.ticket, destination:raw.movedTo.destination}} : {}),
    ...(isRecord(raw.systemPrompt) && typeof raw.systemPrompt.id === "string" ? {systemPrompt:{id:raw.systemPrompt.id}} :
      isRecord(raw.systemPrompt) && typeof raw.systemPrompt.text === "string" ? {systemPrompt:{text:raw.systemPrompt.text,
        ...(typeof raw.systemPrompt.label === "string" ? {label:raw.systemPrompt.label} : {})}} : {}),
    sendTo: strOrNull(raw.sendTo),
    cwd: strOrNull(raw.cwd),
    prompt: typeof raw.prompt === "string" ? raw.prompt : "",
    model: strOrNull(raw.model),
    thinking: strOrNull(raw.thinking),
    schedule,
    condition: parseCondition(raw.condition),
    conditionState: parseConditionState(raw.conditionState),
    enabled: Boolean(raw.enabled),
    summary: typeof raw.summary === "string" ? raw.summary : formatScheduleSummary(schedule),
    nextRunAt: strOrNull(raw.nextRunAt),
    nextRunLabel: strOrNull(raw.nextRunLabel),
    lastRun: parseScheduleRun(raw.lastRun),
    running: Boolean(raw.running),
  };
}

export function parseSchedulerState(raw: unknown): SchedulerState {
  if (!isRecord(raw)) return { running: false, pid: null, lastTickAt: null };
  return {
    running: Boolean(raw.running),
    pid: numOrNull(raw.pid),
    lastTickAt: strOrNull(raw.lastTickAt),
  };
}

export function parseTaskList(raw: unknown): TaskList {
  if (!isRecord(raw)) throw new Error("Invalid scheduled task list response.");
  const tasks = Array.isArray(raw.tasks)
    ? raw.tasks.map((entry) => parseScheduledTask(entry)).filter((entry): entry is ScheduledTask => entry !== null)
    : [];
  return {
    revision: typeof raw.revision === "number" && Number.isFinite(raw.revision) ? raw.revision : 0,
    scheduler: parseSchedulerState(raw.scheduler),
    ...(typeof raw.timeZone === "string" ? {timeZone:raw.timeZone} : {}),
    ...(typeof raw.now === "string" ? {now:raw.now} : {}),
    ...(raw.moveVersion === 1 ? {moveVersion:1} : {}),
    ...(Array.isArray(raw.targets) ? {targets:raw.targets.flatMap(t => isRecord(t) && typeof t.title === "string" && typeof t.sendTo === "string" ? [{title:t.title,sendTo:t.sendTo}] : [])} : {}),
    tasks,
    home: strOrNull(raw.home),
  };
}

export function parseRunsResponse(raw: unknown): { readonly revision: number; readonly runs: readonly ScheduleRun[] } {
  if (!isRecord(raw)) throw new Error("Invalid scheduled task runs response.");
  const runs = Array.isArray(raw.runs)
    ? raw.runs.map((entry) => parseScheduleRun(entry)).filter((entry): entry is ScheduleRun => entry !== null)
    : [];
  return {
    revision: typeof raw.revision === "number" && Number.isFinite(raw.revision) ? raw.revision : 0,
    runs,
  };
}

export interface ScheduleModelOptionInput {
  readonly selection: {
    readonly instanceId: ServerProvider["instanceId"];
    readonly model: string;
  };
  readonly providerDriver: string;
  readonly providerLabel: string;
  readonly capabilities?: ServerProvider["models"][number]["capabilities"] | undefined;
  readonly label: string;
  readonly shortName?: string | undefined;
  readonly isHidden?: boolean | undefined;
  readonly isUnavailable?: boolean | undefined;
}

/** An edit to the same model keeps its saved effort, even before its catalog arrives. */
export function scheduleModelChange(
  form: Pick<TaskForm, "model" | "thinking">, choice: ScheduleModelChoice | null,
): Pick<TaskForm, "model" | "thinking"> {
  const model = choice?.slug ?? null;
  const keep = model === form.model || (form.thinking !== null && choice?.thinkingLevels?.includes(form.thinking));
  return { model, thinking: keep ? form.thinking : null };
}

export function scheduleModelChoices(
  options: readonly ScheduleModelOptionInput[],
  providers: Parameters<typeof companionModelAccounts>[0],
  instances: ServerSettings["providerInstances"] | undefined,
): readonly ScheduleModelChoice[] {
  const agyAccountLabels = new Map(
    companionModelAccounts(providers, instances).map((account) => [account.instanceId, account.label]),
  );
  const seen = new Set<string>();
  const out: ScheduleModelChoice[] = [];
  for (const option of options) {
    if (option.isHidden || option.isUnavailable) continue;
    const { instanceId, model } = option.selection;
    // The scheduler runs the engine, not the T3 provider instance used by the composer.
    const slug = option.providerDriver === "rubato-pi"
      ? model
      : option.providerDriver === "antigravity" && agyAccountLabels.has(instanceId)
        ? scheduledAgyModelSlug(instanceId, model, instances)
        : null;
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    const name = option.shortName || option.label;
    const thinking = option.capabilities?.optionDescriptors?.find((entry) =>
      entry.type === "select" && (entry.role === "reasoning" || entry.id === "reasoningEffort" || entry.id === "thought_level"),
    );
    out.push({
      ...(thinking?.type === "select" ? { thinkingLevels: thinking.options.map((level) => level.id) } : {}),
      slug,
      name: option.providerDriver === "antigravity" ? agyChoiceName(model, name) : name,
      providerLabel:
        option.providerDriver === "antigravity"
          ? (agyAccountLabels.get(instanceId) ?? option.providerLabel)
          : option.providerLabel,
    });
  }
  return out;
}

/** Never substitute the phone's local clock for an unknown or unsupported target zone. */
export function targetPreview(result: SchedulePreview, lang: ScheduleLang, fallbackZone?: string) {
  const zone = result?.timeZone || fallbackZone;
  if (!zone || typeof result?.nextRunAt !== "string" || !Number.isFinite(Date.parse(result.nextRunAt))) return null;
  try {
    return { nextRunAt: result.nextRunAt, label: agendaTime(result.nextRunAt, lang, true, zone, true) };
  } catch {
    return null;
  }
}
