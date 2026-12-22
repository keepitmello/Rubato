import type {
  CompanionTimeline, CompanionTimelineDay, CompanionTimelineMatch, CompanionTimelineTick,
} from "@t3tools/shared/rubatoCompanionTimeline";
import {
  companionDayKey, companionDayLabel, companionRailNeighbor, companionRailTicks,
} from "@t3tools/shared/rubatoCompanionTimelineUi";
import { ChevronDownIcon, ChevronUpIcon, SparklesIcon, UserRoundIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { SegnoChatItem } from "./rubatoSegnoRoom";
import "./RubatoRoomRail.css";

/** A room can still be read and scrubbed before the index arrives or on an older server. */
export function loadedRoomPage(items: readonly SegnoChatItem[], selected: string | null): CompanionTimeline {
  const days: CompanionTimelineDay[] = [];
  const latestBubble = items.findLast((item) => item.kind === "bubble");
  const key = selected ?? (latestBubble ? companionDayKey(latestBubble.at) : null);
  const ticks: CompanionTimelineTick[] = [];
  for (const item of items) {
    if (item.kind !== "bubble") continue;
    const dayKey = companionDayKey(item.at);
    const createdAt = new Date(item.at).toISOString();
    const previous = days.at(-1);
    if (previous?.dayKey === dayKey) {
      days[days.length - 1] = { ...previous, lastAt: createdAt, turnCount: previous.turnCount + 1 };
    } else days.push({ dayKey, firstAt: createdAt, lastAt: createdAt, turnCount: 1, eventCount: 0, matchCount: 0 });
    if (dayKey === key) ticks.push({
      entryId: item.id, messageId: item.id, role: item.side === "me" ? "user" : "assistant",
      createdAt, preview: item.text.slice(0, 120),
    });
  }
  return { days, dayKey: key, ticks, matches: [] };
}

interface RailProps {
  page: CompanionTimeline;
  matches: readonly CompanionTimelineMatch[];
  activeId: string | null;
  searching: boolean;
  language: string;
  name?: string | null | undefined;
  now: number;
  onFlip: (dayKey: string) => void;
  onJump: (id: string) => void;
  onMatch: (match: CompanionTimelineMatch) => void;
  onWheel: (event: WheelEvent) => void;
}

export function RubatoRoomRail(props: RailProps) {
  const { page, matches, activeId, language, now, onWheel } = props;
  const { dayKey, days, ticks } = page;
  const ko = language.startsWith("ko");
  const marks = useMemo(() => companionRailTicks(ticks, matches, activeId), [ticks, matches, activeId]);
  const root = useRef<HTMLElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const previous = useRef(dayKey);
  const held = useRef<number | null>(null);
  const [preview, setPreview] = useState<number | null>(null);
  const label = (key: string) => companionDayLabel(key, language, now);
  useLayoutEffect(() => {
    const old = previous.current;
    previous.current = dayKey;
    setPreview(null);
    held.current = null;
    const el = strip.current?.parentElement;
    if (!el?.animate || !old || !dayKey || old === dayKey ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const motion = el.animate([
      { transform: `translateY(${dayKey < old ? -26 : 26}px)`, opacity: 0.08 },
      { transform: "translateY(0)", opacity: 1 },
    ], { duration: 245, easing: "cubic-bezier(.18,.72,.2,1)" });
    return () => motion.cancel();
  }, [dayKey]);
  useEffect(() => {
    const el = root.current;
    el?.addEventListener("wheel", onWheel, { passive: false });
    return () => el?.removeEventListener("wheel", onWheel);
  }, [onWheel, dayKey]);
  if (!dayKey || !marks.length) return null;
  const arrow = (direction: -1 | 1) => {
    const { adjacent, badge } = companionRailNeighbor(days, dayKey, direction);
    const Icon = direction === -1 ? ChevronUpIcon : ChevronDownIcon;
    const text = direction === -1 ? (ko ? "이전 날" : "Previous day") : (ko ? "다음 날" : "Next day");
    const hit = badge && matches.find((match) => match.dayKey === badge.dayKey);
    return (
      <div className="rb-room-flip" onPointerEnter={() => setPreview(null)}>
        <button type="button" disabled={!adjacent} aria-label={text}
          onClick={() => adjacent && props.onFlip(adjacent.dayKey)}>
          <Icon size={20} strokeWidth={1.8} />
        </button>
        {badge && hit ? (
          <button type="button" className="rb-room-badge" onClick={() => props.onMatch(hit)}
            aria-label={`${label(badge.dayKey)} · ${badge.matchCount}`}>
            <span>{label(badge.dayKey)} · </span>{badge.matchCount}
          </button>
        ) : null}
      </div>
    );
  };
  const at = (y: number) => {
    const rect = strip.current!.getBoundingClientRect();
    return Math.max(0, Math.min(marks.length - 1, Math.floor((y - rect.top) * marks.length / rect.height)));
  };
  const choose = (index: number) => {
    setPreview(null);
    const mark = marks[index];
    if (mark?.match) props.onMatch(mark.match);
    else if (mark) props.onJump(mark.tick.entryId);
  };
  const tick = preview === null ? null : marks[preview]?.tick;
  const event = tick?.event;
  const time = (iso: string) => new Date(iso).toLocaleTimeString(language, {
    hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  });
  const role = event?.kind === "companion"
    ? (ko ? `${props.name || "세뇨"} 활동` : `${props.name || "Segno"} activity`)
    : (ko ? "내 일과" : "My day");
  return (
    <nav ref={root} data-rubato-room-rail="" data-searching={props.searching || undefined}
      aria-label={ko ? "하루 대화" : "Conversation by day"}
      onPointerLeave={() => { if (held.current === null) setPreview(null); }}>
      {arrow(-1)}
      <div className="rb-room-page">
        <div className="rb-room-day">{label(dayKey)}</div>
        <div ref={strip} className="rb-room-strip" tabIndex={0} role="slider"
          aria-label={ko ? "대화 훑어보기" : "Browse conversation"} aria-orientation="vertical"
          aria-valuemin={1} aria-valuemax={marks.length} aria-valuenow={(preview ?? 0) + 1}
          aria-valuetext={tick ? `${time(tick.createdAt)} ${event?.title ?? tick.preview}` : label(dayKey)}
          onBlur={() => setPreview(null)}
          onKeyDown={(e) => {
            if (e.key === "Escape") setPreview(null);
            else if (e.key === "Enter" || e.key === " ") choose(preview ?? 0);
            else if (e.key === "Home") setPreview(0);
            else if (e.key === "End") setPreview(marks.length - 1);
            else if (e.key === "ArrowDown") setPreview(Math.min(marks.length - 1, (preview ?? -1) + 1));
            else if (e.key === "ArrowUp") setPreview(Math.max(0, (preview ?? marks.length) - 1));
            else return;
            e.stopPropagation();
            e.preventDefault();
          }}
          onPointerDown={(e) => {
            if (e.button !== 0 || !e.isPrimary) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            held.current = e.pointerId;
            setPreview(at(e.clientY));
          }}
          onPointerMove={(e) => {
            if (held.current === e.pointerId || (held.current === null && e.pointerType === "mouse"))
              setPreview(at(e.clientY));
          }}
          onPointerUp={(e) => {
            if (held.current !== e.pointerId) return;
            held.current = null;
            choose(at(e.clientY));
          }}
          onLostPointerCapture={() => { held.current = null; setPreview(null); }}
        >
          {marks.map(({ tick, active, match, accent }, i) => (
            <span key={tick.entryId} data-room-tick={tick.entryId} data-event={accent ? tick.event?.kind : undefined}
              data-point={i === preview || undefined} data-hit={match ? (active ? "active" : "match") : undefined}>
              <i />
            </span>
          ))}
          {tick && preview !== null ? (
            <button type="button" tabIndex={-1} className="rb-room-peek dropdown-glass"
              style={{ top: `${(preview + 0.5) * 100 / marks.length}%` }}
              onClick={() => choose(preview)}
              onPointerMove={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}>
              <span data-role={event?.kind}>
                {event && <>{event.kind === "user" ? <UserRoundIcon size={15} /> : <SparklesIcon size={15} />}{role}</>}
                <time>{time(event?.startedAt ?? tick.createdAt)}
                  {event && time(event.startedAt) !== time(event.updatedAt) ? `–${time(event.updatedAt)}` : ""}
                </time>
              </span>
              <strong translate="no">{event?.title || tick.preview}</strong>
              {event?.summary ? <small translate="no">{event.summary}</small> : null}
            </button>
          ) : null}
        </div>
      </div>
      {arrow(1)}
    </nav>
  );
}
