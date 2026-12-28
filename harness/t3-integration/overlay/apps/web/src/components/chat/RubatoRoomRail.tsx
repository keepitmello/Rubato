import { roomFormat } from "../../state/rubatoRoomCache";
import type {
  CompanionTimeline, CompanionTimelineDay, CompanionTimelineMatch, CompanionTimelineTick,
} from "@t3tools/shared/rubatoCompanionTimeline";
import {
  INDEX_FADE_MS, INDEX_LINGER_MS, companionDayKey, companionDayLabel, companionIndexLabel, companionRailNeighbor, companionRailTicks,
} from "@t3tools/shared/rubatoCompanionTimelineUi";
import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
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
  const live = useMemo(() => companionRailTicks(ticks, matches, activeId), [ticks, matches, activeId]);
  const root = useRef<HTMLElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const previous = useRef(dayKey);
  const held = useRef<{ pointer: number; marks: typeof live; top: number; height: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [reading, setReading] = useState<{ marks: typeof live; slot: number; fading?: boolean } | null>(null);
  const preview = reading?.slot ?? null;
  const marks = reading?.marks ?? live;
  const lens = useRef<HTMLDivElement>(null);
  const reset = useCallback(() => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    held.current = null;
    setReading(null);
  }, []);
  useEffect(() => {
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) reset(); };
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("blur", reset);
    window.addEventListener("wheel", reset, { passive: true });
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("blur", reset);
      window.removeEventListener("wheel", reset);
      if (timer.current !== null) clearTimeout(timer.current);
    };
  }, [reset]);
  useLayoutEffect(() => {
    const node = lens.current;
    const scale = strip.current;
    if (!node || !scale || preview === null) return;
    const align = () => {
      const rect = scale.getBoundingClientRect();
      const center = (preview + 0.5) * rect.height / marks.length;
      const inset = node.offsetHeight / 2 + 6;
      node.style.top = `${Math.max(inset - rect.top, Math.min(center, window.innerHeight - inset - rect.top))}px`;
    };
    align();
    window.addEventListener("resize", align);
    return () => window.removeEventListener("resize", align);
  }, [preview, marks]);
  const label = (key: string) => companionDayLabel(key, language, now);
  useLayoutEffect(() => {
    const old = previous.current;
    previous.current = dayKey;
    reset();
    const el = strip.current?.parentElement;
    if (!el?.animate || !old || !dayKey || old === dayKey ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const motion = el.animate([
      { transform: `translateY(${dayKey < old ? -26 : 26}px)`, opacity: 0.08 },
      { transform: "translateY(0)", opacity: 1 },
    ], { duration: 245, easing: "cubic-bezier(.18,.72,.2,1)" });
    return () => motion.cancel();
  }, [dayKey, props.searching, reset]);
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
      <div className="rb-room-flip" onPointerEnter={reset}>
        <button type="button" data-room-flip={direction === -1 ? "prev" : "next"} disabled={!adjacent} aria-label={text}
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
    const rect = held.current ?? strip.current!.getBoundingClientRect();
    const scale = held.current?.marks ?? live;
    const slot = Math.max(0, Math.min(scale.length - 1, Math.floor((y - rect.top) * scale.length / rect.height)));
    return { marks: scale, slot };
  };
  const point = (slot: number) => {
    if (preview === slot && !timer.current) return;
    reset();
    setReading({ marks, slot });
  };
  const choose = (target: { marks: typeof live; slot: number }) => {
    reset();
    const mark = target.marks[target.slot];
    if (!mark) return;
    setReading(target);
    timer.current = setTimeout(() => {
      setReading({ ...target, fading: true });
      timer.current = setTimeout(reset, INDEX_FADE_MS);
    }, INDEX_LINGER_MS);
    if (mark.match) props.onMatch(mark.match);
    else props.onJump(mark.tick.entryId);
  };
  const tick = preview === null ? null : marks[preview]?.tick;
  const time = (iso: string) => roomFormat(language, "rail").format(new Date(iso));
  return (
    <nav ref={root} data-rubato-room-rail="" data-searching={props.searching || undefined}
      aria-label={ko ? "하루 대화" : "Conversation by day"}
      onPointerLeave={() => { if (!held.current && !timer.current) reset(); }}>
      {arrow(-1)}
      <div className="rb-room-page">
        <div className="rb-room-day">{label(dayKey)}</div>
        <div ref={strip} className="rb-room-strip" tabIndex={0} role="slider"
          aria-label={ko ? "대화 훑어보기" : "Browse conversation"} aria-orientation="vertical"
          aria-valuemin={1} aria-valuemax={marks.length} aria-valuenow={(preview ?? 0) + 1}
          aria-valuetext={tick ? `${time(tick.createdAt)} ${companionIndexLabel(tick, language)}` : label(dayKey)}
          onBlur={reset}
          onKeyDown={(e) => {
            if (e.key === "Escape") reset();
            else if (e.key === "Enter" || e.key === " ") choose({ marks, slot: preview ?? 0 });
            else if (e.key === "Home") point(0);
            else if (e.key === "End") point(marks.length - 1);
            else if (e.key === "ArrowDown") point(Math.min(marks.length - 1, (preview ?? -1) + 1));
            else if (e.key === "ArrowUp") point(Math.max(0, (preview ?? marks.length) - 1));
            else return;
            e.stopPropagation();
            e.preventDefault();
          }}
          onPointerDown={(e) => {
            if (e.button !== 0 || !e.isPrimary) return;
            reset();
            e.currentTarget.setPointerCapture(e.pointerId);
            const { top, height } = e.currentTarget.getBoundingClientRect();
            held.current = { pointer: e.pointerId, marks, top, height };
            setReading(at(e.clientY));
          }}
          onPointerMove={(e) => {
            if (held.current?.pointer === e.pointerId) {
              const target = at(e.clientY);
              if (target.slot !== preview) setReading(target);
            }
            else if (!held.current && e.pointerType === "mouse" && !e.buttons) {
              point(at(e.clientY).slot);
            }
          }}
          onPointerUp={(e) => {
            if (held.current?.pointer === e.pointerId) choose(at(e.clientY));
          }}
          onPointerCancel={reset}
          onLostPointerCapture={(e) => { if (held.current?.pointer === e.pointerId) reset(); }}
        >
          {marks.map(({ tick, active, match, accent }, i) => (
            <span key={tick.entryId} data-room-tick={tick.entryId} data-event={accent ? tick.event?.kind : undefined}
              data-point={i === preview || undefined} data-hit={match ? (active ? "active" : "match") : undefined}>
              <i />
            </span>
          ))}
          {tick ? (
            <div ref={lens} aria-hidden className="rb-room-peek dropdown-glass"
              style={{ opacity: reading?.fading ? 0 : 1, transitionDuration: reading?.fading ? `${INDEX_FADE_MS}ms` : "0ms" }}>
              <time>{time(tick.createdAt)}</time>
              <strong translate="no">{companionIndexLabel(tick, language)}</strong>
            </div>
          ) : null}
        </div>
      </div>
      {arrow(1)}
    </nav>
  );
}
