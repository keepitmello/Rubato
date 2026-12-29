import { workTarget } from "@t3tools/shared/rubatoCompanionWorkThreads";
import { useNavigate } from "@tanstack/react-router";
import type { EnvironmentId } from "@t3tools/contracts";
import { roomTaskHeadline, roomTaskStatus, type RoomPanel, type RoomTask } from "@t3tools/shared/rubatoRoomDelivery";
import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { createContext, useState } from "react";

import { uiText } from "../../rubatoI18n";
import { rubatoCompanion } from "../../state/rubatoCompanion";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";

// The existing stage and the composer use one copy of the panel, including at narrow widths.
export const RoomPanelContext = createContext<RoomPanel>({ leads: [], finished: [] });
export const PROGRESS_HEIGHT = 32;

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
      const answer = await rubatoCompanion.thread(environmentId, sessionId);
      const params = workTarget(environmentId, answer);
      if (!params) return setFailed(true);
      await navigate({ to: "/$environmentId/$threadId", params });
      onClose();
    } catch {
      setFailed(true);
    }
  };
  const clock = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return (
    <div data-rubato-progress-list="">
      <header className="flex items-center justify-between">
        <h2 className="text-sm font-semibold">{uiText("Task progress")}</h2>
        <button type="button" aria-label={uiText("Close")} onClick={onClose} className="text-muted-foreground">
          <ChevronDownIcon size={15} aria-hidden />
        </button>
      </header>
      {failed ? <p className="text-destructive" role="alert">{uiText("Could not open this conversation.")}</p> : null}
      <div className="max-h-[42vh] overflow-y-auto overscroll-contain">
        {tasks.map((task) => (
          <div key={task.sessionId} data-rubato-progress-task="">
            <div className="min-w-0">
              <div translate="no" className="font-medium [overflow-wrap:anywhere]">{task.title || uiText("Untitled")}</div>
              <div className="mt-1 flex items-center text-xs">
                {task.at !== null ? <time className="text-muted-foreground tabular-nums">
                  {uiText("Started at {time}").replace("{time}", clock.format(task.at))}
                </time> : null}
                <span className="text-primary">{roomTaskStatus(task, uiText)}</span>
              </div>
            </div>
            <button type="button" className="font-semibold text-primary" onClick={() => void open(task.sessionId)}
              aria-label={`${uiText("Go to task")} · ${task.title || uiText("Untitled")}`}>
              {uiText("Go to task")}
            </button>
          </div>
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
  const headline = roomTaskHeadline(tasks);
  if (!headline) return null;
  return (
    <div className="pointer-events-none absolute inset-x-0 z-20" style={{ bottom }}>
      <div className="chat-content-lane">
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger data-rubato-room-progress="" className="pointer-events-auto" style={{ height: PROGRESS_HEIGHT }}>
            <span translate="no" className="flex-1 truncate font-medium">{headline.title || uiText("Untitled")}</span>
            <span className="flex items-center gap-1.5 font-semibold whitespace-nowrap text-primary tabular-nums">
              {roomTaskStatus(headline, uiText, tasks.length)}
              <ChevronUpIcon aria-hidden size={14} />
            </span>
          </PopoverTrigger>
          <PopoverPopup aria-label={uiText("Task progress")} side="top" padding="none" sideOffset={6}>
            <TaskRows tasks={tasks} environmentId={environmentId} locale={locale} onClose={() => setOpen(false)} />
          </PopoverPopup>
        </Popover>
      </div>
    </div>
  );
}
