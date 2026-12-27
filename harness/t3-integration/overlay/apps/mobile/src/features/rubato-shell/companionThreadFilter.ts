// The pure half of companionThreads.ts: which threads a companion's room takes out of the list.
export type ThreadRef = {
  readonly environmentId: string;
  readonly id: string;
  readonly source?: { readonly rubatoListRole?: string };
};

export function withoutThreads<T extends ThreadRef>(
  threads: ReadonlyArray<T>,
  hidden: ReadonlyArray<{ readonly environmentId: string; readonly threadId: string | null }>,
): ReadonlyArray<T> {
  const keys = new Set(
    hidden.flatMap((item) => (item.threadId ? [`${item.environmentId}\u0000${item.threadId}`] : [])),
  );
  const visible = threads.filter((thread) =>
    thread.source?.rubatoListRole !== "room" && !keys.has(`${thread.environmentId}\u0000${thread.id}`));
  return visible.length === threads.length ? threads : visible;
}
