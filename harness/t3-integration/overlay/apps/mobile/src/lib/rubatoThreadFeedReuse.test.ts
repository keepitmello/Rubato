import { expect, it } from "vite-plus/test";
import { buildThreadFeed, createThreadFeedCache, type LocalThreadMessage } from "@t3tools/client-runtime/work-log/thread-feed";
import {
  MessageId,
  NodeId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ProjectedTurnItem,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { mFallback, type M } from "gt-react-native";

it("reuses an unchanged feed without dropping new rows, a locale switch or an optimistic send", () => {
  const cache = createThreadFeedCache();
  const rows = Object.freeze([]);
  const options = { cache, locale: "ko" };
  const first = buildThreadFeed(rows, options);
  expect(buildThreadFeed(rows, options)).toBe(first);
  expect(buildThreadFeed(rows, { ...options, locale: "en" })).not.toBe(first);
  const message: LocalThreadMessage = {
    id: MessageId.make("pending"), role: "user", text: "hi", createdAt: "2026-10-20T10:00:00Z",
    updatedAt: "2026-10-20T10:00:00Z", streaming: false,
  };
  const pending = buildThreadFeed(rows, { ...options, anchoredMessages: [message] });
  expect(pending).toHaveLength(1);
  expect(buildThreadFeed(rows, options)).toEqual([]);
});

it("localizes Background activity updated and Provider error (even with server-set title) in Korean mode", () => {
  const threadId = ThreadId.make("thread-i18n");
  const runId = RunId.make("run-i18n");
  const at = DateTime.makeUnsafe("2026-10-20T10:00:00Z");
  const base = (id: string, ordinal: number) => ({
    id: TurnItemId.make(id),
    threadId,
    runId,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: "completed" as const,
    title: null,
    startedAt: at,
    completedAt: at,
    updatedAt: at,
  });
  const project = (item: OrchestrationV2TurnItem, position: number): OrchestrationV2ProjectedTurnItem => ({
    position,
    visibility: "local",
    sourceThreadId: threadId,
    sourceItemId: item.id,
    item,
  });
  const notificationItem: OrchestrationV2TurnItem = {
    ...base("notif-1", 1),
    type: "notification",
    source: { kind: "delegated_task", taskIds: [NodeId.make("task-1")] },
    outcome: "completed",
    summary: "Background activity updated",
  };
  const providerErrorItem: OrchestrationV2TurnItem = {
    ...base("err-1", 2),
    type: "error",
    status: "failed",
    title: "Provider error",
    failure: {
      class: "provider_error",
      message: "upstream failed",
      code: null,
      retryable: true,
    },
  };
  const koResolve = ((message: unknown, values?: Record<string, unknown>) => {
    const english = String(mFallback(message as Parameters<M>[0], values as Parameters<M>[1]) ?? "");
    if (english === "Provider error") return "프로바이더 오류";
    if (english === "Usage limit reached") return "사용 한도 도달";
    if (english.startsWith("Read ")) return `읽기 ${english.slice(5)}`;
    return english;
  }) as M;

  const rows = [project(notificationItem, 0), project(providerErrorItem, 1)];
  const koSummaries = buildThreadFeed(rows, { locale: "ko", resolve: koResolve }).flatMap((entry) =>
    entry.type === "activity-group" ? entry.activities.map((activity) => activity.summary) : [],
  );
  expect(koSummaries).toContain("백그라운드 작업이 업데이트되었습니다");
  expect(koSummaries).toContain("프로바이더 오류");
  expect(koSummaries).not.toContain("Background activity updated");
  expect(koSummaries).not.toContain("Provider error");

  const enSummaries = buildThreadFeed(rows, { locale: "en", resolve: mFallback }).flatMap((entry) =>
    entry.type === "activity-group" ? entry.activities.map((activity) => activity.summary) : [],
  );
  expect(enSummaries).toContain("Background activity updated");
  expect(enSummaries).toContain("Provider error");
});
