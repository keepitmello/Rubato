// The only part of the Agents panel that changes every second: how long ago an agent last moved.
// It is its own small component on the shared one-second clock, so the rows around it re-render
// only when the board or a state changes.
import { type StatusBoard, useBoardNow } from "../state/rubatoStatusBoard";
import { formatAgo } from "./rubatoLiveness";

/** "12s ago" ("12초 전"), ticking. */
export function BoardAgo({ at, board }: { at: number | null; board: StatusBoard | null }) {
  const now = useBoardNow(board);
  return <>{formatAgo(at, now)}</>;
}
