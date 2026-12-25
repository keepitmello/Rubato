import type { EnvironmentId } from "@t3tools/contracts";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { confirm } from "../../components/ui/Dialog";
import { KeyboardSheetBody } from "../../components/ui/KeyboardSheetBody";
import { Notice } from "../../components/ui/Notice";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { Sheet } from "../../components/ui/Sheet";
import { isRubatoRequestError } from "../companions/rubatoHttp";
import { memoryApi } from "./memoryApi";
import {
  copyFor,
  formatMemoryDate,
  parseFrontmatter,
  reassembleFrontmatter,
} from "./memoryLogic";
import type { MemoryLang, MemoryListItem } from "./memoryTypes";

export function MemoryDetailSheet(props: {
  readonly environmentId: EnvironmentId;
  readonly item: MemoryListItem;
  readonly lang: MemoryLang;
  readonly onClose: () => void;
  readonly onSaved: (item: MemoryListItem, newRevision?: string) => void;
  readonly onDeleted: (item: MemoryListItem) => void;
}) {
  const copy = copyFor(props.lang);
  const insets = useSafeAreaInsets();
  const { item } = props;
  const [content, setContent] = useState<string | null>(item.preloadedContent ?? null);
  const [revision, setRevision] = useState<string | undefined>(item.revision);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(item.preloadedContent === undefined);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [editing, setEditing] = useState(false);
  const [editRawMode, setEditRawMode] = useState(false);
  const [draft, setDraft] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);

  const loadDetail = useCallback(async () => {
    if (item.preloadedContent !== undefined) {
      setContent(item.preloadedContent);
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError(null);
    setConflict(false);
    try {
      const detail = await memoryApi.file(props.environmentId, item.store, item.path);
      setContent(detail.content);
      setRevision(detail.revision);
      setTruncated(detail.truncated);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : copy.loadFailed);
    }
    setLoading(false);
  }, [props.environmentId, item.store, item.path, item.preloadedContent, copy.loadFailed]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  const parsed = useMemo(() => parseFrontmatter(content ?? ""), [content]);

  const canEdit = !item.readOnly && !truncated && content !== null && !loading;
  const isDirty = useMemo(() => {
    if (!editing || content === null) return false;
    const baseline = editRawMode ? content : parsed.body;
    return draft !== baseline;
  }, [editing, content, editRawMode, draft, parsed.body]);

  const startEdit = () => {
    if (content === null) return;
    setEditRawMode(false);
    setDraft(parsed.body);
    setNote("");
    setActionError(null);
    setConflict(false);
    setEditing(true);
  };

  const toggleRawMode = () => {
    if (content === null) return;
    if (editRawMode) {
      const nextParsed = parseFrontmatter(draft);
      setDraft(nextParsed.body);
      setEditRawMode(false);
    } else {
      setDraft(reassembleFrontmatter(parsed.rawFrontmatter, draft));
      setEditRawMode(true);
    }
  };

  const cancelEdit = () => {
    if (!isDirty) {
      setEditing(false);
      setActionError(null);
      setConflict(false);
      return;
    }
    confirm({
      title: copy.discardTitle,
      message: copy.discardBody,
      cancelText: copy.keepEditing,
      confirmText: copy.discard,
      destructive: true,
      onConfirm: () => {
        setEditing(false);
        setActionError(null);
        setConflict(false);
      },
    });
  };

  const handleSave = async () => {
    if (content === null) return;
    setSaving(true);
    setActionError(null);
    setConflict(false);
    const nextContent = editRawMode
      ? draft
      : reassembleFrontmatter(parsed.rawFrontmatter, draft);
    const message = note.trim() || undefined;
    try {
      const saved = await memoryApi.saveFile(props.environmentId, {
        store: item.store,
        path: item.path,
        content: nextContent,
        message,
        revision,
      });
      setContent(saved.content);
      if (saved.revision !== undefined) setRevision(saved.revision);
      setEditing(false);
      setNote("");
      props.onSaved(item, saved.revision);
    } catch (error) {
      if (isRubatoRequestError(error) && (error.status === 409 || error.code === "memory-conflict")) {
        setConflict(true);
        setActionError(copy.conflictNotice);
      } else {
        setActionError(error instanceof Error ? error.message : copy.saveFailed);
      }
    }
    setSaving(false);
  };

  const handleDelete = () => {
    confirm({
      title: copy.deleteConfirmTitle,
      message: copy.deleteConfirmBody,
      cancelText: copy.cancel,
      confirmText: copy.delete,
      destructive: true,
      onConfirm: () => {
        void (async () => {
          setDeleting(true);
          setActionError(null);
          try {
            await memoryApi.deleteFile(props.environmentId, {
              store: item.store,
              path: item.path,
              revision,
            });
            props.onDeleted(item);
          } catch (error) {
            if (isRubatoRequestError(error) && (error.status === 409 || error.code === "memory-conflict")) {
              setConflict(true);
              setActionError(copy.conflictNotice);
            } else {
              setActionError(error instanceof Error ? error.message : copy.deleteFailed);
            }
          }
          setDeleting(false);
        })();
      },
    });
  };

  const kindLabel = copy.kinds[item.kind];
  const dateLabel = formatMemoryDate(item.updatedAt, Date.now(), props.lang);
  const metaParts = [item.sourceLabel, kindLabel, dateLabel].filter(Boolean);
  const displayBody = parsed.body.trim();

  return (
    <Sheet
      title={editing ? copy.edit : item.sourceLabel}
      onClose={() => {
        if (editing && isDirty) {
          cancelEdit();
          return;
        }
        props.onClose();
      }}
      dismissDisabled={saving || deleting}
    >
      {editing ? (
        <KeyboardSheetBody
          toolbar={
            <View className="flex-1 flex-row items-center justify-between gap-2 pb-1">
              <Button
                tone="text"
                size="compact"
                label={copy.cancel}
                disabled={saving}
                onPress={cancelEdit}
              />
              <Button
                tone="primary"
                size="compact"
                label={saving ? copy.saving : copy.save}
                loading={saving}
                disabled={saving}
                onPress={() => void handleSave()}
              />
            </View>
          }
        >
          <View className="flex-1 gap-3 pt-2">
            {actionError ? <Notice tone="danger" message={actionError} /> : null}
            {conflict ? (
              <Button
                tone="secondary"
                size="compact"
                label={copy.reloadLatest}
                onPress={() => {
                  setEditing(false);
                  void loadDetail();
                }}
              />
            ) : null}
            <View className="flex-row items-center justify-between gap-2">
              <Text textRole="headline" numberOfLines={1} className="min-w-0 flex-1 font-t3-semibold text-foreground">
                {item.title}
              </Text>
              {parsed.rawFrontmatter ? (
                <Pressable
                  accessibilityRole="button"
                  onPress={toggleRawMode}
                  className="active:opacity-70"
                >
                  <Text textRole="caption" className="font-t3-medium text-primary-text">
                    {editRawMode ? copy.editBodyOnly : copy.editRaw}
                  </Text>
                </Pressable>
              ) : null}
            </View>
            <AppTextInput
              value={draft}
              onChangeText={setDraft}
              multiline
              textAlignVertical="top"
              autoCapitalize="none"
              autoCorrect={false}
              editable={!saving}
              className="flex-1 min-h-40 text-sm"
            />
            <AppTextInput
              value={note}
              onChangeText={setNote}
              placeholder={copy.notePlaceholder}
              editable={!saving}
            />
          </View>
        </KeyboardSheetBody>
      ) : (
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          showsVerticalScrollIndicator={false}
          contentContainerClassName="gap-5 px-5 pt-3"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 24) + 24 }}
        >
          <View className="gap-2">
            <Text textRole="title" selectable className="font-t3-bold text-foreground">
              {item.title}
            </Text>
            <Text textRole="footnote" className="text-foreground-muted tabular-nums">
              {metaParts.join(" · ")}
            </Text>
          </View>

          {item.readOnly ? (
            <Notice message={copy.readOnlyNotice} icon="info.circle" />
          ) : null}

          {truncated ? (
            <Notice message={copy.truncatedNotice} icon="exclamationmark.triangle" />
          ) : null}

          {actionError ? <Notice tone="danger" message={actionError} /> : null}
          {conflict ? (
            <Button
              tone="secondary"
              size="compact"
              label={copy.reloadLatest}
              onPress={() => void loadDetail()}
            />
          ) : null}

          {!item.readOnly ? (
            <View className="flex-row gap-3">
              <View className="flex-1">
                <Button
                  tone="secondary"
                  icon="pencil"
                  label={copy.edit}
                  fullWidth
                  disabled={!canEdit || deleting}
                  onPress={startEdit}
                />
              </View>
              <View className="flex-1">
                <Button
                  tone="danger"
                  icon="trash"
                  label={deleting ? copy.deleting : copy.delete}
                  fullWidth
                  loading={deleting}
                  disabled={loading || deleting}
                  onPress={handleDelete}
                />
              </View>
            </View>
          ) : null}

          {loading ? (
            <View className="flex-row items-center gap-2 py-8">
              <AppActivityIndicator />
              <Text textRole="footnote" className="text-foreground-muted">
                {copy.loadingDetail}
              </Text>
            </View>
          ) : loadError ? (
            <View className="gap-3">
              <Notice tone="danger" message={loadError} />
              <Button tone="secondary" size="compact" label={copy.retry} onPress={() => void loadDetail()} />
            </View>
          ) : (
            <View className="gap-4">
              {parsed.description ? (
                <View className="gap-1.5">
                  <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
                    {copy.summaryLabel}
                  </Text>
                  <Text textRole="body" selectable className="text-foreground">
                    {parsed.description}
                  </Text>
                </View>
              ) : null}
              <View className="gap-1.5">
                <Text textRole="footnote" className="font-t3-medium text-foreground-muted">
                  {copy.contentLabel}
                </Text>
                <Text textRole="body" selectable className="leading-6 text-foreground">
                  {displayBody || copy.emptyContent}
                </Text>
              </View>
            </View>
          )}
        </ScrollView>
      )}
    </Sheet>
  );
}
