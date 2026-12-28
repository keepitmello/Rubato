// Quiet one-line span summary in the companion room and the bottom sheet that opens when tapped.
// Mirrors the desktop room's RubatoSegnoInner.tsx wording and placement, using a native pageSheet
// modal on the phone so reading tool details never disturbs the chat scroll position.
import { ToolDetail } from "../../lib/ToolDetail";
import { columnStyle } from "../../lib/rubatoResponsive";
import type { EnvironmentId } from "@t3tools/contracts";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Modal, Platform, Pressable, ScrollView, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { phoneLocale } from "./copy";
import {
  innerBlocks,
  innerTimeRange,
  spanDuration,
  spanActivityLabel,
  toolDuration,
  toolRowDisplay,
  wakeLabel,
  type InnerBlock,
  type RoomInnerItem,
  type RoomSpanPlace,
  type RoomSpanSummary,
} from "./roomInner";
import { ROOM_SIDE } from "./roomLayout";
import { postRubato } from "./rubatoHttp";

const SUMMARY_POLL_WORKING_MS = 3_000;
const SUMMARY_POLL_IDLE_MS = 15_000;
const ITEMS_LIVE_POLL_MS = 2_500;

/**
 * Polls `/rubato/companion` (`inner`) for every span's summary while the room is visible.
 * Sends `revision` so unchanged polls return lightly.
 */
export function useRoomSpanSummaries(input: {
  readonly environmentId: EnvironmentId;
  readonly companionId: string;
  readonly boundaries: readonly number[];
  readonly after: number | undefined;
  readonly working: boolean;
  readonly active: boolean;
}): ReadonlyArray<RoomSpanSummary | null> {
  const { environmentId, companionId, after, working, active } = input;
  const [spans, setSpans] = useState<ReadonlyArray<RoomSpanSummary | null>>([]);
  const key = input.boundaries.join(",");
  const cacheKey = JSON.stringify([environmentId, companionId, after, key]);
  const last = useRef<{ key: string; revision?: string } | null>(null);

  useEffect(() => {
    if (!active || !environmentId || !companionId) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();
    const boundaries = key ? key.split(",").map(Number) : [];
    const load = async () => {
      const revision = last.current?.key === cacheKey ? last.current.revision : undefined;
      const body: Record<string, unknown> = { companionId, boundaries };
      if (after !== undefined) body.after = after;
      if (revision !== undefined) body.revision = revision;
      let answer: {
        spans?: ReadonlyArray<RoomSpanSummary | null>;
        revision?: string;
        unchanged?: true;
      } | null = null;
      try {
        answer = await postRubato<{
          spans?: ReadonlyArray<RoomSpanSummary | null>;
          revision?: string;
          unchanged?: true;
        }>(
          environmentId,
          "/rubato/companion",
          "inner",
          body,
          { timeoutMs: 6_000, signal: controller.signal },
        );
      } catch {
        // Keep the last summaries shown while the Mac is unreachable or restarting.
      }
      if (!stopped && answer?.spans) {
        last.current = { key: cacheKey, ...(answer.revision ? { revision: answer.revision } : {}) };
        setSpans(answer.spans);
      }
      if (!stopped) {
        timer = setTimeout(() => void load(), working ? SUMMARY_POLL_WORKING_MS : SUMMARY_POLL_IDLE_MS);
      }
    };
    void load();
    return () => {
      stopped = true;
      controller.abort();
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [active, environmentId, companionId, key, after, working, cacheKey]);

  return spans;
}

/** Loads one span's items when the bottom sheet opens, polling while the span is live. */
function useRoomInnerItems(input: {
  readonly environmentId: EnvironmentId;
  readonly companionId: string;
  readonly place: RoomSpanPlace | null;
  readonly visible: boolean;
}): { readonly items: ReadonlyArray<RoomInnerItem> | null; readonly failed: boolean } {
  const { environmentId, companionId, place } = input;
  const [state, setState] = useState<{ readonly key: string | null; readonly items: ReadonlyArray<RoomInnerItem> | null; readonly failed: boolean }>({
    key: null,
    items: null,
    failed: false,
  });
  const requestKey = place ? `${environmentId}:${companionId}:${place.after ?? "start"}:${place.until ?? "now"}` : null;
  const live = place?.placement === "live";
  const enabled = !live || input.visible;

  useEffect(() => {
    if (!place || !requestKey || !enabled) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();
    const load = async () => {
      const body: Record<string, unknown> = { companionId };
      if (place.after !== null) body.after = place.after;
      if (place.until !== null) body.until = place.until;
      let answer: { items?: ReadonlyArray<RoomInnerItem> } | null = null;
      let loadFailed = false;
      try {
        answer = await postRubato<{ items?: ReadonlyArray<RoomInnerItem> }>(
          environmentId,
          "/rubato/companion",
          "inner-items",
          body,
          { timeoutMs: 8_000, signal: controller.signal },
        );
      } catch {
        loadFailed = true;
      }
      if (!stopped) {
        if (loadFailed) {
          setState((current) => (current.key === requestKey && current.items !== null ? current : { key: requestKey, items: null, failed: true }));
        } else {
          setState({ key: requestKey, items: Array.isArray(answer?.items) ? answer.items : [], failed: false });
        }
      }
      if (!stopped && live) {
        timer = setTimeout(() => void load(), ITEMS_LIVE_POLL_MS);
      }
    };
    void load();
    return () => {
      stopped = true;
      controller.abort();
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [environmentId, companionId, place, requestKey, live, enabled]);

  if (!requestKey || state.key !== requestKey) return { items: null, failed: false };
  return { items: state.items, failed: state.failed };
}

const clockFormatter = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

function pieceKey(item: RoomInnerItem, index: number): string {
  if (item.kind === "tool" && item.id) return `tool:${item.id}`;
  return `${item.kind}:${item.at}:${index}`;
}

/** One quiet line at the room's left edge, matching desktop RubatoSegnoSpanLine. */
export const RoomSpanLine = memo(function RoomSpanLine(props: {
  readonly place: RoomSpanPlace;
  readonly summary: RoomSpanSummary | null | undefined;
  readonly onOpen: (place: RoomSpanPlace, summary: RoomSpanSummary | null) => void;
}) {
  const isKorean = phoneLocale().startsWith("ko");
  const label = spanActivityLabel(props.summary, { live: props.place.placement === "live", isKorean });
  if (!label) return null;
  const top = props.place.placement === "attached" ? 6 : 8;
  const bottom = props.place.placement === "attached" ? 2 : 6;

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={6}
      onPress={() => props.onOpen(props.place, props.summary ?? null)}
      style={({ pressed }) => ({
        alignSelf: "flex-start",
        maxWidth: "100%",
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        marginTop: top,
        marginBottom: bottom,
        paddingVertical: 3,
        paddingHorizontal: 2,
        opacity: pressed ? 0.45 : 0.72,
      })}
    >
      <SymbolView
        name="chevron.right"
        size={10}
        weight="semibold"
        tintColorClassName="text-foreground-muted"
      />
      <Text
        className="text-foreground-muted"
        style={{ fontSize: 12.5, lineHeight: 16, flexShrink: 1 }}
        numberOfLines={1}
        ellipsizeMode="tail"
      >
        {label}
      </Text>
    </Pressable>
  );
});

/**
 * Native pageSheet showing every piece of a tapped span, as an activity log (DESIGN.md, user
 * a21f51e9 chose it over cards): one chronological list on the sheet itself, no cards and no
 * dividers. Calls in a row sit close together and each thought opens a little air above it, so the
 * turn reads as think → work → think without the list feeling boxed in.
 */
export function RoomInnerSheet(props: {
  readonly environmentId: EnvironmentId;
  readonly companionId: string;
  readonly visible: boolean;
  readonly selected: { readonly place: RoomSpanPlace; readonly summary: RoomSpanSummary | null } | null;
  readonly onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const theme = useUniwindTheme();
  const { fontScale } = useWindowDimensions();
  const keepCentered = fontScale < 1.3;
  const isKorean = phoneLocale().startsWith("ko");
  const place = props.selected?.place ?? null;
  const live = place?.placement === "live";
  const { items, failed } = useRoomInnerItems({
    environmentId: props.environmentId,
    companionId: props.companionId,
    visible: props.visible,
    place,
  });
  const blocks = useMemo(() => (items ? innerBlocks(items) : []), [items]);
  const subtitle = useMemo(() => {
    const range = items ? innerTimeRange(items) : null;
    if (!range) return "";
    const from = clockFormatter.format(range.from);
    const duration = spanDuration(range.to - range.from, isKorean);
    if (live) return isKorean ? `${from}부터 · ${duration}` : `Since ${from} · ${duration}`;
    const to = clockFormatter.format(range.to);
    return `${from === to ? from : `${from} – ${to}`} · ${duration}`;
  }, [items, isKorean, live]);
  const title = live ? (isKorean ? "지금 하는 중" : "Working now") : isKorean ? "작업 내역" : "Activity";

  return (
    <Modal
      visible={props.selected !== null}
      animationType="slide"
      presentationStyle="pageSheet"
      allowSwipeDismissal
      onRequestClose={props.onClose}
    >
      <View
        className="flex-1 bg-sheet"
        style={{ paddingTop: Platform.OS === "ios" ? 6 : Math.max(6, insets.top) }}
      >
        <View
          style={{
            alignSelf: "center",
            width: 36,
            height: 5,
            borderRadius: 2.5,
            backgroundColor: theme["--color-foreground-muted"],
            opacity: 0.3,
          }}
        />

        {/* A sheet's bar: the title centred with its time under it, Done on the right. */}
        <View style={{ ...columnStyle("activity"), flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: ROOM_SIDE, paddingTop: 10, paddingBottom: 8 }}>
          {keepCentered ? <View style={{ flex: 1, minWidth: 0 }} /> : null}
          <View style={keepCentered ? { flexShrink: 1, minWidth: 0, alignItems: "center", gap: 1 } : { flex: 1, minWidth: 0, alignItems: "flex-start", gap: 1 }}>
            <Text className="font-semibold text-foreground" style={{ fontSize: 17, lineHeight: 22 }} numberOfLines={1}>
              {title}
            </Text>
            {subtitle ? (
              <Text className="text-foreground-muted" style={{ fontSize: 12, lineHeight: 16, fontVariant: ["tabular-nums"] }} numberOfLines={1}>
                {subtitle}
              </Text>
            ) : null}
          </View>
          <View style={keepCentered ? { flex: 1, minWidth: 0, alignItems: "flex-end" } : { flexShrink: 0, alignItems: "flex-end" }}>
            <Pressable
              accessibilityRole="button"
              hitSlop={8}
              onPress={props.onClose}
              style={({ pressed }) => ({ minWidth: 44, minHeight: 44, justifyContent: "center", alignItems: "flex-end", opacity: pressed ? 0.5 : 1, paddingVertical: 6, paddingHorizontal: 4 })}
            >
              <Text className="font-semibold text-primary" style={{ fontSize: 17 }} numberOfLines={1}>
                {isKorean ? "완료" : "Done"}
              </Text>
            </Pressable>
          </View>
        </View>

        <ScrollView
          style={{ ...columnStyle("activity"), flex: 1 }}
          contentContainerStyle={{ paddingTop: 4, paddingBottom: Math.max(28, insets.bottom + 12) }}
        >
          {items === null ? (
            <View className="items-center py-12" style={{ gap: 10 }}>
              {failed ? (
                <Text className="text-center text-sm text-foreground-muted">
                  {isKorean ? "이 구간의 작업 내역을 불러올 수 없습니다." : "Could not load this part of the conversation."}
                </Text>
              ) : (
                <>
                  <ActivityIndicator size="small" />
                  <Text className="text-sm text-foreground-muted">{isKorean ? "불러오는 중…" : "Loading…"}</Text>
                </>
              )}
            </View>
          ) : items.length === 0 ? (
            <View className="items-center py-12">
              <Text className="text-sm text-foreground-muted">{isKorean ? "아직 기록된 작업이 없습니다." : "Nothing yet."}</Text>
            </View>
          ) : (
            blocks.map((block, index) => (
              <View key={blockKey(block, index)} style={{ marginTop: gapBefore(blocks[index - 1], block) }}>
                {block.kind === "tools" ? (
                  block.items.map((item, at) => <ToolRow key={pieceKey(item, at)} item={item} isKorean={isKorean} />)
                ) : (
                  <InnerPiece item={block.item} isKorean={isKorean} />
                )}
              </View>
            ))
          )}
        </ScrollView>
      </View>
    </Modal>
  );
}

function blockKey(block: InnerBlock, index: number): string {
  return block.kind === "tools" ? pieceKey(block.items[0]!, index) : pieceKey(block.item, index);
}

/** Space above a block: calls sit close under the thought that led to them; a new thought or wake breathes. */
function gapBefore(previous: InnerBlock | undefined, block: InnerBlock): number {
  if (!previous) return block.kind === "piece" && block.item.kind === "wake" ? 12 : 6;
  if (block.kind === "tools") return previous.kind === "piece" && previous.item.kind !== "compaction" ? 2 : 10;
  if (block.item.kind === "wake") return 24;
  return 14;
}

/** The list's margin, the icon's column and its gap: every title starts on one line. */
const MARGIN = 20;
const ICON_COLUMN = 22;
const TEXT_START = MARGIN + ICON_COLUMN + 14;
const MONO = Platform.OS === "ios" ? "Menlo" : "monospace";

function ToolRow(props: { readonly item: Extract<RoomInnerItem, { kind: "tool" }>; readonly isKorean: boolean }) {
  const { item, isKorean } = props;
  const [open, setOpen] = useState(false);
  const theme = useUniwindTheme();
  const { fontScale } = useWindowDimensions();
  const lineBoxHeight = Math.max(21, Math.ceil(21 * fontScale));
  const state = item.done === undefined ? "running" : item.isError ? "failed" : "done";
  const hasDetail = Boolean(item.input || item.output);
  const display = toolRowDisplay(item, isKorean);
  // Only a real failure is red (DESIGN.md); a running call takes the theme's accent.
  const iconColor =
    state === "failed" ? theme["--color-danger-foreground"] : state === "running" ? theme["--color-primary"] : theme["--color-icon-muted"];

  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open, disabled: !hasDetail }}
        disabled={!hasDetail}
        onPress={() => setOpen((value) => !value)}
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "flex-start",
          paddingHorizontal: MARGIN,
          paddingVertical: 9,
          backgroundColor: pressed ? theme["--color-card-alt"] : "transparent",
        })}
      >
        {/* The mark and the time sit on the title's line, so a second line hangs under the words. */}
        <View style={{ width: ICON_COLUMN, marginRight: 14, minHeight: lineBoxHeight, alignItems: "center", justifyContent: "center" }}>
          <SymbolView name={display.icon} size={17} weight="regular" tintColor={iconColor} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <Text style={{ fontSize: 15.5, lineHeight: 21 }} numberOfLines={open ? 3 : 1}>
            {display.verb ? <Text className="text-foreground-muted">{`${display.verb} `}</Text> : null}
            <Text className="text-foreground">{display.primary}</Text>
          </Text>
          {display.secondary ? (
            <Text className="text-foreground-muted" style={{ fontSize: 13, lineHeight: 17 }} numberOfLines={1}>
              {display.secondary}
            </Text>
          ) : null}
        </View>
        <View style={{ minHeight: lineBoxHeight, flexDirection: "row", alignItems: "center", gap: 5, marginLeft: 10 }}>
          {state === "running" ? (
            <ActivityIndicator size="small" color={theme["--color-primary"]} />
          ) : (
            <Text
              style={{
                fontSize: 13,
                fontVariant: ["tabular-nums"],
                color: state === "failed" ? theme["--color-danger-foreground"] : theme["--color-foreground-tertiary"],
              }}
            >
              {state === "failed" ? (isKorean ? "실패" : "Failed") : toolDuration(item.done! - item.at, isKorean)}
            </Text>
          )}
          {hasDetail && (open || state === "failed") ? (
            <SymbolView name={open ? "chevron.down" : "chevron.right"} size={10} weight="semibold" tintColor={iconColor} />
          ) : null}
        </View>
      </Pressable>
      {open && hasDetail ? (
        <View style={{ paddingLeft: TEXT_START, paddingRight: MARGIN, paddingBottom: 8, gap: 6 }}>
          {item.input ? <CodeBox text={item.input} label={isKorean ? "입력" : "Input"} /> : null}
          {item.output ? <CodeBox text={item.output} label={isKorean ? "결과" : "Output"} outputOf={item.name} /> : null}
        </View>
      ) : null}
    </View>
  );
}

function CodeBox(props: { readonly text: string; readonly label: string; readonly outputOf?: string }) {
  const theme = useUniwindTheme();
  return (
    <ToolDetail text={props.text} label={props.label} outputOf={props.outputOf}>
      <View
        accessibilityLabel={props.label}
        style={{ backgroundColor: theme["--color-md-code-bg"], borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10 }}
      >
        <Text
          selectable
          style={{
            fontSize: 12,
            lineHeight: 17,
            fontFamily: MONO,
            color: props.outputOf ? theme["--color-foreground-muted"] : theme["--color-md-code-text"],
          }}
        >
          {props.text}
        </Text>
      </View>
    </ToolDetail>
  );
}

/** A long thought shows its first lines until it is opened. */
function ClampedText(props: { readonly text: string; readonly tone: "thought" | "body" | "danger"; readonly isKorean: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const theme = useUniwindTheme();
  const long = props.text.length > 360 || props.text.split("\n").length > 6;
  const color =
    props.tone === "danger"
      ? theme["--color-danger-foreground"]
      : props.tone === "thought"
        ? theme["--color-foreground-secondary"]
        : theme["--color-foreground"];
  return (
    <View style={{ gap: 4 }}>
      <Text style={{ fontSize: 15, lineHeight: 22, color }} numberOfLines={long && !expanded ? 6 : undefined}>
        {props.text}
      </Text>
      {long ? (
        <Pressable onPress={() => setExpanded((value) => !value)} hitSlop={6} style={{ alignSelf: "flex-start" }}>
          <Text className="text-primary" style={{ fontSize: 13, fontWeight: "500" }}>
            {expanded ? (props.isKorean ? "접기" : "Show less") : props.isKorean ? "더 보기" : "Show more"}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** What woke the companion, as a section header over what it did then; its prompt opens under it. */
function WakeHeader(props: { readonly item: Extract<RoomInnerItem, { kind: "wake" }>; readonly isKorean: boolean }) {
  const [open, setOpen] = useState(false);
  const hasText = Boolean(props.item.text?.trim());
  return (
    <View style={{ paddingHorizontal: MARGIN, gap: 6 }}>
      <Pressable
        disabled={!hasText}
        accessibilityState={{ expanded: open, disabled: !hasText }}
        onPress={() => setOpen((value) => !value)}
        style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
          <Text className="font-semibold text-foreground-muted" style={{ fontSize: 13 }}>
            {wakeLabel(props.item.what, props.isKorean)}
          </Text>
          {hasText ? (
            <SymbolView name={open ? "chevron.down" : "chevron.right"} size={9} weight="semibold" tintColorClassName="text-foreground-muted" />
          ) : null}
        </View>
        <Text className="text-foreground-muted" style={{ fontSize: 13, fontVariant: ["tabular-nums"] }}>
          {clockFormatter.format(props.item.at)}
        </Text>
      </Pressable>
      {open && hasText ? <ClampedText text={props.item.text} tone="thought" isKorean={props.isKorean} /> : null}
    </View>
  );
}

function InnerPiece(props: { readonly item: Exclude<RoomInnerItem, { kind: "tool" }>; readonly isKorean: boolean }) {
  const { item, isKorean } = props;
  const theme = useUniwindTheme();
  const { fontScale } = useWindowDimensions();
  const lineBoxHeight = Math.max(21, Math.ceil(21 * fontScale));
  switch (item.kind) {
    case "wake":
      return <WakeHeader item={item} isKorean={isKorean} />;
    case "thinking":
    case "text":
    case "error":
      return (
        <View style={{ paddingHorizontal: MARGIN }}>
          <ClampedText text={item.text} tone={item.kind === "error" ? "danger" : item.kind === "text" ? "body" : "thought"} isKorean={isKorean} />
        </View>
      );
    case "message":
      // Another conversation spoke: its name on the list's line, its words hanging under it like a row's.
      return (
        <View style={{ flexDirection: "row", alignItems: "flex-start", paddingHorizontal: MARGIN }}>
          <View style={{ width: ICON_COLUMN, marginRight: 14, minHeight: lineBoxHeight, alignItems: "center", justifyContent: "center" }}>
            <SymbolView name="person.2" size={17} weight="regular" tintColor={theme["--color-icon-muted"]} />
          </View>
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text className="text-foreground-muted" style={{ fontSize: 15.5, lineHeight: 21 }} numberOfLines={1}>
              {item.from || (isKorean ? "다른 대화" : "Another conversation")}
            </Text>
            <ClampedText text={item.text} tone="body" isKorean={isKorean} />
          </View>
        </View>
      );
    case "compaction":
      return (
        <View className="items-center py-1">
          <Text className="text-xs text-foreground-muted">{isKorean ? "대화 요약됨" : "Conversation summarized"}</Text>
        </View>
      );
  }
}
