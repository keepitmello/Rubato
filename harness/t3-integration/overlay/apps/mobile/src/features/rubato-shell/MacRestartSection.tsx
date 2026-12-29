// Rubato: Settings › Environments › selected computer (macOS or Windows) — restart or update its
// Rubato from the phone (macRestart.ts). Asks first, then follows the job through the computer's
// absence to its result. An update runs on that computer's own release updater (update-app), never
// T3's server update.
import { useIsFocused } from "@react-navigation/native";
import { AuthEnvironmentMaintainScope, type EnvironmentId } from "@t3tools/contracts";
import { useLocale } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { Alert, Pressable, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { useAppForeground } from "../../lib/appState";
import { useEnvironmentScope } from "../../state/session";
import { isRubatoRequestError, postRubato } from "../companions/rubatoHttp";
import { SettingsSection } from "../settings/components/SettingsSection";
import { describeMacRestart, macRestartLine, type MacJobKind, type MacRestartStatus } from "./macRestart";

const APP_ROUTE = "/rubato/app";
const POLL_MS = 3_000;

export function MacRestartSection(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connected: boolean;
  readonly supported: boolean;
  /** The newer release the phone's check found for this computer; null when none or unchecked. */
  readonly targetVersion?: string | null;
}) {
  const locale = useLocale();
  const ko = locale.startsWith("ko");
  const l = (korean: string, english: string) => (ko ? korean : english);
  const focused = useIsFocused();
  const foreground = useAppForeground();
  const canMaintain = useEnvironmentScope(props.environmentId, AuthEnvironmentMaintainScope);
  const canRestart = props.supported && props.connected && canMaintain;
  const [job, setJob] = useState<{ token: string; startedAt: number; kind: MacJobKind } | null>(null);
  const [view, setView] = useState<ReturnType<typeof describeMacRestart>>({ phase: "idle" });
  const [lastStatus, setLastStatus] = useState<MacRestartStatus | null>(null);
  const [starting, setStarting] = useState<MacJobKind | null>(null);
  const [showLog, setShowLog] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);
  const settled = view.phase === "idle" || view.phase === "succeeded" ||
    view.phase === "failed" || view.phase === "unconfirmed";

  // The computer owns the job. Only poll while its status is visible; read it immediately on return.
  useEffect(() => {
    if (job === null || settled || !focused || !foreground) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let stopped = false;
    const poll = async () => {
      const next = await postRubato<MacRestartStatus>(
        props.environmentId,
        APP_ROUTE,
        "restart-status",
        {},
        { timeoutMs: 5_000, signal: controller.signal },
      ).catch(() => null);
      if (stopped) return;
      if (next) setLastStatus(next);
      setView(describeMacRestart(job.token, next, Date.now() - job.startedAt));
      timer = setTimeout(poll, POLL_MS);
    };
    void poll();
    return () => {
      stopped = true;
      controller.abort();
      clearTimeout(timer);
    };
  }, [props.environmentId, job, settled, focused, foreground]);

  function startJob(kind: MacJobKind) {
    setStarting(kind);
    postRubato<{ token: string }>(props.environmentId, APP_ROUTE, kind === "update" ? "update-app" : "restart-app")
      .then((answer) => {
        if (!mounted.current) return;
        if (!answer?.token) throw new Error("Missing token");
        setView({ phase: "building" });
        setLastStatus(null);
        setShowLog(false);
        setJob({ token: answer.token, startedAt: Date.now(), kind });
      })
      .catch((error: unknown) => {
        if (!mounted.current) return;
        console.warn(`[MacRestartSection] ${kind} request failed:`, error);
        const message = !isRubatoRequestError(error)
          ? kind === "update"
            ? l("컴퓨터에서 업데이트 요청을 처리할 수 없습니다.", "The computer did not accept the update.")
            : l("컴퓨터에서 재시작 요청을 처리할 수 없습니다.", "The computer did not accept the restart.")
          : error.status === 404
            ? kind === "update"
              ? l("휴대폰에서 업데이트하려면 먼저 이 컴퓨터의 Rubato(설정 › 일반)에서 한 번 업데이트하세요.", "Update Rubato once on this computer (Settings › General) to update it from the phone.")
              : l("휴대폰에서 재시작하려면 먼저 이 컴퓨터의 Rubato를 업데이트하세요.", "Update Rubato on this computer to restart it from the phone.")
            : error.code === "unavailable" || error.code === "network"
              ? error.message
              : l("연결을 확인하고 다시 시도하세요.", "Check your connection and try again.");
        Alert.alert(
          kind === "update" ? l("업데이트할 수 없습니다", "Could not update") : l("재시작할 수 없습니다", "Could not restart"),
          message,
        );
      })
      .finally(() => mounted.current && setStarting(null));
  }

  function start() {
    Alert.alert(
      ko ? `${props.label}의 Rubato를 재시작할까요?` : `Restart Rubato on ${props.label}?`,
      l("진행 중인 작업이 끝나면 Rubato가 다시 열립니다.", "Rubato waits for running work to finish, then reopens."),
      [
        { text: l("취소하기", "Cancel"), style: "cancel" },
        { text: l("재시작하기", "Restart"), onPress: () => startJob("restart") },
      ],
    );
  }

  function startUpdate() {
    const version = props.targetVersion;
    if (!version) return;
    Alert.alert(
      ko ? `${props.label}의 Rubato를 ${version} 버전으로 업데이트할까요?` : `Update ${props.label} to Rubato ${version}?`,
      l("업데이트를 다운로드한 뒤 진행 중인 작업이 끝나면 설치하고 다시 엽니다.", "Rubato downloads the update, waits for running work to finish, then installs it and reopens."),
      [
        { text: l("취소하기", "Cancel"), style: "cancel" },
        { text: l("업데이트하기", "Update"), onPress: () => startJob("update") },
      ],
    );
  }

  function restartNow() {
    Alert.alert(
      l("지금 재시작할까요?", "Restart now?"),
      l("진행 중인 작업이 중단됩니다.", "Work still running there will be interrupted."),
      [
      { text: l("계속 기다리기", "Keep waiting"), style: "cancel" },
      {
        text: l("지금 재시작하기", "Restart now"),
        style: "destructive",
        onPress: () =>
          void postRubato(props.environmentId, APP_ROUTE, "restart-now").catch((error: unknown) => {
            console.warn("[MacRestartSection] restart-now failed:", error);
            if (mounted.current)
              Alert.alert(
                l("지금 재시작할 수 없습니다", "Could not restart now"),
                l("연결을 확인하고 다시 시도하세요.", "Check your connection and try again."),
              );
          }),
      },
    ]);
  }

  // Keep a requested restart visible while the connection (and its config) is down.
  if (!props.supported && job === null && starting === null) return null;
  const line = macRestartLine(view, job?.kind ?? "restart", lastStatus?.updater, locale);
  const updating = job?.kind === "update" && !settled;
  const description = !settled
    ? null
    : !props.connected
      ? l("Rubato를 재시작하려면 이 컴퓨터에 연결하세요.", "Connect to this computer to restart Rubato.")
      : !canMaintain
        ? l("이 연결에는 Rubato를 재시작할 권한이 없습니다.", "This connection does not have permission to restart Rubato.")
        : null;
  return (
    <SettingsSection
      title="Rubato"
      footer={l("Rubato가 다시 열리면 이 휴대폰이 자동으로 다시 연결됩니다.", "This phone reconnects automatically when Rubato is back.")}
    >
      <View>
        {props.targetVersion || updating ? (
          <ListActionRow
            icon="arrow.up.circle"
            label={
              props.targetVersion
                ? ko
                  ? `${props.targetVersion} 버전으로 업데이트하기`
                  : `Update to ${props.targetVersion}`
                : l("Rubato 업데이트 중", "Updating Rubato")
            }
            loading={updating || starting === "update"}
            disabled={!canRestart || starting !== null || !settled || !props.targetVersion}
            onPress={startUpdate}
          />
        ) : null}
        <ListActionRow
          icon="arrow.clockwise"
          label={l("Rubato 재시작하기", "Restart Rubato")}
          {...(description === null ? {} : { description })}
          loading={starting === "restart" || (job?.kind !== "update" && !settled)}
          disabled={!canRestart || starting !== null || !settled}
          onPress={start}
        />
        {canRestart && view.phase === "draining" && !view.now ? (
          <ListActionRow icon="bolt.circle" label={l("지금 재시작하기", "Restart now")} tone="danger" onPress={restartNow} />
        ) : null}
        {line ? (
          <View className="px-4 pb-3 gap-1">
            <Text className="text-sm text-foreground-muted" selectable={view.phase === "failed"}>
              {line}
            </Text>
            {view.phase === "failed" && view.log ? (
              <>
                <Pressable accessibilityRole="button" onPress={() => setShowLog((open) => !open)} className="self-start py-0.5 active:opacity-60">
                  <Text className="text-xs text-primary">
                    {showLog ? l("로그 경로 숨기기", "Hide log path") : l("로그 경로 보기", "View log path")}
                  </Text>
                </Pressable>
                {showLog ? (
                  <Text className="text-xs text-foreground-muted" selectable>
                    {view.log}
                  </Text>
                ) : null}
              </>
            ) : null}
          </View>
        ) : null}
      </View>
    </SettingsSection>
  );
}
