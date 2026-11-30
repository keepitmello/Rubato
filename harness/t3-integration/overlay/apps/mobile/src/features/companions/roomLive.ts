// What the companion does right now, for the room's typing bubble (user a9b0890f: the work
// animation never showed), and the steps it took since the person spoke, for the bubble opened
// (user: "누르면 펴져서 뭐하는지 보이게"). The thread gets none of the companion's work (intent
// companion-segno rev 17), so the room asks the Mac, which reads it from the conversation's session
// file (companion/inner.mjs liveWork, liveSteps), and only while the person's turn runs.
import type { EnvironmentId } from "@t3tools/contracts";
import { useEffect, useState } from "react";

import { NO_LIVE_WORK, roomLiveWork, sameLiveWork, type RoomLiveWork } from "./roomModel";
import { postRubato } from "./rubatoHttp";
import { startLiveWorkPoll } from "./roomPoll";

/** The conversation stamps the person's message a moment after the Mac took it in. */
const TURN_SLACK_MS = 1_000;

export function useRoomLiveWork(
  environmentId: EnvironmentId,
  companionId: string,
  active: boolean,
  /** The person's turn began here (Mac time, roomModel turnStartedAt); steps before it are not this turn's. */
  after: number | null,
): RoomLiveWork {
  const [work, setWork] = useState<RoomLiveWork>(NO_LIVE_WORK);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polling: the Mac's answer arrives over time
  useEffect(() => {
    if (!active) return;
    const stop = startLiveWorkPoll(
      async (signal) =>
        roomLiveWork(
          await postRubato<{ work?: unknown; steps?: unknown }>(
            environmentId,
            "/rubato/companion",
            "live",
            after === null ? { companionId } : { companionId, after: after - TURN_SLACK_MS },
            { timeoutMs: 4_000, signal },
          ),
        ),
      setWork,
      sameLiveWork,
    );
    return () => {
      stop();
      setWork(NO_LIVE_WORK);
    };
  }, [environmentId, companionId, active, after]);
  return active ? work : NO_LIVE_WORK;
}
