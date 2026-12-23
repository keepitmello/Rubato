import { compareProposal, type ProposalChange } from "@t3tools/shared/rubatoProposal";
import { Image } from "expo-image";
import { useLocale } from "gt-react-native";
import { useMemo, useRef, useState } from "react";
import { ActivityIndicator, Modal, Platform, Pressable, ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { BubbleMarkdown } from "./BubbleMarkdown";
import { copyFor } from "./copy";
import type { Proposal } from "./proposalModel";

type TextProposal = Extract<Proposal, { kind: "piece" }>;
type Body = { readonly fontSize: number; readonly lineHeight: number };
type Actions = {
  readonly busy: boolean;
  readonly onApply: () => void;
  readonly onMore: () => void;
  readonly onDecline: () => void;
  readonly onAskAgain: () => void;
};

function CardButton(props: {
  readonly label: string;
  readonly kind: "primary" | "secondary" | "plain";
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  const shell =
    props.kind === "primary"
      ? "min-h-11 justify-center rounded-full bg-primary px-4 active:opacity-80"
      : props.kind === "secondary"
        ? "min-h-11 justify-center rounded-full border-border px-3 active:opacity-70"
        : "min-h-11 justify-center px-1 active:opacity-60";
  const text =
    props.kind === "primary"
      ? "font-t3-bold text-[14px] text-primary-foreground"
      : props.kind === "secondary"
        ? "font-t3-bold text-[14px] text-foreground"
        : "text-[14px] text-foreground-muted";
  return (
    <Pressable accessibilityRole="button" disabled={props.disabled} onPress={props.onPress} className={shell}
      style={props.kind === "secondary" ? { borderWidth: StyleSheet.hairlineWidth } : undefined}>
      <Text className={text}>{props.label}</Text>
    </Pressable>
  );
}

function statusLabel(status: Proposal["status"], copy: ReturnType<typeof copyFor>) {
  if (status === "open") return copy.open;
  if (status === "stale") return copy.textChanged;
  if (status === "applied") return `✓ ${copy.applied}`;
  return copy.declined;
}

function ProposalActions(props: Actions & { proposal: Proposal }) {
  const copy = copyFor(useLocale());
  const { proposal, busy } = props;
  if (proposal.status === "stale") return (
    <View className="flex-row flex-wrap items-center justify-between gap-2">
      <Text className="text-[13px] text-foreground-muted">{copy.stale}</Text>
      <CardButton label={copy.askAgain} kind="secondary" onPress={props.onAskAgain} />
    </View>
  );
  if (proposal.status !== "open") return (
    <Text className="py-2 text-[15px] text-foreground-muted">{statusLabel(proposal.status, copy)}</Text>
  );
  return (
    <View className="flex-row flex-wrap items-center justify-between gap-2">
      {busy ? <ActivityIndicator /> : <CardButton label={copy.keepAsIs} kind="plain" onPress={props.onDecline} />}
      <CardButton label={copy.more} kind="secondary" disabled={busy} onPress={props.onMore} />
      <CardButton label={proposal.kind === "avatar" ? copy.pictureApply : copy.apply} kind="primary" disabled={busy} onPress={props.onApply} />
    </View>
  );
}

function TextCard({ proposal, onOpen }: { proposal: TextProposal; onOpen: () => void }) {
  const copy = copyFor(useLocale());
  const { before, after } = proposal;
  const summary = useMemo(() => {
    const { counts } = compareProposal(before, after);
    return [
      counts.modified && `${copy.modified} ${counts.modified}`,
      counts.added && `${copy.added} ${counts.added}`,
      counts.removed && `${copy.removed} ${counts.removed}`,
    ].filter(Boolean).join(" · ") || copy.noChanges;
  }, [before, after, copy]);
  return (
    <Pressable accessibilityRole="button" onPress={onOpen} className="self-start rounded-2xl border-border bg-card px-4 py-3"
      style={{ maxWidth: "88%", borderWidth: StyleSheet.hairlineWidth }}>
      <View className="flex-row items-center gap-1">
        <Text className="mr-2 shrink font-semibold text-foreground" numberOfLines={1}>{proposal.label || copy.proposedChange}</Text>
        <Text className="text-sm font-medium text-primary-text">{statusLabel(proposal.status, copy)}</Text>
        <SymbolView name="chevron.right" size={12} tintColorClassName="text-primary-text" />
      </View>
      <Text className="mt-1 text-sm tabular-nums text-foreground-muted" numberOfLines={1}>{summary}</Text>
    </Pressable>
  );
}

export function ProposalCard(props: Actions & { proposal: Proposal; onOpen: () => void }) {
  const { proposal } = props;
  if (proposal.kind === "piece") return <TextCard proposal={proposal} onOpen={props.onOpen} />;
  return (
    <View className="self-stretch gap-2 rounded-[18px] border-border bg-grouped-card px-3.5 py-3" style={{ borderWidth: StyleSheet.hairlineWidth }}>
      {proposal.label ? <Text numberOfLines={2} className="text-[12px] text-foreground-muted">{proposal.label}</Text> : null}
      <View className="items-center py-1">
        <Image source={{ uri: proposal.image }} contentFit={proposal.kind === "icon" ? "contain" : "cover"}
          style={proposal.kind === "icon" ? { width: 24, height: 24 } : { width: 132, height: 132, borderRadius: 66 }}
          accessibilityIgnoresInvertColors />
      </View>
      <ProposalActions {...props} />
    </View>
  );
}

type Reader = { body: Body; contentWidth: number };

function Change({ change, ...reader }: Reader & { change: ProposalChange }) {
  const copy = copyFor(useLocale());
  const [expanded, setExpanded] = useState(false);
  if (change.kind === "unchanged") {
    const count = change.blocks.length;
    return (
      <View className="gap-3">
        <Pressable accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => setExpanded(!expanded)}
          className="min-h-11 flex-row items-center gap-2">
          <SymbolView name={expanded ? "chevron.down" : "chevron.right"} size={12} tintColorClassName="text-foreground-muted" />
          <Text className="shrink text-[13px] text-foreground-muted">
            {expanded ? copy.hideUnchanged : count === 1 ? copy.showOne : copy.showMany.replace("{count}", String(count))}
          </Text>
          <View className="flex-1 bg-border" style={{ height: StyleSheet.hairlineWidth }} />
        </Pressable>
        {expanded && change.blocks.map((block, i) => <BubbleMarkdown key={i} {...reader} markdown={block.source} />)}
      </View>
    );
  }
  return (
    <View className="gap-2">
      {"before" in change && (
        <View className="gap-2 rounded-2xl bg-danger p-4">
          <Text className="self-start rounded-md bg-card px-2 py-0.5 font-t3-bold text-[13px] text-danger-foreground">{change.kind === "modified" ? copy.before : copy.removed}</Text>
          <BubbleMarkdown body={reader.body} contentWidth={reader.contentWidth - 32} markdown={change.before.source} />
        </View>
      )}
      {"after" in change && (
        <View className="gap-2 rounded-2xl bg-adaptive-emerald-500-a12-a16 p-4">
          <Text className="self-start rounded-md bg-card px-2 py-0.5 font-t3-bold text-[13px] text-adaptive-emerald-700-300">{change.kind === "modified" ? copy.after : copy.added}</Text>
          <BubbleMarkdown body={reader.body} contentWidth={reader.contentWidth - 32} markdown={change.after.source} />
        </View>
      )}
    </View>
  );
}

const pieces = ["preamble", "soul", "identity", "user", "companion", "tools", "delivery", "memory", "coda"] as const;

// Mounted at room level, not in the recycled timeline row. A decision on another device can
// update the footer in place, even if the list has scrolled the original card off screen.
export function ProposalReview(props: Actions & { proposal: TextProposal; body: Body; onClose: () => void }) {
  const copy = copyFor(useLocale());
  const { proposal, body, onClose } = props;
  const { before, after } = proposal;
  const { changes, preview } = useMemo(() => compareProposal(before, after), [before, after]);
  const [full, setFull] = useState(false);
  const [visible, setVisible] = useState(true);
  const pending = useRef<(() => void) | null>(null);
  const insets = useSafeAreaInsets();
  const contentWidth = useWindowDimensions().width - insets.left - insets.right - 40;
  const piece = pieces.find((key) => key === proposal.piece) ?? "prompt";
  const dismissed = () => {
    onClose();
    pending.current?.();
    pending.current = null;
  };
  const close = (focus?: () => void) => {
    pending.current = focus ?? null;
    setVisible(false);
    // iOS cannot focus the room editor until the native sheet has finished sliding out.
    if (Platform.OS !== "ios") dismissed();
  };
  return (
    <Modal visible={visible} presentationStyle="fullScreen" animationType="slide" onRequestClose={() => close()} onDismiss={dismissed}>
      <View className="flex-1 bg-sheet-solid" style={{ paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }}>
        <View className="gap-3 border-border px-5 py-3" style={{ borderBottomWidth: StyleSheet.hairlineWidth }}>
          <View className="flex-row items-center gap-4">
            <View className="flex-1">
              <Text className="font-semibold text-[17px] text-foreground" numberOfLines={2}>{proposal.label || copy.proposedChange}</Text>
              <Text className="text-[13px] text-foreground-muted">{copy[piece]}</Text>
            </View>
            <Pressable accessibilityRole="button" className="min-h-11 min-w-11 items-end justify-center" onPress={() => close()}>
              <Text className="text-primary-text">{copy.close}</Text>
            </Pressable>
          </View>
          <View className="flex-row rounded-xl bg-secondary p-1">
            {[false, true].map((previewTab) => (
              <Pressable key={String(previewTab)} accessibilityRole="tab" accessibilityState={{ selected: full === previewTab }}
                onPress={() => setFull(previewTab)} className={`min-h-9 flex-1 items-center justify-center rounded-lg ${full === previewTab ? "bg-card" : ""}`}>
                <Text className="font-medium text-[15px] text-foreground">{previewTab ? copy.fullPreview : copy.changes}</Text>
              </Pressable>
            ))}
          </View>
        </View>
        <ScrollView key={String(full)} className="flex-1" contentContainerStyle={{ padding: 20, gap: 16 }}>
          {full ? preview.map(({ block, changed }, i) => (
            <View key={i} className="border-adaptive-emerald-700-300" style={{ borderLeftWidth: changed ? StyleSheet.hairlineWidth : 0, paddingLeft: 12 }}>
              <BubbleMarkdown body={body} contentWidth={contentWidth - 12 - StyleSheet.hairlineWidth} markdown={block.source} />
            </View>
          )) : changes.map((change, i) => <Change key={i} body={body} contentWidth={contentWidth} change={change} />)}
          {(full ? preview : changes).length === 0 && <Text className="text-foreground-muted">{full ? copy.noText : copy.noChanges}</Text>}
        </ScrollView>
        <View className="border-border" style={{ borderTopWidth: StyleSheet.hairlineWidth, maxHeight: "35%" }}>
          <ScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingVertical: 10 }}>
            <ProposalActions {...props} onMore={() => close(props.onMore)} onAskAgain={() => close(props.onAskAgain)} />
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}
