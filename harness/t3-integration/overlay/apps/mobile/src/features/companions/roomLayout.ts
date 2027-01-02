// The room's measures, taken from Messages on the user's iPhone at the same scale (user 76b939e4
// and b2a00025 sent the screenshots; 402 pt wide). One place, so the bubble, its markdown and its
// files agree.
import { appVector, parsePortalIcon, parseRoomWallpaper, type CompanionRoomPortal } from "@t3tools/shared/rubatoCompanionApps";
import { themeColorToNativeColor } from "@t3tools/shared/mobileTheme";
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
/** From the face's top to the bottom of the name's pill at standard text size. */
export const HEADER_DEPTH = 86;
export const PORTAL_LINE_HEIGHT = 19;
const NAME_CHROME = 39;

/** Portal and chat artwork share the native formats and use signed URLs for local files. */
export function roomArtwork(value?: string, signedUrl?: string) {
  const background = parseRoomWallpaper(value && themeColorToNativeColor(value));
  return {
    backgroundUrl: signedUrl || (background?.kind === "url" ? background.url : undefined),
    backgroundColor: background?.kind === "css" ? background.nativeColor : undefined,
    backgroundImage: background?.kind === "css" && background.nativeGradient ? background.value : undefined,
  };
}

export function roomPortalContent(portal: CompanionRoomPortal | null | undefined, fallback: string) {
  const icon = parsePortalIcon(portal?.icon);
  const vector = icon?.kind === "key" ? appVector(icon.key).path : null;
  return {
    title: portal?.title?.trim() || fallback,
    iconUrl: portal?.iconUrl || (icon?.kind === "url" ? icon.url : undefined),
    // Unknown keys normally yield the app launcher's add glyph. Here the fallback is a house.
    iconPath: vector === appVector().path ? null : vector,
    ...roomArtwork(portal?.background, portal?.backgroundUrl),
  };
}

/** Width is the room's own safe frame, not necessarily the whole window. */
export function roomLayout(width: number, fontScale: number, top: number, android: boolean) {
  const nameHeight = Math.max(HEADER_NAME_HEIGHT, Math.ceil(21 * fontScale) + 10);
  const headerTop = android ? top + 6 : top;
  const actionsTop = headerTop + (android ? 6 : 0);
  const portalTop = actionsTop + HEADER_BUTTON + 8;
  const portalHeight = Math.max(HEADER_BUTTON, Math.ceil(2 * PORTAL_LINE_HEIGHT * fontScale) + 6);
  // Preserve the full trailing trio. If the face can't fit between the controls, put it
  // alongside the portal instead, with the name below both, still on the screen's centre line.
  const compactHeader = width < HEADER_AVATAR + 2 * (ROOM_SIDE + 3 * HEADER_BUTTON + 6) || fontScale > 1.2;
  const avatarTop = compactHeader ? portalTop + portalHeight - HEADER_BUTTON : headerTop;
  const centerWidth = compactHeader ? HEADER_AVATAR : NAME_CHROME + Math.ceil(56 * fontScale);
  const portalWidth = Math.min(144, Math.floor((width - centerWidth) / 2) - ROOM_SIDE - 8);
  const nameInset = ROOM_SIDE + (compactHeader ? 0 : portalWidth + 8);
  const maxBubble = Math.max(2 * BUBBLE_PADDING_X, Math.floor(width - ROOM_SIDE - ROOM_RIGHT));
  const bubbleWidth = Math.min(maxBubble, 520, Math.floor(width * BUBBLE_MAX_WIDTH * Math.max(1, fontScale)));
  return {
    headerTop, actionsTop, avatarTop, portalTop, portalHeight, portalWidth,
    nameHeight,
    headerBottom: Math.max(avatarTop + HEADER_DEPTH + nameHeight - HEADER_NAME_HEIGHT + (android ? 1 : 0), portalTop + portalHeight),
    compactHeader,
    roomTop: headerTop + Math.max(HEADER_BUTTON, nameHeight) + 12,
    nameWidth: Math.max(0, Math.min(220, width - 2 * nameInset - NAME_CHROME)),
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
