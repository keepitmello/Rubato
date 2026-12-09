// Rubato: Settings › Environments › selected computer (macOS or Windows) — restart or update its
// Rubato from the phone (macRestart.ts). Asks first, then follows the job through the computer's
// absence to its result. An update runs on that computer's own release updater (update-app), never
// T3's server update.
import { AuthEnvironmentMaintainScope, type EnvironmentId } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { Alert, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow } from "../../components/ui/ListActionRow";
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
  const gt = useGT();
  const canMaintain = useEnvironmentScope(props.environmentId, AuthEnvironmentMaintainScope);
  const canRestart = props.supported && props.connected && canMaintain;
  const [job, setJob] = useState<{ token: string; startedAt: number; kind: MacJobKind } | null>(null);
  const [view, setView] = useState<ReturnType<typeof describeMacRestart>>({ phase: "idle" });
  const [lastStatus, setLastStatus] = useState<MacRestartStatus | null>(null);
  const [starting, setStarting] = useState<MacJobKind | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);
  const settled = view.phase === "idle" || view.phase === "succeeded" ||
    view.phase === "failed" || view.phase === "unconfirmed";

  // While a restart runs, ask the Mac again; no answer means it is between processes.
  useEffect(() => {
    if (job === null || settled) return;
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
  }, [props.environmentId, job, settled]);

  function startJob(kind: MacJobKind) {
    setStarting(kind);
    postRubato<{ token: string }>(props.environmentId, APP_ROUTE, kind === "update" ? "update-app" : "restart-app")
      .then((answer) => {
        if (!mounted.current) return;
        if (!answer?.token) throw new Error("Missing token");
        setView({ phase: "building" });
        setLastStatus(null);
        setJob({ token: answer.token, startedAt: Date.now(), kind });
      })
      .catch((error: unknown) => {
        if (!mounted.current) return;
        const message = !isRubatoRequestError(error)
          ? kind === "update"
            ? gt`The computer did not take the update.`
            : gt`The computer did not take the restart.`
          : error.status === 404
            ? kind === "update"
              ? gt`Update Rubato once on this computer (Settings › General) to update it from the phone.`
              : gt`Update Rubato on this computer to restart it from the phone.`
            : error.message;
        Alert.alert(kind === "update" ? gt`Could not update` : gt`Could not restart`, message);
      })
      .finally(() => mounted.current && setStarting(null));
  }

  function start() {
    Alert.alert(
      gt`Restart Rubato on ${{ mac: props.label }}?`,
      gt`Rubato waits for running work to finish, then reopens.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        { text: gt`Restart`, onPress: () => startJob("restart") },
      ],
    );
  }

  function startUpdate() {
    const version = props.targetVersion;
    if (!version) return;
    Alert.alert(
      gt`Update ${{ mac: props.label }} to Rubato ${{ version }}?`,
      gt`Rubato downloads the update, waits for running work to finish, then installs it and reopens.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        { text: gt({ context: "verb, install an update" })`Update`, onPress: () => startJob("update") },
      ],
    );
  }

  function restartNow() {
    Alert.alert(gt`Restart now?`, gt`Work still running there will be interrupted.`, [
      { text: gt`Keep waiting`, style: "cancel" },
      {
        text: gt`Restart now`,
        style: "destructive",
        onPress: () =>
          void postRubato(props.environmentId, APP_ROUTE, "restart-now").catch((error: unknown) => {
            if (mounted.current)
              Alert.alert(gt`Could not restart now`, error instanceof Error ? error.message : String(error));
          }),
      },
    ]);
  }

  // Keep a requested restart visible while the connection (and its config) is down.
  if (!props.supported && job === null && starting === null) return null;
  const line = macRestartLine(view, job?.kind ?? "restart", lastStatus?.updater);
  const updating = job?.kind === "update" && !settled;
  const description = !settled
    ? null
    : !props.connected
      ? gt`Connect to this computer to restart Rubato.`
      : !canMaintain
        ? gt`This connection does not have permission to restart Rubato.`
        : null;
  return (
    <SettingsSection
      title="Rubato"
      footer={gt`This phone reconnects automatically when Rubato is back.`}
    >
      <View>
        {props.targetVersion || updating ? (
          <ListActionRow
            icon="arrow.up.circle"
            label={props.targetVersion ? gt`Update to ${{ version: props.targetVersion }}` : gt`Updating Rubato`}
            loading={updating || starting === "update"}
            disabled={!canRestart || starting !== null || !settled || !props.targetVersion}
            onPress={startUpdate}
          />
        ) : null}
        <ListActionRow
          icon="arrow.clockwise"
          label={gt`Restart Rubato`}
          {...(description === null ? {} : { description })}
          loading={starting === "restart" || (job?.kind !== "update" && !settled)}
          disabled={!canRestart || starting !== null || !settled}
          onPress={start}
        />
        {canRestart && view.phase === "draining" && !view.now ? (
          <ListActionRow icon="bolt.circle" label={gt`Restart now`} tone="danger" onPress={restartNow} />
        ) : null}
        {line ? (
          <Text className="px-4 pb-3 text-sm text-foreground-muted" selectable={view.phase === "failed"}>
            {line}
          </Text>
        ) : null}
      </View>
    </SettingsSection>
  );
}
