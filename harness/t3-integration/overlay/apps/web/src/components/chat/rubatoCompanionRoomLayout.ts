// Single source of truth for the desktop companion room's horizontal and vertical layout.
// Every track (left timeline rail, chat column, character stage, inline task card, and right
// records panel) is derived from the room root's measured size so browser zoom (Ctrl+/-),
// window resizes, sidebar toggles, and panel toggles all follow one consistent geometry.

/** Minimum root width where the records side panel docks inline beside the room. */
export const ROOM_PANEL_DOCK_MIN_PX = 1140;
export const ROOM_PANEL_MIN_PX = 296;
export const ROOM_PANEL_MAX_PX = 368;
export const ROOM_PANEL_RATIO = 0.23;

/** Width reserved at the left of the room for the day timeline rail (RubatoRoomRail). */
export const ROOM_RAIL_WIDE_MIN_PX = 540;
export const ROOM_RAIL_WIDE_PX = 64;
export const ROOM_RAIL_COMPACT_PX = 52;
export const ROOM_RIGHT_EDGE_PX = 16;

/** Character illustration height target (55% of room height) and scaling bounds. */
export const ROOM_ART_SHARE = 0.55;
export const ROOM_ART_MIN_PX = 200;
export const ROOM_ART_MAX_PX = 760;

/** Messenger column bounds when sharing space with the character illustration. */
export const ROOM_CHAT_MIN_PX = 420;
export const ROOM_CHAT_COMFORT_PX = 520;
export const ROOM_STAGE_MIN_PX = 64;

/** Safe clearance so an inline task/approval card never overlaps the character art. */
export const ROOM_TOPBAR_PX = 52;
export const ROOM_TASK_TOP_GAP_PX = 12;
export const ROOM_ART_TOP_CLEARANCE_PX = 24;
export const ROOM_TASK_MIN_STAGE_PX = 280;
export const ROOM_TASK_MIN_HEIGHT_PX = 160;
export const ROOM_TASK_MAX_HEIGHT_PX = 480;

export type CompanionRecordsPanelMode = "docked" | "overlay" | "closed";

export interface CompanionRoomLayoutInput {
  /** Measured width and height of `[data-rubato-segno-root]` in CSS pixels. */
  readonly rootWidth: number;
  readonly rootHeight: number;
  /** User's Chat width slider setting (40–100; default 50). */
  readonly chatWidthPercent?: number;
  /** Illustration width/height ratio; 0 when hidden or absent. */
  readonly artAspect: number;
  /** Whether the user wants the records panel open when there is room to dock it. */
  readonly panelPreferredOpen: boolean;
  /** Whether the user explicitly opened the records panel as an overlay while narrow. */
  readonly panelOverlayOpen: boolean;
}

export interface CompanionRoomLayout {
  readonly panelMode: CompanionRecordsPanelMode;
  readonly panelWidth: number;
  readonly spaceWidth: number;
  readonly railWidth: number;
  readonly chatLeft: number;
  readonly chatWidth: number;
  readonly gap: number;
  readonly showArt: boolean;
  readonly artLeft: number;
  readonly artWidth: number;
  readonly artHeight: number;
  readonly stageLeft: number;
  readonly stageWidth: number;
  readonly showInlineTasks: boolean;
  readonly inlineTaskMaxHeight: number;
}

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

/** Preferred chat column width derived from the room's own space width (not `vw`). */
export function preferredCompanionChatWidth(spaceWidth: number, chatWidthPercent = 50): number {
  const percent = Number.isFinite(chatWidthPercent) ? clamp(chatWidthPercent, 40, 100) : 50;
  return Math.round((percent / 100) * (0.6 * Math.max(0, spaceWidth) + 1024));
}

/**
 * Computes every horizontal and vertical track of a companion room from its root container size.
 *
 * Priority order as space narrows or zoom increases:
 * 1. Records panel switches from inline docked column to auto-collapsed (on-demand overlay).
 * 2. Outer breathing margins shrink first while keeping chat and illustration paired.
 * 3. Chat column trims toward comfortable width, then chat and illustration scale down smoothly.
 * 4. Only when space cannot fit both minimum chat and minimum illustration does the illustration
 *    step aside so the chat column centers cleanly in the remaining space.
 */
export function resolveCompanionRoomLayout(input: CompanionRoomLayoutInput): CompanionRoomLayout {
  const rootWidth = Number.isFinite(input.rootWidth) ? Math.max(0, input.rootWidth) : 0;
  const rootHeight = Number.isFinite(input.rootHeight) ? Math.max(0, input.rootHeight) : 0;
  const aspect = Number.isFinite(input.artAspect) && input.artAspect > 0 ? input.artAspect : 0;

  // 1. Right records panel: dock inline only when wide enough; collapse to on-demand overlay below.
  // Before the first layout measurement (`rootWidth === 0`), honor `panelPreferredOpen` so wide
  // rooms do not flash the docked panel out on initial mount.
  let panelMode: CompanionRecordsPanelMode = "closed";
  let panelWidth = 0;
  if (rootWidth === 0) {
    if (input.panelPreferredOpen) {
      panelMode = "docked";
      panelWidth = ROOM_PANEL_MAX_PX;
    }
  } else if (rootWidth >= ROOM_PANEL_DOCK_MIN_PX) {
    if (input.panelPreferredOpen) {
      panelMode = "docked";
      panelWidth = Math.round(clamp(rootWidth * ROOM_PANEL_RATIO, ROOM_PANEL_MIN_PX, ROOM_PANEL_MAX_PX));
    }
  } else if (input.panelOverlayOpen) {
    panelMode = "overlay";
  }

  const spaceWidth = Math.max(0, Math.floor(rootWidth - panelWidth));
  const railWidth = spaceWidth >= ROOM_RAIL_WIDE_MIN_PX ? ROOM_RAIL_WIDE_PX : ROOM_RAIL_COMPACT_PX;
  const rightEdge = spaceWidth >= ROOM_RAIL_WIDE_MIN_PX ? ROOM_RIGHT_EDGE_PX : 12;
  const usable = Math.max(0, spaceWidth - railWidth - rightEdge);
  const gap = spaceWidth >= 800 ? 24 : 16;

  const chatPref = preferredCompanionChatWidth(spaceWidth, input.chatWidthPercent);
  const idealArtHeight =
    rootHeight > 0 ? Math.round(clamp(rootHeight * ROOM_ART_SHARE, ROOM_ART_MIN_PX, ROOM_ART_MAX_PX)) : ROOM_ART_MIN_PX;
  const idealArtWidth = aspect > 0 ? Math.round(idealArtHeight * aspect) : 0;
  const minArtWidth = aspect > 0 ? Math.round(ROOM_ART_MIN_PX * aspect) : 0;

  let showArt = false;
  let artWidth = 0;
  let artHeight = 0;
  let chatWidth = Math.min(chatPref, usable);
  let chatLeft = railWidth + Math.round(Math.max(0, usable - chatWidth) * 0.5);
  let artLeft = 0;

  if (aspect > 0 && minArtWidth > 0 && usable >= ROOM_CHAT_MIN_PX + gap + minArtWidth) {
    showArt = true;
    if (usable >= chatPref + gap + idealArtWidth) {
      chatWidth = chatPref;
      artWidth = idealArtWidth;
      artHeight = idealArtHeight;
    } else if (usable >= ROOM_CHAT_COMFORT_PX + gap + idealArtWidth) {
      artWidth = idealArtWidth;
      artHeight = idealArtHeight;
      chatWidth = usable - gap - artWidth;
    } else {
      const targetArtWidth = Math.round((usable - gap) * 0.3);
      const boundedWidth = Math.min(
        idealArtWidth,
        Math.max(minArtWidth, Math.min(targetArtWidth, usable - gap - ROOM_CHAT_MIN_PX)),
      );
      artHeight = Math.min(idealArtHeight, Math.max(ROOM_ART_MIN_PX, Math.round(boundedWidth / aspect)));
      artWidth = Math.min(usable - gap - ROOM_CHAT_MIN_PX, Math.round(artHeight * aspect));
      artHeight = Math.round(artWidth / aspect);
      chatWidth = Math.min(chatPref, Math.max(ROOM_CHAT_MIN_PX, usable - gap - artWidth));
    }

    const groupWidth = chatWidth + gap + artWidth;
    const extra = Math.max(0, usable - groupWidth);
    chatLeft = railWidth + Math.round(extra * 0.48);
    artLeft = chatLeft + chatWidth + gap;
  }

  const stageLeft = chatLeft + chatWidth + gap;
  const remainingStage = Math.max(0, spaceWidth - rightEdge - stageLeft);
  const stageWidth = showArt
    ? Math.max(artWidth, remainingStage)
    : remainingStage >= ROOM_STAGE_MIN_PX
      ? remainingStage
      : 0;

  const verticalClearance = showArt
    ? artHeight + ROOM_ART_TOP_CLEARANCE_PX
    : ROOM_ART_TOP_CLEARANCE_PX;
  const availableAboveArt = Math.floor(
    rootHeight - ROOM_TOPBAR_PX - ROOM_TASK_TOP_GAP_PX - verticalClearance,
  );
  const showInlineTasks =
    stageWidth >= ROOM_TASK_MIN_STAGE_PX && availableAboveArt >= ROOM_TASK_MIN_HEIGHT_PX;
  const inlineTaskMaxHeight = showInlineTasks
    ? Math.min(ROOM_TASK_MAX_HEIGHT_PX, availableAboveArt)
    : 0;

  return {
    panelMode,
    panelWidth,
    spaceWidth,
    railWidth,
    chatLeft,
    chatWidth,
    gap,
    showArt,
    artLeft,
    artWidth,
    artHeight,
    stageLeft,
    stageWidth,
    showInlineTasks,
    inlineTaskMaxHeight,
  };
}

/** Minimum space width where a mini-app opens side-by-side next to chat. */
export const ROOM_SPLIT_MIN_WIDTH_PX = 720;

export interface CompanionSplitLayout {
  readonly sideBySide: boolean;
  readonly chatLeft: number;
  readonly chatWidth: number;
  readonly appLeft: number;
  readonly appWidth: number;
}

/**
 * Side-by-side split geometry when a mini-app opens from the Chat tab.
 * Keeps the chat column + composer live on the left and gives the mini-app a
 * generous right pane; below `ROOM_SPLIT_MIN_WIDTH_PX` the pane yields to a
 * single-column overlay so neither side gets crushed.
 */
export function resolveCompanionSplitLayout(input: {
  readonly spaceWidth: number;
  readonly railWidth: number;
  readonly showRail: boolean;
}): CompanionSplitLayout {
  const spaceWidth = Number.isFinite(input.spaceWidth) ? Math.max(0, input.spaceWidth) : 0;
  const leftMargin = input.showRail ? input.railWidth : 16;
  const rightMargin = 12;
  const gap = 12;
  const usable = Math.max(0, spaceWidth - leftMargin - rightMargin);
  if (spaceWidth >= ROOM_SPLIT_MIN_WIDTH_PX && usable >= 640) {
    const chatWidth = Math.round(clamp((usable - gap) * 0.44, 340, 520));
    const appWidth = Math.max(300, usable - gap - chatWidth);
    return {
      sideBySide: true,
      chatLeft: leftMargin,
      chatWidth,
      appLeft: leftMargin + chatWidth + gap,
      appWidth,
    };
  }
  const narrowMargin = 12;
  return {
    sideBySide: false,
    chatLeft: leftMargin,
    chatWidth: usable,
    appLeft: narrowMargin,
    appWidth: Math.max(0, spaceWidth - narrowMargin * 2),
  };
}
