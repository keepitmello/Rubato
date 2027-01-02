// The room's measures, taken from Messages on the user's iPhone at the same scale (user 76b939e4
// and b2a00025 sent the screenshots; 402 pt wide). One place, so the bubble, its markdown and its
// files agree.
import { MOBILE_COLUMNS } from "../../lib/rubatoResponsive";

/** Default prose width (279 of 402 pt); larger text may take more of the column. */
export const BUBBLE_MAX_WIDTH = 0.694;
/** The words' inset from the bubble's sides. */
export const BUBBLE_PADDING_X = 14;
/** The words' inset from its top and bottom: one line makes a 39 pt bubble. */
export const BUBBLE_PADDING_Y = 10;
export const BUBBLE_RADIUS = 19.6;
/** Line height to font size: Messages sets 16 pt words 19 pt apart. */
export const BUBBLE_LINE_RATIO = 1.19;
/** Between bubbles of one group, and before a group (after a tail, a time line or the other side). */
export const GAP_IN_GROUP = 4;
export const GAP_BEFORE_GROUP = 10;
/** The room's sides. */
export const ROOM_SIDE = MOBILE_COLUMNS.conversation.inset;
// The right-edge timeline rail and its search badges. Leave another
// 8 pt for the sent tail even at the largest text setting.
export const RAIL_WIDTH = 32;
export const ROOM_RIGHT = RAIL_WIDTH + 8;
/** Composer: the + circle and the field's height when it holds one line; its sides with and without the keyboard. */
export const COMPOSER_HEIGHT = 39;
export const COMPOSER_SIDE = 28;
export const COMPOSER_SIDE_TYPING = 16;
/** The header: glass buttons, the face, and the name's pill under it. */
export const HEADER_BUTTON = 44;
export const HEADER_AVATAR = 59;
export const HEADER_NAME_HEIGHT = 31;
/** From the top safe edge to the bottom of the name's pill. */
export const HEADER_DEPTH = 86;

/** Width is the room's own safe frame, not necessarily the whole window. */
export function roomLayout(width: number, fontScale: number, top: number, android: boolean) {
  const nameHeight = Math.max(HEADER_NAME_HEIGHT, Math.ceil(21 * fontScale) + 10);
  const headerTop = android ? top + 6 : top;
  // Three native bar buttons need a clear lane beside the face. Below that width,
  // keep two per side and move Room to the leading edge of the name row.
  const compactHeader = width < HEADER_AVATAR + 2 * (ROOM_SIDE + 3 * HEADER_BUTTON + 12);
  const nameInset = ROOM_SIDE + (compactHeader ? HEADER_BUTTON + 12 : 0);
  const maxBubble = Math.max(2 * BUBBLE_PADDING_X, Math.floor(width - ROOM_SIDE - ROOM_RIGHT));
  const bubbleWidth = Math.min(maxBubble, 520, Math.floor(width * BUBBLE_MAX_WIDTH * Math.max(1, fontScale)));
  return {
    headerTop,
    nameHeight,
    headerBottom: headerTop + HEADER_DEPTH + nameHeight - HEADER_NAME_HEIGHT + (android ? 1 : 0),
    compactHeader,
    roomTop: headerTop + Math.max(HEADER_BUTTON, nameHeight) + 12,
    nameWidth: Math.max(0, Math.min(220, width - 2 * nameInset - 39)),
    bubbleWidth,
    // A table needs stable constraints even when its contents switch to cards.
    blockWidth: Math.min(maxBubble, 600),
  };
}

export const ROW_TIME_SIZE = 11.5;
export function timeRevealWidth(fontScale: number, measured: number) {
  // Drag distance needed to bring the off-screen timestamp to ROOM_SIDE from the right edge.
  return Math.max(64, ROOM_SIDE + 4 + Math.ceil(measured || ROW_TIME_SIZE * 6 * fontScale));
}
/** Right offset past the row's right edge so RowTime sits off screen at rest despite ROOM_RIGHT. */
export function timeRevealOffset(revealWidth: number) {
  return revealWidth + ROOM_RIGHT - ROOM_SIDE;
}
