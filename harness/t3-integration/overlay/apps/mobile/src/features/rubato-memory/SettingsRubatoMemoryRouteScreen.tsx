import { useLocale } from "gt-react-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FlatList, StyleSheet, type TextInputInstance, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { EmptyState } from "../../components/ui/EmptyState";
import { Notice } from "../../components/ui/Notice";
import { RefreshControl } from "../../components/ui/RefreshControl";
import { RowPressable } from "../../components/ui/RowPressable";
import { SearchField } from "../../components/ui/SearchField";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { useProjects } from "../../state/entities";
import { isRubatoRequestError } from "../companions/rubatoHttp";
import { useSettingsEnvironmentMenu } from "../settings/components/SettingsEnvironmentFilterHeader";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { useSettingsEnvironmentFilter } from "../settings/settings-environment-filter";
import { memoryApi } from "./memoryApi";
import { MemoryDetailSheet } from "./MemoryDetailSheet";
import {
  buildMemoryItems,
  copyFor,
  executeTrackedMemorySearch,
  filterMemoryItems,
  formatMemoryDate,
  friendlyStoreLabel,
  mergeSearchHits,
  removeMemoryItem,
  USER_STORE,
} from "./memoryLogic";
import type {
  MemoryFileEntry,
  MemoryLang,
  MemoryListItem,
  MemoryScope,
  MemorySearchHit,
  MemoryStoreSummary,
  UserMemoryView,
} from "./memoryTypes";

const HAIRLINE_TOP = { borderTopWidth: StyleSheet.hairlineWidth };
const SEARCH_DEBOUNCE_MS = 250;

type LoadFailureKind = "permission" | "not-configured" | "other";

interface LoadedData {
  readonly incomplete: boolean;
  readonly items: readonly MemoryListItem[];
  readonly storeLabels: ReadonlyMap<string, string>;
}

type LoadOutcome =
  | { readonly ok: true; readonly data: LoadedData }
  | { readonly ok: false; readonly kind: LoadFailureKind; readonly message: string };

async function fetchMemoryWorkspace(
  environmentId: Parameters<typeof memoryApi.stores>[0],
  projectTitlesByRoot: ReadonlyMap<string, string>,
  lang: MemoryLang,
  fallbackMessage: string,
): Promise<LoadOutcome> {
  try {
    const [storesResult, userFilesResult] = await Promise.allSettled([
      memoryApi.stores(environmentId),
      memoryApi.files(environmentId, USER_STORE),
    ]);

    if (storesResult.status === "rejected") {
      const err = storesResult.reason;
      if (isRubatoRequestError(err) && (err.status === 401 || err.status === 403)) {
        return { ok: false, kind: "permission", message: err.message };
      }
      if (isRubatoRequestError(err) && (err.status === 503 || err.code === "memory-not-configured")) {
        return { ok: false, kind: "not-configured", message: err.message };
      }
      return { ok: false, kind: "other", message: err instanceof Error ? err.message : fallbackMessage };
    }

    const stores: readonly MemoryStoreSummary[] = storesResult.value.stores;
    let userFiles: readonly MemoryFileEntry[] = [];
    let userViewFallback: UserMemoryView | null = null;

    if (userFilesResult.status === "fulfilled") {
      userFiles = userFilesResult.value.files;
    } else {
      const err = userFilesResult.reason;
      if (isRubatoRequestError(err) && (err.status === 401 || err.status === 403)) {
        return { ok: false, kind: "permission", message: err.message };
      }
      if (isRubatoRequestError(err) && err.status === 400) {
        try {
          userViewFallback = await memoryApi.userView(environmentId);
        } catch {
          userViewFallback = null;
        }
      }
    }

    const activeStores = stores.filter((s) => !s.empty && s.store !== USER_STORE);
    const storeLabels = new Map<string, string>();
    for (const store of activeStores) {
      storeLabels.set(store.store, friendlyStoreLabel(store, projectTitlesByRoot, lang));
    }

    const projectFilesSettled = await Promise.allSettled(
      activeStores.map((store) => memoryApi.files(environmentId, store.store)),
    );

    const projectFilesByStore = new Map<string, readonly MemoryFileEntry[]>();
    for (const result of projectFilesSettled) {
      if (result.status === "fulfilled") {
        projectFilesByStore.set(result.value.store, result.value.files);
      }
    }

    const items = buildMemoryItems({
      userFiles,
      userViewFallback,
      stores: activeStores,
      projectFilesByStore,
      projectTitlesByRoot,
      lang,
    });

    const incomplete = (userFilesResult.status === "rejected" && userViewFallback === null)
      || projectFilesSettled.some(result => result.status === "rejected");
    return { ok: true, data: { items, storeLabels, incomplete } };
  } catch (error) {
    return { ok: false, kind: "other", message: error instanceof Error ? error.message : fallbackMessage };
  }
}

export function SettingsRubatoMemoryRouteScreen() {
  const locale = useLocale();
  const lang: MemoryLang = locale.startsWith("ko") ? "ko" : "en";
  const copy = copyFor(lang);
  const insets = useSafeAreaInsets();
  const { availableTargets, selectedTargets } = useSettingsEnvironmentFilter();
  const envMenu = useSettingsEnvironmentMenu();
  const target = selectedTargets[0] ?? availableTargets[0] ?? null;
  const environmentId = target?.environmentId ?? null;
  const allProjects = useProjects();

  const projectTitlesByRoot = useMemo(() => {
    const map = new Map<string, string>();
    for (const project of allProjects) {
      if (project.environmentId === environmentId && !map.has(project.workspaceRoot)) {
        map.set(project.workspaceRoot, project.title);
      }
    }
    return map;
  }, [allProjects, environmentId]);

  const [loaded, setLoaded] = useState<LoadedData | null>(null);
  const [loadError, setLoadError] = useState<{ kind: LoadFailureKind; message: string } | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [scope, setScope] = useState<MemoryScope>("all");
  const [query, setQuery] = useState("");
  const [remoteHits, setRemoteHits] = useState<readonly MemorySearchHit[] | null>(null);
  const [searchFailed, setSearchFailed] = useState(false);
  const [searching, setSearching] = useState(false);
  const [searchNonce, setSearchNonce] = useState(0);
  const [deletedKeys, setDeletedKeys] = useState<readonly string[]>([]);
  const [selectedItem, setSelectedItem] = useState<MemoryListItem | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const searchRef = useRef<TextInputInstance | null>(null);
  const loadGenRef = useRef(0);
  const searchGenRef = useRef(0);
  const searchAbortRef = useRef<AbortController | null>(null);
  const immediateSearchRef = useRef(false);

  const resetRemoteSearch = useCallback(
    (options: { readonly rerun: boolean; readonly deletedKey?: string }) => {
      searchGenRef.current += 1;
      searchAbortRef.current?.abort();
      searchAbortRef.current = null;
      setRemoteHits(null);
      setSearching(false);
      if (options.deletedKey) {
        const key = options.deletedKey;
        setDeletedKeys((current) => (current.includes(key) ? current : [...current, key]));
      }
      if (options.rerun) {
        immediateSearchRef.current = true;
        setSearchNonce((n) => n + 1);
      }
    },
    [],
  );

  const load = useCallback(async () => {
    if (!environmentId) return;
    const gen = ++loadGenRef.current;
    const outcome = await fetchMemoryWorkspace(environmentId, projectTitlesByRoot, lang, copy.loadFailed);
    if (gen !== loadGenRef.current) return;
    if (outcome.ok) {
      setLoaded(outcome.data);
      setLoadError(null);
      setNowMs(Date.now());
    } else {
      setLoadError({ kind: outcome.kind, message: outcome.message });
    }
  }, [environmentId, projectTitlesByRoot, lang, copy.loadFailed]);

  // A project-label refresh changes the list, not this computer's editor or full-text search.
  useEffect(() => {
    setSelectedItem(null);
    setLoaded(null);
    setLoadError(null);
    setDeletedKeys([]);
    resetRemoteSearch({ rerun: false });
  }, [environmentId, resetRemoteSearch]);

  useEffect(() => { void load(); }, [load]);

  // Server search (debounced while typing, immediate after mutations) when query has >= 2 chars.
  useEffect(() => {
    const trimmed = query.trim();
    setSearchFailed(false);
    searchAbortRef.current?.abort();
    searchAbortRef.current = null;
    if (!environmentId || trimmed.length < 2) {
      immediateSearchRef.current = false;
      searchGenRef.current += 1;
      setRemoteHits(null);
      setSearching(false);
      return;
    }
    const gen = ++searchGenRef.current;
    const controller = new AbortController();
    searchAbortRef.current = controller;
    const delay = immediateSearchRef.current ? 0 : SEARCH_DEBOUNCE_MS;
    immediateSearchRef.current = false;
    setSearching(true);
    const timer = setTimeout(() => {
      void executeTrackedMemorySearch({
        query: trimmed,
        signal: controller.signal,
        generation: gen,
        getGeneration: () => searchGenRef.current,
        search: (q, signal) => memoryApi.search(environmentId, q, { waitForConnectionMs: 0, signal }),
        onResults: (results) => {
          setRemoteHits(results);
          setSearchFailed(results === null);
        },
        onSettled: () => setSearching(false),
      });
    }, delay);
    return () => {
      clearTimeout(timer);
      controller.abort();
      if (searchAbortRef.current === controller) searchAbortRef.current = null;
    };
  }, [environmentId, query, searchNonce]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    setDeletedKeys([]);
    if (query.trim().length >= 2) {
      resetRemoteSearch({ rerun: true });
    }
    await load();
    setRefreshing(false);
  }, [load, query, resetRemoteSearch]);

  const itemsByKey = useMemo(() => {
    const map = new Map<string, MemoryListItem>();
    if (loaded) {
      for (const item of loaded.items) map.set(item.key, item);
    }
    return map;
  }, [loaded]);

  const excludedKeys = useMemo(() => new Set(deletedKeys), [deletedKeys]);

  const displayedItems = useMemo(() => {
    if (!loaded) return [];
    const trimmed = query.trim();
    if (trimmed.length >= 2 && remoteHits !== null) {
      return mergeSearchHits({
        hits: remoteHits,
        itemsByKey,
        storeLabels: loaded.storeLabels,
        scope,
        lang,
        excludedKeys,
      });
    }
    const visible =
      excludedKeys.size > 0
        ? loaded.items.filter((item) => !excludedKeys.has(item.key))
        : loaded.items;
    return filterMemoryItems(visible, scope, query);
  }, [loaded, query, remoteHits, itemsByKey, scope, lang, excludedKeys]);

  const scopeOptions = useMemo(
    () =>
      (["all", "user", "project"] as const).map((value) => ({
        value,
        label: copy.scopes[value],
      })),
    [copy.scopes],
  );

  const renderItem = useCallback(
    ({ item, index }: { item: MemoryListItem; index: number }) => {
      const kindLabel = copy.kinds[item.kind];
      const dateLabel = formatMemoryDate(item.updatedAt, nowMs, lang);
      const meta = [item.sourceLabel, kindLabel, dateLabel].filter(Boolean).join(" · ");

      return (
        <View>
          {index > 0 ? (
            <View className="border-border-subtle ml-4" style={HAIRLINE_TOP} />
          ) : null}
          <RowPressable
            accessibilityRole="button"
            accessibilityLabel={item.title}
            onPress={() => setSelectedItem(item)}
            className="px-4 py-3.5"
          >
            <View className="gap-1">
              <Text textRole="body" numberOfLines={2} className="font-t3-semibold text-foreground">
                {item.title}
              </Text>
              {item.summary ? (
                <Text textRole="footnote" numberOfLines={2} className="text-foreground-muted">
                  {item.summary}
                </Text>
              ) : null}
              <Text textRole="footnote" numberOfLines={1} className="text-foreground-tertiary tabular-nums">
                {meta}
              </Text>
            </View>
          </RowPressable>
        </View>
      );
    },
    [copy.kinds, nowMs, lang],
  );

  const header = environmentId ? (
    <View className="gap-3 px-4 pt-3 pb-3">
      <SegmentedControl
        options={scopeOptions}
        selected={scope}
        onSelect={setScope}
        size="compact"
      />
      <View className="flex-row items-center gap-2">
        <SearchField
          inputRef={searchRef}
          autoFocus={false}
          accessibilityLabel={copy.searchPlaceholder}
          clearAccessibilityLabel={copy.clearSearch}
          placeholder={copy.searchPlaceholder}
          value={query}
          onChangeText={setQuery}
        />
        {searching ? <AppActivityIndicator /> : null}
      </View>
      {loaded?.incomplete ? <Notice tone="danger" message={copy.listIncomplete} /> : null}
      {searchFailed ? (
        <View className="gap-2">
          <Notice tone="danger" message={copy.searchFailed} />
          <Button tone="secondary" label={copy.retry} onPress={() => resetRemoteSearch({ rerun: true })} />
        </View>
      ) : null}
    </View>
  ) : null;

  return (
    <SettingsScreen
      title={copy.title}
      menus={availableTargets.length > 1 ? [envMenu] : undefined}
      refresh={
        environmentId
          ? {
              accessibilityLabel: copy.refresh,
              disabled: refreshing,
              onPress: () => void onRefresh(),
            }
          : undefined
      }
    >
      {environmentId === null ? (
        <View className="px-5 pt-4">
          <EmptyState title={copy.noComputerTitle} detail={copy.noComputerDetail} />
        </View>
      ) : loadError?.kind === "permission" ? (
        <View className="gap-3 px-5 pt-4">
          <EmptyState
            title={copy.permissionDeniedTitle}
            detail={copy.permissionDeniedDetail}
            actionLabel={copy.retry}
            onAction={() => void onRefresh()}
          />
        </View>
      ) : loadError?.kind === "not-configured" ? (
        <View className="gap-3 px-5 pt-4">
          <EmptyState
            title={copy.notConfiguredTitle}
            detail={copy.notConfiguredDetail}
          />
        </View>
      ) : loadError ? (
        <View className="gap-3 px-5 pt-4">
          <Notice tone="danger" message={`${copy.loadFailed}: ${loadError.message}`} />
          <Button tone="secondary" label={copy.retry} onPress={() => void onRefresh()} />
        </View>
      ) : (
        <FlatList
          data={displayedItems}
          keyExtractor={(item) => item.key}
          renderItem={renderItem}
          ListHeaderComponent={header ?? undefined}
          contentInsetAdjustmentBehavior="automatic"
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 20) + 24, flexGrow: 1 }}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={() => void onRefresh()} />
          }
          ListEmptyComponent={
            loaded === null ? (
              <View className="flex-row items-center justify-center gap-2 py-12">
                <AppActivityIndicator />
                <Text textRole="footnote" className="text-foreground-muted">
                  {copy.loading}
                </Text>
              </View>
            ) : searchFailed || (loaded.incomplete && remoteHits === null) ? undefined : query.trim().length > 0 || scope !== "all" ? (
              <EmptyState
                variant="plain"
                title={copy.searchEmptyTitle}
                detail={copy.searchEmptyDetail}
                actionLabel={copy.clearSearch}
                onAction={() => {
                  setQuery("");
                  setScope("all");
                }}
              />
            ) : (
              <EmptyState
                variant="plain"
                title={copy.emptyTitle}
                detail={copy.emptyDetail}
              />
            )
          }
        />
      )}

      {environmentId && selectedItem ? (
        <MemoryDetailSheet
          environmentId={environmentId}
          item={selectedItem}
          lang={lang}
          onClose={() => setSelectedItem(null)}
          onSaved={() => {
            resetRemoteSearch({ rerun: query.trim().length >= 2 });
            void load();
          }}
          onDeleted={(deleted) => {
            setSelectedItem(null);
            setLoaded((current) =>
              current ? { ...current, items: removeMemoryItem(current.items, deleted.key) } : current,
            );
            resetRemoteSearch({ rerun: query.trim().length >= 2, deletedKey: deleted.key });
            void load();
          }}
        />
      ) : null}
    </SettingsScreen>
  );
}
