import {
  chooseAll, chooseEdit, compareProposal, inlineProposal, reviewCopy, reviewDecision, reviewGroups, reviewItems, shouldUseBlockDiff,
  type ProposalDecision, type ProposalDraft, type ProposalEdit,
} from "@t3tools/shared/rubatoProposal";
import { Image } from "expo-image";
import { useLocale } from "gt-react-native";
import { useMemo, useRef, useState } from "react";
import { ActivityIndicator, Modal, Platform, Pressable, ScrollView, StyleSheet, TextInput, useWindowDimensions, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useUniwindTheme } from "../../lib/useUniwindTheme";
import { copyFor } from "./copy";
import type { Proposal } from "./proposalModel";

type TextProposal = Extract<Proposal, { kind: "piece" }>;
const edge = StyleSheet.hairlineWidth;

function CardButton({ label, primary, disabled, onPress }: {
  label: string; primary?: boolean; disabled?: boolean; onPress: () => void;
}) {
  return (
    <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress} style={{ opacity: disabled ? 0.5 : 1 }}
      className={primary ? "min-h-11 max-w-full justify-center rounded-full bg-primary px-5 py-1.5 active:opacity-80" : "min-h-11 max-w-full justify-center px-1 py-1.5 active:opacity-60"}>
      <Text className={primary ? "text-center font-semibold text-[17px] tabular-nums text-primary-foreground" : "text-center text-[15px] text-primary-text"}>{label}</Text>
    </Pressable>
  );
}

function Reason({ label, hint, value, change, busy }: {
  label: string; hint: string; value: string; change: (text: string) => void; busy: boolean;
}) {
  const theme = useUniwindTheme();
  return <TextInput accessibilityLabel={`${label} · ${hint}`} multiline editable={!busy} value={value} onChangeText={change}
    placeholder={hint} placeholderTextColor={theme["--color-placeholder"]}
    className="mt-2 rounded-xl bg-secondary px-3 py-2.5 text-[16px] text-foreground" style={{ minHeight: 44, maxHeight: 112 }} />;
}

export function ProposalCard(props: {
  proposal: Proposal; name?: string | undefined; busy: boolean; onOpen: () => void; onApply: () => void;
  onMore: () => void; onDecline: (reason: string) => void;
}) {
  const { proposal, busy } = props;
  const locale = useLocale();
  const copy = copyFor(locale);
  const words = reviewCopy(locale, props.name);
  const [reason, setReason] = useState("");
  if (proposal.status === "superseded") return null;
  const open = proposal.status === "open";
  if (proposal.kind === "piece") return (
    <Pressable accessibilityRole="button" onPress={props.onOpen}
      className="flex-row items-center gap-2 self-start rounded-2xl border-border bg-grouped-card px-4 py-4 active:opacity-80"
      style={{ width: "100%", maxWidth: 326, borderWidth: edge }}>
      <View className="flex-1 gap-1.5">
        <Text className="text-[17px] font-semibold text-foreground">{words.card}</Text>
        <Text className="text-[13px] tabular-nums text-foreground-muted">{words.summary(proposal)}</Text>
      </View>
      <View className="flex-row items-center gap-0.5">
        <Text className="text-[16px] font-medium text-primary-text">{open ? words.review : words.result}</Text>
        <SymbolView name="chevron.right" size={14} tintColorClassName="text-primary-text" />
      </View>
    </Pressable>
  );
  return (
    <View className="self-stretch gap-2 rounded-[18px] border-border bg-grouped-card px-3.5 py-3" style={{ borderWidth: edge }}>
      <Text className="text-[13px] text-foreground-muted">{proposal.label}</Text>
      {proposal.image ? <View className="items-center py-1">
        <Image source={{ uri: proposal.image }} contentFit={proposal.kind === "icon" ? "contain" : "cover"}
          style={proposal.kind === "icon" ? { width: 24, height: 24 } : { width: 132, height: 132, borderRadius: 66 }} accessibilityIgnoresInvertColors />
      </View> : null}
      {open ? <>
        <Reason label={copy.keepAsIs} hint={words.reason} value={reason} change={setReason} busy={busy} />
        <View className="flex-row flex-wrap items-center justify-between gap-2">
          {busy ? <ActivityIndicator /> : <CardButton label={copy.keepAsIs} onPress={() => props.onDecline(reason.trim())} />}
          <CardButton label={copy.more} disabled={busy} onPress={props.onMore} />
          <CardButton label={proposal.kind === "avatar" ? copy.pictureApply : copy.apply} primary disabled={busy} onPress={props.onApply} />
        </View>
      </> : <Text className="text-[15px] text-foreground-muted">{proposal.status === "applied" ? copy.applied : copy.declined}{proposal.reason && ` · ${proposal.reason}`}</Text>}
    </View>
  );
}

function Diff({ item, checked }: { item: ProposalEdit; checked: boolean }) {
  const { prefix, suffix, removed, added } = useMemo(() => inlineProposal(item), [item]);
  return (
    <View className="gap-1">
      <View className="flex-row gap-2">
        <Text className="text-foreground-muted">−</Text>
        <Text className={checked ? "flex-1 text-[16px] leading-[23px] text-foreground-muted" : "flex-1 text-[16px] leading-[23px] text-foreground"}>
          {prefix}<Text className={checked ? "line-through text-foreground-muted" : "text-foreground"}>{removed}</Text>{suffix}
        </Text>
      </View>
      <View className="flex-row gap-2">
        <Text className={checked ? "text-primary-text" : "text-foreground-muted"}>+</Text>
        <Text className={checked ? "flex-1 text-[16px] leading-[23px] text-foreground" : "flex-1 text-[16px] leading-[23px] text-foreground-muted"}>
          {prefix}<Text className={checked ? "font-medium text-primary-text" : "text-foreground-muted"}>{added}</Text>{suffix}
        </Text>
      </View>
    </View>
  );
}

function BlockDiff({ item, checked, words }: { item: ProposalEdit; checked: boolean; words: ReturnType<typeof reviewCopy> }) {
  const [showFull, setShowFull] = useState(false);
  const [expanded, setExpanded] = useState<Record<number, boolean>>({});
  const comparison = useMemo(() => compareProposal(item.before, item.after), [item.before, item.after]);
  const isWhole = item.mode === "rewrite" || item.before === "";
  const toggleLabel = showFull ? words.showDiff : isWhole ? words.showFull : words.showExcerpt;
  return (
    <View className="gap-2">
      <View className="flex-row items-center justify-between gap-2">
        <Text className="text-[12px] font-medium text-foreground-muted">
          {item.mode === "rewrite" ? words.rewriteBadge : item.before === "" ? words.emptyPiece : ""}
        </Text>
        <Pressable accessibilityRole="button" onPress={() => setShowFull((value) => !value)}>
          <Text className="text-[13px] font-medium text-primary-text">{toggleLabel}</Text>
        </Pressable>
      </View>
      {showFull ? (
        <Text className="rounded-xl bg-secondary p-3 text-[15px] leading-[22px] text-foreground">{item.after}</Text>
      ) : (
        <View className="gap-1.5">
          {comparison.changes.map((change, index) => {
            if (change.kind === "unchanged") {
              const isOpen = expanded[index] === true;
              return (
                <View key={`u-${index}`} className="gap-1">
                  <Pressable accessibilityRole="button" onPress={() => setExpanded((prev) => ({ ...prev, [index]: !isOpen }))}>
                    <Text className="text-[13px] text-foreground-muted">
                      {isOpen ? words.hideUnchanged(change.blocks.length) : words.unchangedBlocks(change.blocks.length)}
                    </Text>
                  </Pressable>
                  {isOpen && (
                    <Text className="rounded-lg bg-secondary p-2 text-[14px] leading-[20px] text-foreground-muted">
                      {change.blocks.map((block) => block.source).join("\n\n")}
                    </Text>
                  )}
                </View>
              );
            }
            if (change.kind === "removed") {
              return (
                <View key={`r-${index}`} className="flex-row gap-2">
                  <Text className="text-foreground-muted">−</Text>
                  <Text className={checked ? "flex-1 text-[15px] leading-[22px] line-through text-foreground-muted" : "flex-1 text-[15px] leading-[22px] text-foreground"}>
                    {change.before.source}
                  </Text>
                </View>
              );
            }
            if (change.kind === "added") {
              return (
                <View key={`a-${index}`} className="flex-row gap-2">
                  <Text className={checked ? "text-primary-text" : "text-foreground-muted"}>+</Text>
                  <Text className={checked ? "flex-1 text-[15px] leading-[22px] font-medium text-primary-text" : "flex-1 text-[15px] leading-[22px] text-foreground-muted"}>
                    {change.after.source}
                  </Text>
                </View>
              );
            }
            return (
              <View key={`m-${index}`} className="gap-1">
                <View className="flex-row gap-2">
                  <Text className="text-foreground-muted">−</Text>
                  <Text className={checked ? "flex-1 text-[15px] leading-[22px] line-through text-foreground-muted" : "flex-1 text-[15px] leading-[22px] text-foreground"}>
                    {change.before.source}
                  </Text>
                </View>
                <View className="flex-row gap-2">
                  <Text className={checked ? "text-primary-text" : "text-foreground-muted"}>+</Text>
                  <Text className={checked ? "flex-1 text-[15px] leading-[22px] font-medium text-primary-text" : "flex-1 text-[15px] leading-[22px] text-foreground-muted"}>
                    {change.after.source}
                  </Text>
                </View>
              </View>
            );
          })}
        </View>
      )}
    </View>
  );
}

// Mounted above the recycled timeline. Drafts belong to the room, not the row or native Modal.
export function ProposalReview(props: {
  proposal: TextProposal; name?: string | undefined; busy: boolean; initialDraft?: ProposalDraft | undefined;
  onDraft: (draft: ProposalDraft) => void; onDecide: (decision: ProposalDecision) => void; onClose: () => void; onAskAgain: () => void;
}) {
  const { proposal, busy } = props;
  const locale = useLocale();
  const copy = copyFor(locale);
  const words = reviewCopy(locale, props.name);
  const [draft, setDraft] = useState<ProposalDraft>(props.initialDraft ?? {});
  const change = (next: ProposalDraft) => { setDraft(next); props.onDraft(next); };
  const items = reviewItems(proposal);
  const revision = items.map(item => item.id).join(":");
  const [opened] = useState(revision);
  const revised = opened !== revision;
  const decision = reviewDecision(items, draft);
  const all = decision.declineIds.length === 0;
  const open = proposal.status === "open";
  const [visible, setVisible] = useState(true);
  const pending = useRef<(() => void) | null>(null);
  const insets = useSafeAreaInsets();
  const { width, fontScale } = useWindowDimensions();
  const stackChrome = fontScale >= 1.3 || width < 360;
  const dismissed = () => { props.onClose(); pending.current?.(); pending.current = null; };
  const close = (focus?: () => void) => {
    pending.current = focus ?? null;
    setVisible(false);
    // iOS cannot focus the room editor until the native sheet has finished sliding out.
    if (Platform.OS !== "ios") dismissed();
  };
  return (
    <Modal visible={visible} presentationStyle="fullScreen" animationType="slide" onRequestClose={() => close()} onDismiss={dismissed}>
      <View className="flex-1 bg-sheet-solid" style={{ paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }}>
        {stackChrome && open ? (
          <View className="gap-1.5 px-4 py-2">
            <View className="min-h-12 flex-row items-center justify-between gap-2">
              <Pressable accessibilityRole="button" accessibilityLabel={copy.close}
                className="size-11 shrink-0 items-center justify-center rounded-full bg-secondary" onPress={() => close()}>
                <SymbolView name="xmark" size={17} tintColorClassName="text-foreground" />
              </Pressable>
              <View className="min-w-0 shrink items-end">
                <CardButton label={all ? words.clear : words.select} disabled={busy}
                  onPress={() => change(chooseAll(draft, items, !all))} />
              </View>
            </View>
            <Text className="px-1 font-semibold text-[17px] text-foreground">{words.title}</Text>
          </View>
        ) : (
          <View className="min-h-16 flex-row items-center gap-2 px-4 py-2">
            <View className="min-w-0 flex-1 items-start"><Pressable accessibilityRole="button" accessibilityLabel={copy.close}
              className="size-11 items-center justify-center rounded-full bg-secondary" onPress={() => close()}>
              <SymbolView name="xmark" size={17} tintColorClassName="text-foreground" />
            </Pressable></View>
            <Text className="shrink text-center font-semibold text-[17px] text-foreground" numberOfLines={2}>{open ? words.title : words.done}</Text>
            <View className="min-w-0 flex-1 items-end">{open && <CardButton label={all ? words.clear : words.select} disabled={busy}
              onPress={() => change(chooseAll(draft, items, !all))} />}</View>
          </View>
        )}
        <ScrollView className="flex-1" contentContainerStyle={{ paddingHorizontal: 21, paddingBottom: 16, gap: 18 }}
          automaticallyAdjustKeyboardInsets keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
          {reviewGroups(items).map(({ piece, edits }) => <View key={piece}>
            <Text accessibilityRole="header" className="font-semibold text-[20px] text-foreground">{piece}</Text>
            {edits.map((item, index) => {
              const checked = open ? draft[item.id]?.checked !== false : item.status === "applied";
              return <View key={item.id} className="pb-3">
                {index > 0 && <View className="ml-[35px] bg-border" style={{ height: edge }} />}
                <Pressable accessibilityRole="checkbox" accessibilityState={{ checked, disabled: !open || busy }} disabled={!open || busy}
                  onPress={() => change(chooseEdit(draft, item.id, !checked))} className="min-h-11 flex-row items-start gap-3 pb-1.5 pt-3">
                  <View className={checked ? "size-[23px] items-center justify-center rounded-full bg-primary" : "size-[23px] rounded-full border-foreground-muted"}
                    style={{ borderWidth: checked ? 0 : 1.35 }}>
                    {checked && <SymbolView name="checkmark" size={15} tintColorClassName="text-primary-foreground" />}
                  </View>
                  <Text className="flex-1 font-semibold text-[17px] leading-[24px] text-foreground">{item.label}</Text>
                </Pressable>
                <View className="ml-[35px]">
                  {item.resetCompanion && (
                    <View className="mb-2 gap-1.5 rounded-lg bg-secondary px-2.5 py-2">
                      <Text className="text-[13px] leading-[18px] text-foreground">{words.migrationNote}</Text>
                      {item.companionBefore ? (
                        <View className="gap-1">
                          <Text className="text-[12px] font-medium text-foreground-muted">{words.companionRemovedLabel}</Text>
                          <Text className="text-[12px] leading-[17px] text-foreground-muted">{item.companionBefore}</Text>
                        </View>
                      ) : null}
                    </View>
                  )}
                  {item.summary && (
                    <Text className="mb-2 text-[13px] leading-[18px] text-foreground-muted">
                      {`${words.summaryLabel}: ${item.summary}`}
                    </Text>
                  )}
                  {shouldUseBlockDiff(item) ? <BlockDiff item={item} checked={checked} words={words} /> : <Diff item={item} checked={checked} />}
                  {open && !checked && <Reason label={item.label} hint={words.reason} value={draft[item.id]?.reason ?? ""}
                    change={text => change(chooseEdit(draft, item.id, false, text))} busy={busy} />}
                  {!open && <Text className="mt-2 text-[13px] text-foreground-muted">
                    {checked ? words.applied : item.status === "stale" ? copy.textChanged : words.kept}{item.reason && ` · ${item.reason}`}
                  </Text>}
                </View>
              </View>;
            })}
          </View>)}
        </ScrollView>
        {(open || proposal.status === "stale") && <View
          className={stackChrome ? "gap-2.5 border-border px-5 py-3" : "flex-row flex-wrap items-center justify-between gap-x-3 gap-y-2 border-border px-5 py-3"}
          style={{ borderTopWidth: edge }}>
          <Text accessibilityLiveRegion="polite" className={stackChrome ? "text-[13px] tabular-nums text-foreground-muted" : "min-w-0 flex-1 text-[13px] tabular-nums text-foreground-muted"}>
            {!open ? copy.stale : revised ? words.reopen : words.selection(decision)}
          </Text>
          {busy ? <ActivityIndicator /> : open ? <View className={stackChrome ? "self-stretch" : "max-w-full shrink"}>
            <CardButton primary disabled={revised} label={words.confirm(decision.applyIds.length)} onPress={() => props.onDecide(decision)} />
          </View> : <View className={stackChrome ? "self-stretch" : "max-w-full shrink"}>
            <CardButton label={copy.askAgain} onPress={() => close(props.onAskAgain)} />
          </View>}
        </View>}
      </View>
    </Modal>
  );
}
