import { useLocale } from "gt-react-native";
import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { SafeAreaView } from "react-native-safe-area-context";
import { FlatList, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { Gesture, GestureDetector, type GestureType } from "react-native-gesture-handler";
import { useResolveClassNames } from "uniwind";

import {
  INLINE_TABLE_ROWS, mergeTableHeights, type HeightBatch,
  cardFieldFitsHalf,
  computeMobileTableLayout,
  type RubatoDetailsSegment,
  type RubatoTableSegment,
  type RubatoTone,
  type TableAlignment,
  type TableCell,
} from "../lib/rubatoMarkdownSegments";
import { useUniwindTheme } from "../lib/useUniwindTheme";
import type { NativeMarkdownTextStyle } from "./SelectableMarkdownText.types";

// A swipe over the scrollable columns belongs to the table, not the room's timestamp pan.
export const TableParentPanContext = createContext<GestureType | null>(null);

function ScrollableColumns({ children, scroll }: { readonly children: ReactNode; readonly scroll: boolean }) {
  const parent = useContext(TableParentPanContext);
  const gesture = useMemo(() => parent ? Gesture.Native().blocksExternalGesture(parent) : null, [parent]);
  if (!scroll) return <View style={{ flex: 1 }}>{children}</View>;
  const content = (
    <ScrollView horizontal bounces={false} nestedScrollEnabled={Platform.OS === "android"}
      showsHorizontalScrollIndicator style={{ flex: 1, minWidth: 0 }}>
      {children}
    </ScrollView>
  );
  return gesture ? <GestureDetector gesture={gesture}>{content}</GestureDetector> : content;
}

const MONO_FONT = Platform.select({
  ios: "Menlo",
  android: "monospace",
  default: "monospace",
});

type TonePalette = Readonly<Record<RubatoTone, { readonly fg: string; readonly bg: string }>>;

const colorOf = (style: ReturnType<typeof useResolveClassNames>, key: "color" | "backgroundColor") =>
  (StyleSheet.flatten(style) as Record<string, unknown> | undefined)?.[key];

/**
 * Status tones from the active theme: warn and bad are the theme's warning and danger, good is T3
 * mobile's own success green (the adaptive emerald its thread feed uses), since the themes carry no
 * success colour of their own.
 */
function useTonePalette(): TonePalette {
  const theme = useUniwindTheme();
  const goodFg = colorOf(useResolveClassNames("text-adaptive-emerald-700-300"), "color");
  const goodBg = colorOf(useResolveClassNames("bg-adaptive-emerald-500-a12-a16"), "backgroundColor");
  return useMemo(
    () => ({
      good: {
        fg: typeof goodFg === "string" ? goodFg : theme["--color-foreground"],
        bg: typeof goodBg === "string" ? goodBg : theme["--color-subtle"],
      },
      warn: { fg: theme["--color-warning-foreground"], bg: theme["--color-warning"] },
      bad: { fg: theme["--color-danger-foreground"], bg: theme["--color-danger"] },
    }),
    [goodFg, goodBg, theme],
  );
}

function textAlignFrom(align: TableAlignment | undefined): "left" | "center" | "right" {
  return align ?? "left";
}

function rowKey(prefix: string, row: ReadonlyArray<TableCell>, pos: number): string {
  return `${prefix}:${pos}:${row[0]?.plainText.slice(0, 16) ?? ""}`;
}

function cellKey(prefix: string, cell: TableCell, pos: number): string {
  return `${prefix}:${pos}:${cell.plainText.slice(0, 12)}`;
}

function keyedRuns(runs: ReadonlyArray<TableCell["runs"][number]>) {
  let offset = 0;
  return runs.map((run) => {
    const key = `run:${offset}:${run.text.slice(0, 12)}`;
    offset += run.text.length + 1;
    return { key, run };
  });
}

function TableCellText(props: {
  readonly cell: TableCell;
  readonly textStyle: NativeMarkdownTextStyle;
  readonly tones: TonePalette;
  readonly fontSize: number;
  readonly lineHeight: number;
  readonly isHeader?: boolean;
  readonly align?: TableAlignment;
  readonly onLinkPress?: (href: string) => void;
}) {
  const { cell, textStyle, tones, fontSize, lineHeight, isHeader, align, onLinkPress } = props;
  const baseColor = isHeader ? textStyle.strongColor : textStyle.color;
  const baseFont = isHeader ? textStyle.boldFontFamily : textStyle.fontFamily;

  return (
    <Text
      selectable
      style={{
        color: baseColor,
        fontFamily: baseFont,
        fontSize,
        lineHeight,
        includeFontPadding: false,
        fontVariant: ["tabular-nums"],
        textAlign: textAlignFrom(align),
      }}
    >
      {cell.runs.length === 0
        ? " "
        : keyedRuns(cell.runs).map(({ key, run }) => {
            const color = run.tone
              ? tones[run.tone].fg
              : run.href
                ? textStyle.linkColor
                : run.code
                  ? textStyle.inlineCodeColor
                  : baseColor;
            const fontFamily = run.code
              ? MONO_FONT
              : run.bold || run.tone || isHeader
                ? textStyle.boldFontFamily
                : textStyle.fontFamily;
            return (
              <Text
                key={key}
                onPress={run.href && onLinkPress ? () => onLinkPress(run.href!) : undefined}
                style={{
                  color,
                  fontFamily,
                  fontSize: run.code ? Math.max(10.5, fontSize - 1) : fontSize,
                  fontStyle: run.italic ? "italic" : "normal",
                }}
              >
                {run.text}
              </Text>
            );
          })}
    </Text>
  );
}

/** Responsive mobile GFM table: 2..4 cols fit width, 5+ cols pin col 0 with card toggle. */
export function RubatoTableBlock(props: {
  readonly segment: RubatoTableSegment;
  readonly textStyle: NativeMarkdownTextStyle;
  readonly onLinkPress?: (href: string) => void;
}) {
  const { segment, textStyle, onLinkPress } = props;
  const ko = useLocale().startsWith("ko");
  const tones = useTonePalette();
  const theme = useUniwindTheme();
  const [measuredWidth, setMeasuredWidth] = useState(0);
  const [viewMode, setViewMode] = useState<"table" | "cards">("table");
  const { fontScale } = useWindowDimensions();
  const fontSize = Math.max(11.5, Math.round(textStyle.fontSize * 0.82 * 10) / 10);
  const lineHeight = Math.round(fontSize * 1.42);
  const scaledSize = fontSize * fontScale;
  const effectiveWidth = Math.floor(measuredWidth - 2 * StyleSheet.hairlineWidth);
  const [full, setFull] = useState(false);
  const inlineRows = useMemo(() => segment.rows.slice(0, INLINE_TABLE_ROWS), [segment.rows]);
  const [rowHeights, setRowHeights] = useState<Record<number, { left: number; right: number }>>({});
  const [measures, setMeasures] = useState({ effectiveWidth, scaledSize });
  // Stretched rows report their old minimum after a resize. Drop both sides together.
  if (measures.effectiveWidth !== effectiveWidth || measures.scaledSize !== scaledSize) {
    setMeasures({ effectiveWidth, scaledSize });
    setRowHeights({});
  }

  const layout = useMemo(
    () => computeMobileTableLayout(segment.headers, inlineRows, effectiveWidth, scaledSize),
    [segment.headers, inlineRows, effectiveWidth, scaledSize],
  );

  const pending = useRef<HeightBatch>({});
  const frame = useRef<number | null>(null);
  useLayoutEffect(() => () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
    pending.current = {};
  }, [effectiveWidth, scaledSize, inlineRows]);
  const reportRowHeight = useCallback((index: number, side: "left" | "right", height: number) => {
    if (height <= 0) return;
    (pending.current[index] ??= {})[side] = Math.ceil(height);
    if (frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      const batch = pending.current;
      pending.current = {};
      setRowHeights(previous => mergeTableHeights(previous, batch));
    });
  }, []);

  const rowMinHeight = (rowIdx: number): number | undefined => {
    const entry = rowHeights[rowIdx];
    if (!entry) return undefined;
    const max = Math.max(entry.left, entry.right);
    return max > 0 ? max : undefined;
  };

  const fullRow = (row: readonly TableCell[], index: number) => (
    <View style={styles.row}>
      {row.map((cell, column) => (
        <View key={cellKey(`modal${index}`, cell, column)} style={[styles.cell, {width: Math.max(152, 12 * scaledSize),
          borderColor: textStyle.dividerColor, borderWidth: StyleSheet.hairlineWidth}]}>
          <TableCellText cell={cell} textStyle={textStyle} tones={tones} fontSize={fontSize} lineHeight={lineHeight}
            isHeader={index < 0 || column === 0} align={segment.alignments[column]} onLinkPress={onLinkPress} />
        </View>
      ))}
    </View>
  );
  const toggleButtonBg = theme["--color-secondary"];
  const toggleButtonBorder = theme["--color-secondary-border"];
  const toggleButtonText = theme["--color-primary-text"];
  const toggleLabel = viewMode === "table" ? (ko ? "카드로 보기" : "Show as cards") : ko ? "표로 보기" : "Show as table";
  const scroll = layout.mode === "sticky" && layout.firstColumnWidth + layout.scrollContentWidth > effectiveWidth;
  const toolbarStatus =
    viewMode === "table"
      ? ko
        ? `${segment.headers.length}열 표${scroll ? " · 좌우로 밀기" : ""}`
        : `${segment.headers.length} columns${scroll ? " · swipe sideways" : ""}`
      : ko
        ? `${segment.rows.length}개 항목 · 카드 보기`
        : `${segment.rows.length} rows · cards`;

  return (
    <View
      style={styles.root}
      onLayout={(event) => {
        const w = Math.floor(event.nativeEvent.layout.width);
        if (w > 0 && w !== measuredWidth) setMeasuredWidth(w);
      }}
    >
      {measuredWidth > 0 && layout.mode === "sticky" ? (
        <View style={styles.toolbar}>
          <Text
            style={{
              color: textStyle.mutedColor,
              fontFamily: textStyle.fontFamily,
              fontSize: 11.5,
              includeFontPadding: false,
              fontVariant: ["tabular-nums"],
              flexShrink: 1,
            }}
          >
            {toolbarStatus}
          </Text>
          <Pressable
            onPress={() => setViewMode((m) => (m === "table" ? "cards" : "table"))}
            accessibilityRole="button"
            accessibilityLabel={toggleLabel}
            style={[
              styles.toggleButton,
              { backgroundColor: toggleButtonBg, borderColor: toggleButtonBorder },
            ]}
          >
            <Text
              style={{
                color: toggleButtonText,
                fontFamily: textStyle.boldFontFamily,
                fontSize: 11.5,
                includeFontPadding: false,
              }}
            >
              {toggleLabel}
            </Text>
          </Pressable>
        </View>
      ) : null}

      {measuredWidth === 0 ? null : layout.mode === "fit" ? (
        <View
          style={[
            styles.tableBox,
            {
              borderColor: textStyle.dividerColor,
              backgroundColor: "transparent",
            },
          ]}
        >
          <View
            style={[
              styles.row,
              {
                backgroundColor: textStyle.codeBlockBackgroundColor,
                borderBottomColor: textStyle.dividerColor,
                borderBottomWidth: StyleSheet.hairlineWidth,
              },
            ]}
          >
            {segment.headers.map((cell, colIdx) => (
              <View
                key={cellKey("fh", cell, colIdx)}
                style={[
                  styles.cell,
                  {
                    width: layout.columnWidths[colIdx],
                    borderLeftColor: textStyle.dividerColor,
                    borderLeftWidth: colIdx === 0 ? 0 : StyleSheet.hairlineWidth,
                  },
                ]}
              >
                <TableCellText
                  cell={cell}
                  textStyle={textStyle}
                  tones={tones}
                  fontSize={Math.max(11, fontSize - 0.5)}
                  lineHeight={lineHeight}
                  isHeader
                  align={segment.alignments[colIdx]}
                  onLinkPress={onLinkPress}
                />
              </View>
            ))}
          </View>

          {inlineRows.map((row, rowIdx) => (
            <View
              key={rowKey("fr", row, rowIdx)}
              style={[
                styles.row,
                {
                  borderTopColor: textStyle.dividerColor,
                  borderTopWidth: rowIdx === 0 ? 0 : StyleSheet.hairlineWidth,
                },
              ]}
            >
              {row.map((cell, colIdx) => (
                <View
                  key={cellKey(`fc${rowIdx}`, cell, colIdx)}
                  style={[
                    styles.cell,
                    {
                      width: layout.columnWidths[colIdx],
                      borderLeftColor: textStyle.dividerColor,
                      borderLeftWidth: colIdx === 0 ? 0 : StyleSheet.hairlineWidth,
                    },
                  ]}
                >
                  <TableCellText
                    cell={cell}
                    textStyle={textStyle}
                    tones={tones}
                    fontSize={fontSize}
                    lineHeight={lineHeight}
                    isHeader={colIdx === 0}
                    align={segment.alignments[colIdx]}
                    onLinkPress={onLinkPress}
                  />
                </View>
              ))}
            </View>
          ))}
        </View>
      ) : viewMode === "table" ? (
        <View
          style={[
            styles.tableBox,
            {
              borderColor: textStyle.dividerColor,
              flexDirection: "row",
            },
          ]}
        >
          <View
            style={{
              width: layout.firstColumnWidth,
              borderRightColor: textStyle.dividerColor,
              borderRightWidth: StyleSheet.hairlineWidth,
              backgroundColor: textStyle.codeBlockBackgroundColor,
            }}
          >
            <View
              onLayout={(e) => reportRowHeight(0, "left", e.nativeEvent.layout.height)}
              style={[
                styles.cell,
                {
                  minHeight: rowMinHeight(0),
                  borderBottomColor: textStyle.dividerColor,
                  borderBottomWidth: StyleSheet.hairlineWidth,
                },
              ]}
            >
              <TableCellText
                cell={segment.headers[0]!}
                textStyle={textStyle}
                tones={tones}
                fontSize={Math.max(11, fontSize - 0.5)}
                lineHeight={lineHeight}
                isHeader
                align={segment.alignments[0]}
                onLinkPress={onLinkPress}
              />
            </View>
            {inlineRows.map((row, rowIdx) => (
              <View
                key={rowKey("sl", row, rowIdx)}
                onLayout={(e) => reportRowHeight(rowIdx + 1, "left", e.nativeEvent.layout.height)}
                style={[
                  styles.cell,
                  {
                    minHeight: rowMinHeight(rowIdx + 1),
                    borderTopColor: textStyle.dividerColor,
                    borderTopWidth: rowIdx === 0 ? 0 : StyleSheet.hairlineWidth,
                  },
                ]}
              >
                <TableCellText
                  cell={row[0]!}
                  textStyle={textStyle}
                  tones={tones}
                  fontSize={fontSize}
                  lineHeight={lineHeight}
                  isHeader
                  align={segment.alignments[0]}
                  onLinkPress={onLinkPress}
                />
              </View>
            ))}
          </View>

          <ScrollableColumns scroll={scroll}>
            <View style={{ width: layout.scrollContentWidth }}>
              <View
                onLayout={(e) => reportRowHeight(0, "right", e.nativeEvent.layout.height)}
                style={[
                  styles.row,
                  {
                    minHeight: rowMinHeight(0),
                    backgroundColor: textStyle.codeBlockBackgroundColor,
                    borderBottomColor: textStyle.dividerColor,
                    borderBottomWidth: StyleSheet.hairlineWidth,
                  },
                ]}
              >
                {segment.headers.slice(1).map((cell, idx) => (
                  <View
                    key={cellKey("sh", cell, idx)}
                    style={[
                      styles.cell,
                      {
                        width: layout.otherColumnWidths[idx],
                        borderLeftColor: textStyle.dividerColor,
                        borderLeftWidth: idx === 0 ? 0 : StyleSheet.hairlineWidth,
                      },
                    ]}
                  >
                    <TableCellText
                      cell={cell}
                      textStyle={textStyle}
                      tones={tones}
                      fontSize={Math.max(11, fontSize - 0.5)}
                      lineHeight={lineHeight}
                      isHeader
                      align={segment.alignments[idx + 1]}
                      onLinkPress={onLinkPress}
                    />
                  </View>
                ))}
              </View>

              {inlineRows.map((row, rowIdx) => (
                <View
                  key={rowKey("sr", row, rowIdx)}
                  onLayout={(e) => reportRowHeight(rowIdx + 1, "right", e.nativeEvent.layout.height)}
                  style={[
                    styles.row,
                    {
                      minHeight: rowMinHeight(rowIdx + 1),
                      borderTopColor: textStyle.dividerColor,
                      borderTopWidth: rowIdx === 0 ? 0 : StyleSheet.hairlineWidth,
                    },
                  ]}
                >
                  {row.slice(1).map((cell, idx) => (
                    <View
                      key={cellKey(`sc${rowIdx}`, cell, idx)}
                      style={[
                        styles.cell,
                        {
                          width: layout.otherColumnWidths[idx],
                          borderLeftColor: textStyle.dividerColor,
                          borderLeftWidth: idx === 0 ? 0 : StyleSheet.hairlineWidth,
                        },
                      ]}
                    >
                      <TableCellText
                        cell={cell}
                        textStyle={textStyle}
                        tones={tones}
                        fontSize={fontSize}
                        lineHeight={lineHeight}
                        align={segment.alignments[idx + 1]}
                        onLinkPress={onLinkPress}
                      />
                    </View>
                  ))}
                </View>
              ))}
            </View>
          </ScrollableColumns>
        </View>
      ) : (
        <View style={styles.cards}>
          {inlineRows.map((row, rowIdx) => {
            const titleCell = row[0]!;
            const toneIdx = row.findIndex((c, idx) => idx > 0 && c.tone !== undefined);
            const toneCell = toneIdx > 0 ? row[toneIdx] : undefined;
            const tonePalette = toneCell?.tone ? tones[toneCell.tone] : null;

            return (
              <View
                key={rowKey("card", row, rowIdx)}
                style={[
                  styles.card,
                  {
                    borderColor: textStyle.dividerColor,
                    backgroundColor: textStyle.codeBlockBackgroundColor,
                  },
                ]}
              >
                <View style={[styles.cardHeader, { borderBottomColor: textStyle.dividerColor }]}>
                  <View style={{ flex: 1 }}>
                    <TableCellText
                      cell={titleCell}
                      textStyle={textStyle}
                      tones={tones}
                      fontSize={fontSize + 1}
                      lineHeight={lineHeight + 2}
                      isHeader
                      onLinkPress={onLinkPress}
                    />
                  </View>
                  {toneCell && tonePalette ? (
                    <View style={[styles.toneBadge, { backgroundColor: tonePalette.bg }]}>
                      <Text
                        style={{
                          color: tonePalette.fg,
                          fontFamily: textStyle.boldFontFamily,
                          fontSize: 11,
                          includeFontPadding: false,
                        }}
                      >
                        {toneCell.plainText}
                      </Text>
                    </View>
                  ) : null}
                </View>

                <View style={styles.cardBody}>
                  {row.map((cell, colIdx) => {
                    if (colIdx === 0 || colIdx === toneIdx) return null;
                    const headerLabel = segment.headers[colIdx]?.plainText ?? "";
                    const half = cardFieldFitsHalf(headerLabel, cell.plainText, effectiveWidth, scaledSize);
                    return (
                      <View
                        key={cellKey(`cf${rowIdx}`, cell, colIdx)}
                        style={half ? styles.cardFieldHalf : styles.cardFieldFull}
                      >
                        {headerLabel ? (
                          <Text
                            style={{
                              color: textStyle.mutedColor,
                              fontFamily: textStyle.fontFamily,
                              fontSize: 11,
                              includeFontPadding: false,
                              marginBottom: 2,
                            }}
                          >
                            {headerLabel}
                          </Text>
                        ) : null}
                        <TableCellText
                          cell={cell}
                          textStyle={textStyle}
                          tones={tones}
                          fontSize={fontSize}
                          lineHeight={lineHeight}
                          onLinkPress={onLinkPress}
                        />
                      </View>
                    );
                  })}
                </View>
              </View>
            );
          })}
        </View>
      )}
      {segment.rows.length > INLINE_TABLE_ROWS ? (
        <Pressable accessibilityRole="button" onPress={() => setFull(true)} style={{paddingVertical: 12}}>
          <Text style={{color: toggleButtonText}}>{ko ? `${segment.rows.length}행 모두 보기` : `Show all ${segment.rows.length} rows`}</Text>
        </Pressable>
      ) : null}
      {full ? <Modal visible animationType="slide" onRequestClose={() => setFull(false)}>
        <SafeAreaView style={{flex: 1, backgroundColor: theme["--color-sheet"]}}>
          <Pressable accessibilityRole="button" onPress={() => setFull(false)} style={{alignSelf: "flex-end", padding: 14}}>
            <Text style={{color: toggleButtonText}}>{ko ? "완료" : "Done"}</Text>
          </Pressable>
          <ScrollView horizontal nestedScrollEnabled>
            <View>
              {fullRow(segment.headers, -1)}
              <FlatList data={segment.rows} windowSize={7} nestedScrollEnabled
                keyExtractor={(row, index) => rowKey("full", row, index)} renderItem={({item, index}) => fullRow(item, index)} />
            </View>
          </ScrollView>
        </SafeAreaView>
      </Modal> : null}
    </View>
  );
}

/** Native collapsible `<details>` block for mobile (reply-visuals-edits.mjs). */
export function RubatoDetailsBlock(props: {
  readonly segment: RubatoDetailsSegment;
  readonly textStyle: NativeMarkdownTextStyle;
  readonly renderBody: (markdown: string) => ReactNode;
}) {
  const { segment, textStyle, renderBody } = props;
  const ko = useLocale().startsWith("ko");
  const [open, setOpen] = useState(segment.defaultOpen);
  const summaryLabel = segment.summary || (ko ? "자세히" : "Details");

  return (
    <View
      style={[
        styles.detailsBox,
        {
          borderColor: textStyle.dividerColor,
          backgroundColor: textStyle.codeBlockBackgroundColor,
        },
      ]}
    >
      <Pressable
        onPress={() => setOpen((prev) => !prev)}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        style={styles.detailsSummary}
      >
        <Text
          style={{
            color: textStyle.mutedColor,
            fontFamily: textStyle.fontFamily,
            fontSize: textStyle.fontSize * 0.85,
            width: 16,
          }}
        >
          {open ? "▾" : "▸"}
        </Text>
        <Text
          style={{
            flex: 1,
            color: textStyle.strongColor,
            fontFamily: textStyle.boldFontFamily,
            fontSize: textStyle.fontSize * 0.92,
            lineHeight: textStyle.lineHeight * 0.92,
          }}
        >
          {summaryLabel}
        </Text>
      </Pressable>
      {open && segment.body.length > 0 ? (
        <View style={[styles.detailsBody, { borderTopColor: textStyle.dividerColor }]}>
          {renderBody(segment.body)}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    alignSelf: "stretch",
    width: "100%",
    minWidth: 0,
    marginVertical: 4,
    gap: 6,
  },
  toolbar: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
    alignItems: "center",
    justifyContent: "space-between",
  },
  toggleButton: {
    maxWidth: "100%",
    minHeight: 32,
    justifyContent: "center",
    marginLeft: "auto",
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 6,
    borderWidth: StyleSheet.hairlineWidth,
  },
  tableBox: {
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  row: {
    flexDirection: "row",
    alignItems: "stretch",
  },
  cell: {
    paddingHorizontal: 7,
    paddingVertical: 7,
    justifyContent: "flex-start",
  },
  cards: {
    gap: 8,
  },
  card: {
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 11,
    gap: 8,
  },
  cardHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    paddingBottom: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  toneBadge: {
    maxWidth: "46%",
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 5,
  },
  cardBody: {
    flexDirection: "row",
    flexWrap: "wrap",
    rowGap: 8,
    columnGap: 10,
  },
  cardFieldHalf: {
    flexBasis: "45%",
    flexGrow: 1,
  },
  cardFieldFull: {
    width: "100%",
  },
  detailsBox: {
    borderRadius: 10,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
    marginVertical: 4,
  },
  detailsSummary: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 11,
    paddingVertical: 9,
    gap: 4,
  },
  detailsBody: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 11,
    paddingVertical: 9,
  },
});
