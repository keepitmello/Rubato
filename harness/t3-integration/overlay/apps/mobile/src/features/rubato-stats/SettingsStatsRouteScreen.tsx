import { useLocale } from "gt-react-native";
import { useEffect, useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text } from "../../components/ui/AppText";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { SettingsSection } from "../settings/components/SettingsSection";
import { collectWorkTime, workPeriod } from "./workTime";

function duration(seconds: number, ko: boolean) {
  if (seconds > 0 && seconds < 60) return ko ? "1분 미만" : "<1 min";
  const minutes = Math.floor(seconds / 60);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return [h ? `${h}${ko ? "시간" : " hr"}` : "", m || !h ? `${m}${ko ? "분" : " min"}` : ""]
    .filter(Boolean)
    .join(" ");
}

export function SettingsStatsRouteScreen() {
  const ko = useLocale().startsWith("ko");
  const insets = useSafeAreaInsets();
  const [attempt, retry] = useState(0);
  const [data, setData] = useState<Awaited<ReturnType<typeof collectWorkTime>>>();
  const [span, setSpan] = useState<7 | 30 | null>(7);
  const [offset, setOffset] = useState(0);
  const [limit, setLimit] = useState(30);
  useEffect(() => {
    const controller = new AbortController();
    void collectWorkTime(controller.signal)
      .catch(() => null)
      .then((result) => {
        if (!controller.signal.aborted) setData(result);
      });
    return () => controller.abort();
  }, [attempt]);
  const period = data && workPeriod(data.daily, span, offset);
  const peak = Math.max(1, ...(period?.bars ?? []));
  const formatter = new Intl.DateTimeFormat(ko ? "ko-KR" : "en-US", {
    month: "short",
    day: "numeric",
    ...(span === null || offset > 0 ? { year: "numeric" } : {}),
  });
  const date = (day: string) => formatter.format(new Date(`${day}T12:00:00`));
  const worked = period?.rows.filter(([, seconds]) => seconds > 0).reverse() ?? [];
  const arrow = (back: boolean) => {
    const disabled = back ? !period?.previous : !offset;
    return (
      <Pressable
        accessibilityRole="button"
        disabled={disabled}
        accessibilityState={{ disabled }}
        accessibilityLabel={
          back ? (ko ? "이전 기간 보기" : "Previous period") : ko ? "다음 기간 보기" : "Next period"
        }
        className="min-h-11 min-w-11 items-center justify-center"
        onPress={() => setOffset(offset + (back ? 1 : -1))}
      >
        <Text
          textRole="title"
          className={disabled ? "text-foreground-muted opacity-40" : "text-primary-text"}
        >
          {back ? "‹" : "›"}
        </Text>
      </Pressable>
    );
  };
  return (
    <SettingsScreen title={ko ? "통계" : "Stats"}>
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        className="flex-1 bg-sheet"
        contentContainerClassName="gap-4 px-4 pt-4"
        contentContainerStyle={{ paddingBottom: insets.bottom + 20 }}
      >
        <SettingsSection>
          <View className="flex-row p-1">
            {([7, 30, null] as const).map((value) => (
              <Pressable
                key={String(value)}
                accessibilityRole="tab"
                accessibilityState={{ selected: value === span }}
                onPress={() => {
                  setSpan(value);
                  setOffset(0);
                  setLimit(30);
                }}
                className={`min-h-11 flex-1 items-center justify-center rounded-full ${span === value ? "bg-sheet" : ""}`}
              >
                <Text
                  textRole="footnote"
                  className={
                    span === value ? "font-t3-semibold text-primary-text" : "text-foreground"
                  }
                >
                  {value ? (ko ? `${value}일` : `${value} days`) : ko ? "전체" : "All"}
                </Text>
              </Pressable>
            ))}
          </View>
        </SettingsSection>
        {data === undefined ? (
          <AppActivityIndicator colorClassName="accent-foreground-muted" />
        ) : null}
        {data === null || data?.partial ? (
          <View className="items-center">
            <Text
              accessibilityRole="alert"
              textRole="footnote"
              className="text-center text-danger-foreground"
            >
              {data
                ? ko
                  ? "일부 기록을 불러올 수 없습니다"
                  : "Some records are unavailable"
                : ko
                  ? "기록을 불러올 수 없습니다"
                  : "Records are unavailable"}
            </Text>
            <Pressable
              accessibilityRole="button"
              className="min-h-11 justify-center px-4"
              onPress={() => {
                setData(undefined);
                setOffset(0);
                retry(attempt + 1);
              }}
            >
              <Text textRole="body" className="text-primary-text">
                {ko ? "다시 시도하기" : "Try again"}
              </Text>
            </Pressable>
          </View>
        ) : null}
        {period && data ? (
          <>
            <View className="flex-row items-center">
              {span && arrow(true)}
              <Text textRole="footnote" className="flex-1 text-center font-t3-medium tabular-nums">
                {date(period.rows[0]![0])} – {date(period.rows[period.rows.length - 1]![0])}
              </Text>
              {span && arrow(false)}
            </View>
            <View className="gap-2 px-2">
              <Text textRole="footnote" className="text-foreground-muted">
                {data.partial
                  ? ko
                    ? "작업 시간 · 불러온 기록"
                    : "Work time · Available records"
                  : ko
                    ? "작업 시간 · 모든 기기"
                    : "Work time · All devices"}
              </Text>
              <Text textRole="display" className="font-t3-bold tabular-nums">
                {duration(period.total, ko)}
              </Text>
              {period.total > 0 ? (
                <View
                  className="mt-3 flex-row items-end gap-1 border-border-subtle"
                  style={{ height: 144, borderBottomWidth: StyleSheet.hairlineWidth }}
                >
                  {period.bars.map((seconds, index) => (
                    <View key={index} className="flex-1 items-center justify-end">
                      <View
                        className="w-full max-w-7 rounded-t-sm bg-primary-text"
                        style={{ height: seconds ? Math.max(2, (140 * seconds) / peak) : 0 }}
                      />
                    </View>
                  ))}
                </View>
              ) : null}
              {period.total > 0 ? (
                <View className="flex-row justify-between">
                  {(span === 7
                    ? period.rows
                    : [period.rows[0]!, period.rows[period.rows.length - 1]!]
                  ).map(([day], i) => (
                    <Text
                      key={i}
                      textRole="caption"
                      className={
                        span === 7
                          ? "flex-1 text-center text-foreground-muted tabular-nums"
                          : "shrink text-foreground-muted tabular-nums"
                      }
                    >
                      {span === 7 ? Number(day.slice(-2)) : day.slice(5).replace("-", "/")}
                    </Text>
                  ))}
                </View>
              ) : null}
              <Text textRole="footnote" className="text-foreground-muted">
                {ko
                  ? "여러 기기에서 작업한 시간이 겹치면 한 번만 계산합니다."
                  : "Overlapping work on multiple devices counts only once."}{" "}
                {data.timeZone}
              </Text>
            </View>
            {worked.slice(0, limit).map(([day, seconds]) => (
              <View
                key={day}
                className="mx-2 flex-row flex-wrap justify-between gap-2 border-border-subtle pb-3"
                style={{ borderBottomWidth: StyleSheet.hairlineWidth }}
              >
                <Text textRole="body">{date(day)}</Text>
                <Text textRole="body" className="font-t3-medium tabular-nums">
                  {duration(seconds, ko)}
                </Text>
              </View>
            ))}
            {worked.length > limit ? (
              <Pressable
                accessibilityRole="button"
                className="min-h-11 items-center justify-center"
                onPress={() => setLimit(limit + 30)}
              >
                <Text textRole="body" className="text-primary-text">
                  {ko ? "더 보기" : "Show more"}
                </Text>
              </Pressable>
            ) : null}
          </>
        ) : null}
      </ScreenScrollView>
    </SettingsScreen>
  );
}
