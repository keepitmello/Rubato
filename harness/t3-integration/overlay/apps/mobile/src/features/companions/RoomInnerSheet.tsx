// Quiet one-line span summary in the companion room and the bottom sheet that opens when tapped.
// Mirrors the desktop room's RubatoSegnoInner.tsx wording and placement, using a native pageSheet
// modal on the phone so reading tool details never disturbs the chat scroll position.
import type { EnvironmentId } from "@t3tools/contracts";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Modal, Platform, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { phoneLocale } from "./copy";
import {
  spanSummaryParts,
  toolDisplayName,
  wakeLabel,
  type RoomInnerItem,
  type RoomSpanPlace,
  type RoomSpanSummary,
} from "./roomInner";
import { BUBBLE_PADDING_X, BUBBLE_RADIUS, ROOM_SIDE } from "./roomLayout";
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
      try {
        const revision = last.current?.key === cacheKey ? last.current.revision : undefined;
        const answer = await postRubato<{
          spans?: ReadonlyArray<RoomSpanSummary | null>;
          revision?: string;
          unchanged?: true;
        }>(
          environmentId,
          "/rubato/companion",
          "inner",
          {
            companionId,
            boundaries,
            ...(after === undefined ? {} : { after }),
            ...(revision === undefined ? {} : { revision }),
          },
          { timeoutMs: 6_000, signal: controller.signal },
        );
        if (!stopped && answer.spans) {
          last.current = { key: cacheKey, ...(answer.revision ? { revision: answer.revision } : {}) };
          setSpans(answer.spans);
        }
      } catch {
        // Keep the last summaries shown while the Mac is unreachable or restarting.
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
}): { readonly items: ReadonlyArray<RoomInnerItem> | null; readonly failed: boolean } {
  const { environmentId, companionId, place } = input;
  const [state, setState] = useState<{ readonly key: string | null; readonly items: ReadonlyArray<RoomInnerItem> | null; readonly failed: boolean }>({
    key: null,
    items: null,
    failed: false,
  });
  const requestKey = place ? `${environmentId}:${companionId}:${place.after ?? "start"}:${place.until ?? "now"}` : null;
  const live = place?.placement === "live";

  useEffect(() => {
    if (!place || !requestKey) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const controller = new AbortController();
    const load = async () => {
      try {
        const answer = await postRubato<{ items?: ReadonlyArray<RoomInnerItem> }>(
          environmentId,
          "/rubato/companion",
          "inner-items",
          {
            companionId,
            ...(place.after === null ? {} : { after: place.after }),
            ...(place.until === null ? {} : { until: place.until }),
          },
          { timeoutMs: 8_000, signal: controller.signal },
        );
        if (!stopped) {
          setState({ key: requestKey, items: Array.isArray(answer.items) ? answer.items : [], failed: false });
        }
      } catch {
        if (!stopped) {
          setState((current) => (current.key === requestKey && current.items !== null ? current : { key: requestKey, items: null, failed: true }));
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
  }, [environmentId, companionId, place, requestKey, live]);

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
  const theme = useUniwindTheme();
  const live = props.place.placement === "live";
  const parts = useMemo(
    () => spanSummaryParts(props.summary, { live, isKorean }),
    [props.summary, live, isKorean],
  );
  if (parts.length === 0) return null;
  const label = parts.join(" · ");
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
      {live ? (
        <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: theme["--color-primary"] }} />
      ) : null}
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

/** Native pageSheet bottom sheet showing every piece of a tapped span. */
export function RoomInnerSheet(props: {
  readonly environmentId: EnvironmentId;
  readonly companionId: string;
  readonly selected: { readonly place: RoomSpanPlace; readonly summary: RoomSpanSummary | null } | null;
  readonly onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const theme = useUniwindTheme();
  const isKorean = phoneLocale().startsWith("ko");
  const place = props.selected?.place ?? null;
  const { items, failed } = useRoomInnerItems({
    environmentId: props.environmentId,
    companionId: props.companionId,
    place,
  });
  const titleParts = useMemo(
    () =>
      place
        ? spanSummaryParts(props.selected?.summary, { live: place.placement === "live", isKorean })
        : [],
    [place, props.selected?.summary, isKorean],
  );
  const title = titleParts.length > 0 ? titleParts.join(" · ") : isKorean ? "작업 내역" : "Activity";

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
        style={{ paddingTop: Platform.OS === "ios" ? 12 : Math.max(12, insets.top) }}
      >
        {/* Grabber */}
        <View style={{ alignItems: "center", paddingBottom: 8 }}>
          <View
            style={{
              width: 36,
              height: 4,
              borderRadius: 2,
              backgroundColor: theme["--color-foreground-muted"],
              opacity: 0.3,
            }}
          />
        </View>

        {/* Header */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: ROOM_SIDE,
            paddingBottom: 12,
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderBottomColor: theme["--color-border"],
            gap: 12,
          }}
        >
          <Text
            className="flex-1 font-semibold text-foreground"
            style={{ fontSize: 15, lineHeight: 20 }}
            numberOfLines={2}
          >
            {title}
          </Text>
          <Pressable
            accessibilityRole="button"
            hitSlop={8}
            onPress={props.onClose}
            style={({ pressed }) => ({ opacity: pressed ? 0.5 : 1, paddingVertical: 4, paddingLeft: 8 })}
          >
            <Text className="font-semibold text-primary" style={{ fontSize: 15 }}>
              {isKorean ? "완료" : "Done"}
            </Text>
          </Pressable>
        </View>

        {/* Content */}
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{
            paddingHorizontal: ROOM_SIDE,
            paddingTop: 14,
            paddingBottom: Math.max(28, insets.bottom + 12),
            gap: 10,
          }}
        >
          {items === null ? (
            <View className="items-center py-12" style={{ gap: 10 }}>
              {failed ? (
                <Text className="text-center text-sm text-foreground-muted">
                  {isKorean ? "이 구간의 작업 내역을 불러오지 못했어." : "Could not read this part of the conversation."}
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
              <Text className="text-sm text-foreground-muted">{isKorean ? "아직 기록된 작업이 없어." : "Nothing yet."}</Text>
            </View>
          ) : (
            items.map((item, index) => (
              <InnerPiece key={pieceKey(item, index)} item={item} isKorean={isKorean} />
            ))
          )}
        </ScrollView>
      </View>
    </Modal>
  );
}

function ClampedText(props: { readonly text: string; readonly muted?: boolean; readonly isKorean: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const long = props.text.length > 360 || props.text.split("\n").length > 6;
  return (
    <View style={{ gap: 4 }}>
      <Text
        className={props.muted ? "text-foreground-muted" : "text-foreground"}
        style={{ fontSize: 13.5, lineHeight: 19 }}
        numberOfLines={long && !expanded ? 6 : undefined}
      >
        {props.text}
      </Text>
      {long ? (
        <Pressable onPress={() => setExpanded((v) => !v)} hitSlop={6} style={{ alignSelf: "flex-start" }}>
          <Text className="text-primary" style={{ fontSize: 12.5, fontWeight: "500" }}>
            {expanded ? (props.isKorean ? "접기" : "Show less") : props.isKorean ? "더 보기" : "Show more"}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function ToolRow(props: { readonly item: Extract<RoomInnerItem, { kind: "tool" }>; readonly isKorean: boolean }) {
  const { item } = props;
  const [open, setOpen] = useState(false);
  const theme = useUniwindTheme();
  const state = item.done === undefined ? "running" : item.isError ? "failed" : "done";
  const hasDetail = Boolean(item.input || item.output);
  const name = toolDisplayName(item.name);

  return (
    <View
      style={{
        backgroundColor: theme["--color-grouped-card"],
        borderRadius: BUBBLE_RADIUS - 4,
        overflow: "hidden",
      }}
    >
      <Pressable
        disabled={!hasDetail}
        onPress={() => setOpen((v) => !v)}
        style={({ pressed }) => ({
          flexDirection: "row",
          alignItems: "center",
          paddingHorizontal: BUBBLE_PADDING_X,
          paddingVertical: 10,
          gap: 8,
          opacity: pressed ? 0.7 : 1,
        })}
      >
        {/* As on the desktop: a running tool keeps the theme's live dot, a failed one a danger ✕ by its
            time, a finished one nothing. The slot stays so every row's name starts on one line. */}
        <View
          style={{
            width: 7,
            height: 7,
            borderRadius: 3.5,
            backgroundColor: state === "running" ? theme["--color-primary"] : "transparent",
          }}
        />
        <View style={{ flex: 1, gap: 2 }}>
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <Text className="font-semibold text-foreground" style={{ fontSize: 13.5, flexShrink: 1 }} numberOfLines={1}>
              {name}
            </Text>
            <Text className="text-foreground-muted" style={{ fontSize: 11.5, fontVariant: ["tabular-nums"] }}>
              {state === "failed" ? (
                <Text style={{ color: theme["--color-danger-foreground"] }} accessibilityLabel={props.isKorean ? "실패" : "Failed"}>
                  {"✕  "}
                </Text>
              ) : null}
              {clockFormatter.format(item.at)}
            </Text>
          </View>
          {item.summary ? (
            <Text className="text-foreground-muted" style={{ fontSize: 12.5, lineHeight: 17 }} numberOfLines={open ? undefined : 2}>
              {item.summary}
            </Text>
          ) : null}
        </View>
        {hasDetail ? (
          <SymbolView
            name={open ? "chevron.down" : "chevron.right"}
            size={11}
            weight="semibold"
            tintColorClassName="text-foreground-muted"
          />
        ) : null}
      </Pressable>
      {open && hasDetail ? (
        <View
          style={{
            borderTopWidth: StyleSheet.hairlineWidth,
            borderTopColor: theme["--color-border"],
            paddingHorizontal: BUBBLE_PADDING_X,
            paddingVertical: 10,
            gap: 8,
          }}
        >
          {item.input ? (
            <View style={{ gap: 3 }}>
              <Text className="text-foreground-muted" style={{ fontSize: 11, fontWeight: "600" }}>
                {props.isKorean ? "입력" : "Input"}
              </Text>
              <Text
                selectable
                className="text-foreground"
                style={{ fontSize: 12, lineHeight: 17, fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace" }}
              >
                {item.input}
              </Text>
            </View>
          ) : null}
          {item.output ? (
            <View style={{ gap: 3 }}>
              <Text className="text-foreground-muted" style={{ fontSize: 11, fontWeight: "600" }}>
                {props.isKorean ? "결과" : "Output"}
              </Text>
              <Text
                selectable
                className="text-foreground-muted"
                style={{ fontSize: 12, lineHeight: 17, fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace" }}
              >
                {item.output}
              </Text>
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function WakeRow(props: { readonly item: Extract<RoomInnerItem, { kind: "wake" }>; readonly isKorean: boolean }) {
  const [open, setOpen] = useState(false);
  const theme = useUniwindTheme();
  const label = wakeLabel(props.item.what, props.isKorean);
  const hasText = Boolean(props.item.text?.trim());
  return (
    <View
      style={{
        backgroundColor: theme["--color-grouped-card"],
        borderRadius: BUBBLE_RADIUS - 4,
        paddingHorizontal: BUBBLE_PADDING_X,
        paddingVertical: 9,
        gap: 6,
      }}
    >
      <Pressable
        disabled={!hasText}
        onPress={() => setOpen((v) => !v)}
        style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}
      >
        <Text className="font-medium text-foreground-muted" style={{ fontSize: 13 }}>
          {label}
        </Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <Text className="text-foreground-muted" style={{ fontSize: 11.5 }}>
            {clockFormatter.format(props.item.at)}
          </Text>
          {hasText ? (
            <SymbolView
              name={open ? "chevron.down" : "chevron.right"}
              size={10}
              weight="semibold"
              tintColorClassName="text-foreground-muted"
            />
          ) : null}
        </View>
      </Pressable>
      {open && hasText ? <ClampedText text={props.item.text} muted isKorean={props.isKorean} /> : null}
    </View>
  );
}

function InnerPiece(props: { readonly item: RoomInnerItem; readonly isKorean: boolean }) {
  const { item, isKorean } = props;
  const theme = useUniwindTheme();
  switch (item.kind) {
    case "tool":
      return <ToolRow item={item} isKorean={isKorean} />;
    case "wake":
      return <WakeRow item={item} isKorean={isKorean} />;
    case "thinking":
    case "text":
    case "error":
      return (
        <View style={{ paddingHorizontal: 4, paddingVertical: 2 }}>
          <ClampedText text={item.text} muted={item.kind === "thinking"} isKorean={isKorean} />
        </View>
      );
    case "message":
      return (
        <View
          style={{
            backgroundColor: theme["--color-grouped-card"],
            borderRadius: BUBBLE_RADIUS - 4,
            paddingHorizontal: BUBBLE_PADDING_X,
            paddingVertical: 10,
            gap: 4,
          }}
        >
          <Text className="font-semibold text-foreground-muted" style={{ fontSize: 12 }}>
            {item.from || (isKorean ? "다른 대화" : "Another conversation")}
          </Text>
          <ClampedText text={item.text} isKorean={isKorean} />
        </View>
      );
    case "compaction":
      return (
        <View className="items-center py-2">
          <Text className="text-xs text-foreground-muted">
            {isKorean ? "대화 요약됨" : "Context compacted"}
          </Text>
        </View>
      );
  }
}
