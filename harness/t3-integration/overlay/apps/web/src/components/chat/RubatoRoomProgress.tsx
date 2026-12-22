import { useNavigate } from "@tanstack/react-router";
import type { EnvironmentId } from "@t3tools/contracts";
import type { RoomPanel, RoomTask } from "@t3tools/shared/rubatoRoomDelivery";
import { CheckIcon, ChevronRightIcon, ChevronUpIcon, CircleAlertIcon, CircleHelpIcon, ClockIcon, LoaderCircleIcon, SquareIcon } from "lucide-react";
import { createContext, useState } from "react";

import { uiText } from "../../rubatoI18n";
import { rubatoCompanion } from "../../state/rubatoCompanion";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";

// The existing stage and the composer use one copy of the panel, including at narrow widths.
export const RoomPanelContext = createContext<RoomPanel>({ leads: [], finished: [] });
export const PROGRESS_HEIGHT = 32;

const statusText = {
  running: "Working", asked: "Waiting for your answer", queued: "Not started yet",
  completed: "Completed", failed: "Failed", stopped: "Stopped", lost: "Connection lost",
};

function TaskMark({ status }: { status: RoomTask["status"] }) {
  const Icon = {
    running: LoaderCircleIcon, asked: CircleHelpIcon, queued: ClockIcon,
    completed: CheckIcon, stopped: SquareIcon, failed: CircleAlertIcon, lost: CircleAlertIcon,
  }[status];
  return (
    <Icon
      aria-label={uiText(statusText[status])}
      className={status === "running" ? "text-primary motion-safe:animate-spin" :
        status === "asked" ? "text-primary" : status === "failed" || status === "lost" ? "text-destructive" : "text-muted-foreground"}
      size={14}
    />
  );
}

function TaskRows({ tasks, environmentId, locale, onClose }: {
  tasks: readonly RoomTask[];
  environmentId: EnvironmentId;
  locale: string | undefined;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const [failed, setFailed] = useState(false);
  const open = async (sessionId: string) => {
    setFailed(false);
    try {
      const { threadId } = await rubatoCompanion.thread(environmentId, sessionId);
      if (!threadId) return setFailed(true);
      await navigate({ to: "/$environmentId/$threadId", params: { environmentId, threadId } });
      onClose();
    } catch {
      setFailed(true);
    }
  };
  const clock = new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit" });
  return (
    <div data-rubato-progress-list="">
      <h2 className="px-2 pb-1 text-[13px] font-semibold">{uiText("Task progress")}</h2>
      {failed ? <p className="px-2 text-destructive" role="alert">{uiText("Could not open this conversation.")}</p> : null}
      <div className="max-h-36 overflow-y-auto overscroll-contain">
        {tasks.map(({ sessionId, title, summary, at, status }) => (
          <button type="button" key={sessionId} onClick={() => void open(sessionId)}
            title={[title, summary].filter(Boolean).join(" · ")} data-rubato-progress-task="">
            <TaskMark status={status} />
            <span className="truncate font-medium" translate="no">{title || uiText("Untitled")}</span>
            <span className="truncate text-muted-foreground" translate="no">
              {summary && (status === "failed" || status === "lost") ? `${uiText(statusText[status])} · ` : null}
              {summary || uiText(statusText[status])}
            </span>
            <time className="text-xs text-muted-foreground tabular-nums">{at === null ? "" : clock.format(at)}</time>
            <ChevronRightIcon aria-hidden size={13} className="text-muted-foreground" />
          </button>
        ))}
      </div>
    </div>
  );
}

export function RubatoRoomProgress({ tasks, bottom, environmentId, locale }: {
  tasks: readonly RoomTask[];
  bottom: number;
  environmentId: EnvironmentId;
  locale: string | undefined;
}) {
  const [open, setOpen] = useState(false);
  const headline = tasks.find((task) => task.status === "asked") ??
    tasks.find((task) => task.status === "running" || task.status === "queued") ?? tasks[0];
  if (!headline) return null;
  return (
    <div className="pointer-events-none absolute inset-x-0 z-20" style={{ bottom }}>
      <div className="chat-content-lane">
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger data-rubato-room-progress="" className="pointer-events-auto surface-glass" style={{ height: PROGRESS_HEIGHT }}>
            <TaskMark status={headline.status} />
            <span translate="no" className="truncate">{headline.summary || headline.title || uiText(statusText[headline.status])}</span>
            {tasks.length > 1 ? <span className="text-muted-foreground tabular-nums">+{tasks.length - 1}</span> : null}
            <ChevronUpIcon aria-hidden size={14} />
          </PopoverTrigger>
          <PopoverPopup aria-label={uiText("Task progress")} side="top" padding="none" sideOffset={6}>
            <TaskRows tasks={tasks} environmentId={environmentId} locale={locale} onClose={() => setOpen(false)} />
          </PopoverPopup>
        </Popover>
      </div>
    </div>
  );
}
