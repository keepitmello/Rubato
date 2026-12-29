/** One agenda for phone and desktop. Keep the owner attached even when ids collide. */
export interface AgendaTask {
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly updatedAt?: string;
  readonly nextRunAt: string | null;
  readonly movedTo?: { readonly destination: string; readonly ticket: string };
  readonly targetTitle?: string | null;
}
export interface AgendaClock {
  readonly now?: string;
  readonly timeZone?: string;
  readonly moveVersion?: number;
  readonly targets?: readonly { readonly sendTo: string; readonly title: string }[];
}
export function agenda<T extends AgendaTask, E extends string>(
  sources: readonly { environmentId: E; tasks: readonly T[] }[],
  now = new Date(),
) {
  const today = now.toDateString();
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).toDateString();
  return sources
    .flatMap(({ environmentId, tasks }) =>
      tasks.map((task) => {
        const stamp = Date.parse(task.nextRunAt ?? "");
        const day = new Date(stamp).toDateString();
        const section = !task.enabled ? 3 : day === today ? 0 : day === tomorrow ? 1 : 2;
        return {
          environmentId,
          task,
          section,
          key: JSON.stringify([environmentId, task.id]),
          at: Number.isFinite(stamp) ? stamp : Infinity,
        };
      }),
    )
    .sort(
      (a, b) =>
        Number(b.task.enabled) - Number(a.task.enabled) || a.at - b.at || a.task.name.localeCompare(b.task.name),
    );
}

export function chooseMachines<E extends string>(
  available: readonly E[],
  selected: readonly E[],
  primary?: E | null,
) {
  const checked = available.filter((id) => selected.includes(id));
  const fallback = primary && available.includes(primary) ? primary : available[0];
  const ids = checked.length || !fallback ? checked : [fallback];
  return {
    ids,
    showPicker: available.length > 1,
    showOwner: ids.length > 1,
    createOn: ids.length === 1 ? ids[0] : fallback,
  };
}

export function agendaTime(iso: string | null, lang: string, date = true, zone?: string, withZone = false) {
  if (!iso || !Number.isFinite(Date.parse(iso))) return "—";
  return new Intl.DateTimeFormat(lang === "ko" ? "ko-KR" : "en-US", {
    ...(date ? { month: "short", day: "numeric" } : {}),
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    ...(zone ? { timeZone: zone } : {}),
    ...(withZone ? { timeZoneName: "short" } : {}),
  }).format(new Date(iso));
}
export function dualTime(
  iso: string | null,
  lang: string,
  zone?: string,
  local = Intl.DateTimeFormat().resolvedOptions().timeZone,
) {
  if (!iso || !zone || zone === local) return agendaTime(iso, lang, true, local);
  return `${agendaTime(iso, lang, true, local, true)} · ${agendaTime(iso, lang, true, zone, true)}`;
}

/** Re-express the next absolute instant on another clock. The server previews the new rule
 * (including DST and interval windows) before the person commits a move. */
export function scheduleInZone<D extends string>(
  rule: { kind: string; days: readonly D[] },
  instant: string | null,
  from?: string,
  to?: string,
) {
  if (!instant || !from || !to || from === to || rule.kind === "interval") return {};
  const parts = (timeZone: string) =>
    Object.fromEntries(
      new Intl.DateTimeFormat("en-US", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      })
        .formatToParts(new Date(instant))
        .map((part) => [part.type, part.value]),
    );
  const date = (zone: string) => {
    const p = parts(zone);
    return `${p.year}-${p.month}-${p.day}`;
  };
  const target = parts(to);
  const delta = (Date.parse(date(to)) - Date.parse(date(from))) / 86400000;
  const week = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];
  const days = rule.kind === "weekdays" ? week.slice(0, 5) : rule.days;
  return {
    time: `${target.hour}:${target.minute}`,
    ...(rule.kind === "once" ? { date: date(to) } : {}),
    ...(delta && (rule.kind === "weekly" || rule.kind === "weekdays")
      ? {
          kind: "weekly" as const,
          days: days.map((day) => week[(week.indexOf(day) + delta + 7) % 7] as D),
        }
      : {}),
  };
}

export type SchedulePost<E extends string> = <T>(
  environment: E,
  action: string,
  body: Record<string, unknown>,
) => Promise<T>;
export async function moveSchedule<E extends string, T extends AgendaTask>(
  post: SchedulePost<E>,
  source: E,
  destination: E,
  original: T,
  input: object,
  previewOnly = false,
) {
  if (source === destination || !original.updatedAt) throw new Error("Choose another supported environment.");
  if (original.movedTo) {
    if (original.movedTo.destination !== destination || previewOnly) throw new Error("Task already moved.");
    return post<T>(destination, "move-accept", { ticket: original.movedTo.ticket });
  }
  const task = { ...input, enabled: original.enabled };
  if (previewOnly) return post<T>(destination, "move-preview", { task });
  const { ticket } = await post<{ ticket: string }>(destination, "move-stage", { task });
  const released = await post<{ ticket: string }>(source, "move-release", {
    taskId: original.id,
    updatedAt: original.updatedAt,
    enabled: original.enabled,
    destination,
    ticket,
  });
  if (!ticket || released.ticket !== ticket) throw new Error("Move was not confirmed.");
  return post<T>(destination, "move-accept", { ticket });
}

/** Fetch independently: a sleeping computer never holds another machine's rows hostage. */
export function watchSchedules<E extends string, T extends { readonly revision: number }>(
  ids: readonly E[],
  api: { list: (id: E) => Promise<T>; revision: (id: E) => Promise<{ revision: number }> },
  publish: (id: E, list: T | null) => void,
  visible: () => boolean,
) {
  let stopped = false;
  const timers = ids.map((id) => {
    let revision: number | null = null;
    let last = 0;
    let busy = false;
    const refresh = async () => {
      if (busy || stopped || !visible()) return;
      busy = true;
      try {
        if (revision !== null && Date.now() - last < 60000 && (await api.revision(id)).revision === revision)
          return;
        const result = await api.list(id);
        revision = result.revision;
        last = Date.now();
        if (!stopped) publish(id, result);
      } catch {
        revision = null;
        if (!stopped) publish(id, null);
      } finally {
        busy = false;
      }
    };
    void refresh();
    return setInterval(() => void refresh(), 5000);
  });
  return () => {
    stopped = true;
    timers.forEach((timer) => clearInterval(timer));
  };
}
