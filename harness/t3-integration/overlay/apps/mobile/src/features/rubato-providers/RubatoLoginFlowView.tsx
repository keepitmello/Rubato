// Mobile sign-in flow for all Rubato `/rubato/auth/*` providers:
// - Codex (`openai-codex`): auto-answers `device_code` (avoids localhost:1455 callback)
// - Anthropic (`anthropic`): auto-answers `copy_code` (open URL + paste code) & supports `setup-token`
// - xAI (`xai`): device code OAuth and API key
// - Cursor (`cursor`): browser approval URL + live polling
// - API-key providers (`b-ai`, `opengateway`, `nanogpt`, `kiro`, `opencode`, `google-vertex`): secret input
//
// Secrets are kept only in transient component state, cleared on submit/unmount,
// never persisted on the phone, and never written to logs.
import type { EnvironmentId } from "@t3tools/contracts";
import * as Clipboard from "expo-clipboard";
import { useEffect, useRef, useState } from "react";
import { AppState, Pressable, StyleSheet, TextInput, View } from "react-native";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { tryCopyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { SettingsSection } from "../settings/components/SettingsSection";
import { useProviderCopy } from "./providerCopy";
import {
  rubatoAuth,
  type LoginJob,
  type LoginMethod,
  type ProviderStatus,
} from "./rubatoAuthClient";
import {
  classifyLoginJob,
  hasExistingSetupToken,
  isAutoAnswerExhausted,
  isMultilineSecretProvider,
  isPollUnreachable,
  markAutoAnswerAccepted,
  markAutoAnswerFailed,
  mobileLoginMethodLabelKey,
  planMobileAutoAnswer,
  providerDisplayName,
  reconcileAutoAnswerOnPoll,
  shouldAutoStartSingleMethod,
  validateLoginAnswer,
  type AutoAnswerTracker,
} from "./rubatoProvidersLogic";

const HAIRLINE_TOP = { borderTopWidth: StyleSheet.hairlineWidth };
const POLL_INTERVAL_MS = 1_000;

export interface RubatoLoginFlowViewProps {
  readonly environmentId: EnvironmentId;
  readonly provider: ProviderStatus;
  readonly onConnected: () => void;
  readonly onCancel: () => void;
  readonly onRunningChange?: (running: boolean) => void;
}

export function RubatoLoginFlowView({
  environmentId,
  provider,
  onConnected,
  onCancel,
  onRunningChange,
}: RubatoLoginFlowViewProps) {
  const { t } = useProviderCopy();
  const providerName = providerDisplayName(provider);
  const existingSetupToken = hasExistingSetupToken(provider);

  const [job, setJob] = useState<LoginJob | null>(null);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<string | null>(null);
  const [inputValue, setInputValue] = useState("");
  const [revealSecret, setRevealSecret] = useState(false);
  const [sending, setSending] = useState(false);
  const [inputError, setInputError] = useState<string | null>(null);
  const [pollWarning, setPollWarning] = useState(false);
  const [copiedTarget, setCopiedTarget] = useState<"code" | "link" | null>(null);
  const [autoAnswer, setAutoAnswer] = useState<AutoAnswerTracker | null>(null);

  const jobRef = useRef<LoginJob | null>(null);
  const autoStartedRef = useRef(false);
  const completedRef = useRef(false);
  const pollFailuresRef = useRef(0);
  const mountedRef = useRef(true);

  const running = job?.status === "running";

  useEffect(() => {
    jobRef.current = job;
  }, [job]);

  useEffect(() => {
    onRunningChange?.(Boolean(running || starting));
  }, [onRunningChange, running, starting]);

  // Clear transient secret input and cancel any running job on unmount.
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      setInputValue("");
      const activeJob = jobRef.current;
      if (activeJob && activeJob.status === "running") {
        void rubatoAuth.cancel(environmentId, activeJob.id).catch(() => undefined);
      }
    };
  }, [environmentId]);

  const startMethod = async (method: LoginMethod) => {
    setStarting(true);
    setStartError(null);
    setInputError(null);
    setInputValue("");
    setRevealSecret(false);
    setPollWarning(false);
    setAutoAnswer(null);
    completedRef.current = false;
    pollFailuresRef.current = 0;
    let created: LoginJob | null = null;
    let failed = false;
    try {
      created = await rubatoAuth.login(environmentId, provider.id, method);
    } catch {
      failed = true;
    }
    if (failed) {
      if (mountedRef.current) setStartError(t("Could not start sign-in. Try again."));
    } else if (created !== null) {
      if (mountedRef.current) {
        jobRef.current = created;
        setJob(created);
      } else if (created.status === "running") {
        // Cancel a late-created login job if the view unmounted while waiting.
        void rubatoAuth.cancel(environmentId, created.id).catch(() => undefined);
      }
    }
    if (mountedRef.current) setStarting(false);
  };

  // Auto-start single-method providers (Codex, Cursor, API-key providers).
  useEffect(() => {
    if (autoStartedRef.current) return;
    const only = shouldAutoStartSingleMethod(provider.methods);
    if (!only) return;
    autoStartedRef.current = true;
    void startMethod(only);
  }, [provider.methods, startMethod]);

  // Reset input when a new prompt arrives.
  const promptId = job?.prompt?.id;
  useEffect(() => {
    setInputValue("");
    setInputError(null);
    setRevealSecret(false);
  }, [promptId]);

  // Reset copied badge when URL/code changes.
  useEffect(() => {
    setCopiedTarget(null);
  }, [job?.authUrl?.url, job?.deviceCode?.userCode]);

  // Auto-select headless-safe OAuth methods (Codex -> device_code, Anthropic -> copy_code)
  // with poll-gated retry so dropped POSTs recover without double-answering lost responses.
  useEffect(() => {
    const plan = planMobileAutoAnswer(job, autoAnswer);
    if (plan.action !== "send") return;
    setAutoAnswer(plan.nextTracker);
    void rubatoAuth
      .answer(environmentId, plan.jobId, plan.promptId, plan.optionId)
      .then(
        (next) => {
          if (!mountedRef.current || jobRef.current?.id !== plan.jobId) return;
          setAutoAnswer((current) =>
            markAutoAnswerAccepted(current, plan.jobId, plan.promptId),
          );
          jobRef.current = next;
          setJob(next);
        },
        () => {
          if (!mountedRef.current || jobRef.current?.id !== plan.jobId) return;
          setAutoAnswer((current) =>
            markAutoAnswerFailed(current, plan.jobId, plan.promptId),
          );
        },
      );
  }, [autoAnswer, environmentId, job]);

  // Poll login job state + trigger an immediate poll when returning from mobile browser.
  useEffect(() => {
    if (!job || job.status !== "running") return;
    let alive = true;
    const jobId = job.id;
    const pollAbort = new AbortController();
    pollFailuresRef.current = 0;
    setPollWarning(false);

    const pollOnce = async () => {
      if (!alive) return;
      try {
        const next = await rubatoAuth.loginState(environmentId, jobId, pollAbort.signal);
        if (!alive) return;
        pollFailuresRef.current = 0;
        setPollWarning(false);
        setAutoAnswer((current) => reconcileAutoAnswerOnPoll(next, current));
        jobRef.current = next;
        setJob(next);
      } catch {
        if (!alive) return;
        pollFailuresRef.current += 1;
        if (isPollUnreachable(pollFailuresRef.current)) {
          setPollWarning(true);
        }
      }
    };

    const timer = setInterval(() => {
      void pollOnce();
    }, POLL_INTERVAL_MS);

    const appStateSub = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active") {
        pollFailuresRef.current = 0;
        setPollWarning(false);
        void pollOnce();
      }
    });

    return () => {
      alive = false;
      pollAbort.abort();
      clearInterval(timer);
      appStateSub.remove();
    };
  }, [environmentId, job?.id, job?.status]);

  // Notify parent once when the login job completes.
  useEffect(() => {
    if (!job || job.status !== "done" || completedRef.current) return;
    completedRef.current = true;
    setInputValue("");
    onConnected();
  }, [job, onConnected]);

  const sendAnswer = async (rawAnswer: string, skipValidation = false) => {
    if (!job || job.status !== "running" || !job.prompt) return;
    let reply = rawAnswer;
    if (!skipValidation) {
      const check = validateLoginAnswer(job.method, job.prompt.kind, rawAnswer);
      if (!check.ok) {
        setInputError(
          check.reason === "invalid_setup_token"
            ? t("Token must start with sk-ant-oat….")
            : t("Enter a value to continue."),
        );
        return;
      }
      reply = check.value;
    }
    const activeJobId = job.id;
    const activePromptId = job.prompt.id;
    setSending(true);
    setInputError(null);
    let next: LoginJob | null = null;
    let failed = false;
    try {
      next = await rubatoAuth.answer(environmentId, activeJobId, activePromptId, reply);
    } catch {
      failed = true;
    }
    if (failed) {
      if (mountedRef.current) setInputError(t("Could not send the answer. Try again."));
    } else if (next !== null && mountedRef.current) {
      setInputValue("");
      jobRef.current = next;
      setJob(next);
    }
    if (mountedRef.current) setSending(false);
  };

  const handleSecretSubmit = (rawAnswer: string, replacingSetupToken: boolean) => {
    if (!job || job.status !== "running" || !job.prompt) return;
    if (!replacingSetupToken) {
      void sendAnswer(rawAnswer);
      return;
    }
    const check = validateLoginAnswer(job.method, job.prompt.kind, rawAnswer);
    if (!check.ok) {
      setInputError(
        check.reason === "invalid_setup_token"
          ? t("Token must start with sk-ant-oat….")
          : t("Enter a value to continue."),
      );
      return;
    }
    const validated = check.value;
    Dialog.confirm({
      title: t("Replace setup token?"),
      message: t(
        "The existing Claude setup token on your Mac will be overwritten. Your OAuth accounts stay untouched.",
      ),
      confirmText: t("Replace"),
      destructive: true,
      onConfirm: () => {
        void sendAnswer(validated, true);
      },
    });
  };

  const handleCancel = async () => {
    setInputValue("");
    if (job && job.status === "running") {
      let cancelled: LoginJob | null = null;
      try {
        cancelled = await rubatoAuth.cancel(environmentId, job.id);
      } catch {
        // Ignore cancel errors; close the view cleanly.
      }
      if (cancelled !== null && mountedRef.current) setJob(cancelled);
    }
    onCancel();
  };

  const handleCopy = async (value: string, target: "code" | "link") => {
    const ok = await tryCopyTextWithHaptic(value, { target });
    if (!mountedRef.current) return;
    if (ok) setCopiedTarget(target);
    else setInputError(t("Could not copy to clipboard."));
  };

  const handleOpenUrl = async (url: string) => {
    setInputError(null);
    const opened = await tryOpenExternalUrl(url, "provider-auth");
    if (!opened && mountedRef.current) {
      setInputError(t("Could not open the sign-in page."));
    }
  };

  const handlePasteFromClipboard = async () => {
    let text = "";
    let failed = false;
    try {
      text = await Clipboard.getStringAsync();
    } catch {
      failed = true;
    }
    if (!mountedRef.current) return;
    if (failed) {
      if (mountedRef.current) setInputError(t("Could not read clipboard."));
    } else if (text) {
      setInputValue(text);
      setInputError(null);
    }
  };

  const handleResetToMethods = () => {
    jobRef.current = null;
    setJob(null);
    setAutoAnswer(null);
    setStartError(null);
    setInputError(null);
    setInputValue("");
    const only = shouldAutoStartSingleMethod(provider.methods);
    if (only) {
      void startMethod(only);
    }
  };

  // Method selection screen for multi-method providers (xAI, Anthropic).
  if (!job && !starting) {
    return (
      <View className="gap-5">
        <SettingsSection title={t("Choose a sign-in method")}>
          {provider.methods.map((method, index) => {
            const isReplacingToken = method === "setup-token" && existingSetupToken;
            const labelKey = mobileLoginMethodLabelKey(provider.id, method, {
              hasExistingSetupToken: existingSetupToken,
            });
            return (
              <View
                key={method}
                className="border-border-subtle"
                style={index > 0 ? HAIRLINE_TOP : undefined}
              >
                <ListActionRow
                  icon={
                    method === "api_key" || method === "setup-token"
                      ? "pencil"
                      : "person.crop.circle"
                  }
                  label={t(labelKey)}
                  description={
                    isReplacingToken
                      ? t("Replaces the setup token currently saved on your Mac.")
                      : undefined
                  }
                  detail={index === 0 ? t("Recommended") : undefined}
                  onPress={() => void startMethod(method)}
                />
              </View>
            );
          })}
        </SettingsSection>

        {startError ? (
          <Text accessibilityRole="alert" textRole="footnote" className="px-2 text-danger-foreground">
            {startError}
          </Text>
        ) : null}
      </View>
    );
  }

  if (!job || starting) {
    return (
      <SettingsSection>
        <View className="flex-row items-center gap-3 px-4 py-4">
          <AppActivityIndicator colorClassName="accent-icon" />
          <Text textRole="body" className="text-foreground-muted">
            {t("Starting…")}
          </Text>
        </View>
      </SettingsSection>
    );
  }

  const view = classifyLoginJob(job, {
    autoAnswerExhausted: isAutoAnswerExhausted(job, autoAnswer),
  });
  const multilineSecret = isMultilineSecretProvider(job.provider, job.method);
  const replacingSetupToken = job.method === "setup-token" && existingSetupToken;

  return (
    <View className="gap-5">
      {view.kind === "starting" ? (
        <SettingsSection>
          <View className="flex-row items-center gap-3 px-4 py-4">
            <AppActivityIndicator colorClassName="accent-icon" />
            <Text textRole="body" className="text-foreground-muted">
              {t("Starting…")}
            </Text>
          </View>
        </SettingsSection>
      ) : null}

      {view.kind === "device_code" ? (
        <>
          <SettingsSection
            footer={t(
              "Copy the code, open the verification page, and approve sign-in. This screen updates automatically.",
            )}
          >
            <View className="gap-4 px-4 py-4">
              <Text textRole="footnote" className="text-foreground-muted">
                {t("Enter this code on the verification page:")}
              </Text>
              <View className="items-center rounded-xl border-[0.5px] border-border-subtle bg-subtle px-4 py-4">
                <Text
                  selectable
                  className="font-mono text-2xl font-t3-bold tracking-widest tabular-nums text-foreground"
                >
                  {view.userCode}
                </Text>
              </View>
              <View className="gap-2.5">
                <Button
                  label={copiedTarget === "code" ? t("Copied") : t("Copy code")}
                  icon={copiedTarget === "code" ? "checkmark" : "doc.on.doc"}
                  tone="secondary"
                  fullWidth
                  onPress={() => void handleCopy(view.userCode, "code")}
                />
                <Button
                  label={t("Open verification page")}
                  icon="safari"
                  tone="primary"
                  fullWidth
                  onPress={() => void handleOpenUrl(view.verificationUri)}
                />
              </View>
            </View>
            <View className="border-border-subtle" style={HAIRLINE_TOP}>
              <ListActionRow
                icon={copiedTarget === "link" ? "checkmark" : "link"}
                label={copiedTarget === "link" ? t("Copied") : t("Copy link")}
                onPress={() => void handleCopy(view.verificationUri, "link")}
              />
            </View>
          </SettingsSection>

          <SettingsSection>
            <View className="flex-row items-center gap-3 px-4 py-3.5">
              <AppActivityIndicator colorClassName="accent-primary-text" />
              <Text textRole="footnote" className="flex-1 text-foreground-muted">
                {t("Waiting for approval…")}
              </Text>
            </View>
          </SettingsSection>
        </>
      ) : null}

      {view.kind === "auth_url_polling" ? (
        <>
          <SettingsSection
            footer={t(
              "Approve sign-in in your browser, then return here. This screen updates automatically.",
            )}
          >
            <View className="gap-3 px-4 py-4">
              <Button
                label={t("Open sign-in page")}
                icon="safari"
                tone="primary"
                fullWidth
                onPress={() => void handleOpenUrl(view.url)}
              />
            </View>
            <View className="border-border-subtle" style={HAIRLINE_TOP}>
              <ListActionRow
                icon={copiedTarget === "link" ? "checkmark" : "link"}
                label={copiedTarget === "link" ? t("Copied") : t("Copy link")}
                onPress={() => void handleCopy(view.url, "link")}
              />
            </View>
          </SettingsSection>

          <SettingsSection>
            <View className="flex-row items-center gap-3 px-4 py-3.5">
              <AppActivityIndicator colorClassName="accent-primary-text" />
              <Text textRole="footnote" className="flex-1 text-foreground-muted">
                {t("Waiting for browser approval…")}
              </Text>
            </View>
          </SettingsSection>
        </>
      ) : null}

      {view.kind === "auth_url_with_code" ? (
        <>
          <SettingsSection
            footer={t(
              "Open the sign-in page, finish signing in, then paste the code shown by Anthropic below.",
            )}
          >
            <View className="gap-3 px-4 py-4">
              <Button
                label={t("Open sign-in page")}
                icon="safari"
                tone="primary"
                fullWidth
                onPress={() => void handleOpenUrl(view.url)}
              />
            </View>
            <View className="border-border-subtle" style={HAIRLINE_TOP}>
              <ListActionRow
                icon={copiedTarget === "link" ? "checkmark" : "link"}
                label={copiedTarget === "link" ? t("Copied") : t("Copy link")}
                onPress={() => void handleCopy(view.url, "link")}
              />
            </View>
          </SettingsSection>

          <SettingsSection title={t("Authorization code")}>
            <View className="gap-3 px-4 py-4">
              <TextInput
                accessibilityLabel={t("Authorization code")}
                className="min-h-11 rounded-xl border-[0.5px] border-input-border bg-input px-3 py-2.5 font-mono text-sm text-foreground"
                placeholderTextColorClassName="accent-placeholder"
                placeholder={view.prompt.placeholder ?? t("Paste authorization code")}
                autoCapitalize="none"
                autoCorrect={false}
                editable={!sending}
                value={inputValue}
                onChangeText={(text) => {
                  setInputValue(text);
                  if (inputError) setInputError(null);
                }}
              />
              <View className="flex-row gap-2">
                <View className="flex-1">
                  <Button
                    label={t("Paste")}
                    tone="secondary"
                    fullWidth
                    disabled={sending}
                    onPress={() => void handlePasteFromClipboard()}
                  />
                </View>
                <View className="flex-1">
                  <Button
                    label={t("Submit")}
                    tone="primary"
                    fullWidth
                    loading={sending}
                    disabled={!inputValue.trim()}
                    onPress={() => void sendAnswer(inputValue)}
                  />
                </View>
              </View>
            </View>
          </SettingsSection>
        </>
      ) : null}

      {view.kind === "secret_prompt" ? (
        <SettingsSection
          title={
            replacingSetupToken
              ? t("Replace setup token")
              : job.method === "setup-token"
                ? t("Setup token")
                : t("API key")
          }
          footer={
            job.method === "setup-token"
              ? t(
                  "Paste a token starting with sk-ant-oat…. Run `claude setup-token` on your Mac to generate one.",
                )
              : multilineSecret
                ? t(
                    "Paste a service account JSON or Vertex express API key. Stored in your Mac's Keychain.",
                  )
                : t("Enter the API key to save on your Mac. It is not stored on this device.")
          }
        >
          <View className="gap-3 px-4 py-4">
            {replacingSetupToken ? (
              <View className="flex-row items-start gap-2.5 rounded-xl border-[0.5px] border-warning-border bg-warning px-3 py-2.5">
                <SymbolView
                  name="exclamationmark.triangle"
                  size={16}
                  tintColorClassName="accent-warning-foreground"
                  type="monochrome"
                />
                <Text textRole="footnote" className="flex-1 text-warning-foreground">
                  {t(
                    "A Claude setup token is already saved on your Mac. Saving a new token replaces it and signs out tools sharing the previous token.",
                  )}
                </Text>
              </View>
            ) : null}
            <View className="flex-row items-center gap-2">
              <TextInput
                accessibilityLabel={
                  replacingSetupToken
                    ? t("Replace setup token")
                    : job.method === "setup-token"
                      ? t("Setup token")
                      : t("API key")
                }
                className={
                  multilineSecret
                    ? "min-h-24 flex-1 rounded-xl border-[0.5px] border-input-border bg-input px-3 py-2.5 font-mono text-sm text-foreground"
                    : "min-h-11 flex-1 rounded-xl border-[0.5px] border-input-border bg-input px-3 py-2.5 font-mono text-sm text-foreground"
                }
                placeholderTextColorClassName="accent-placeholder"
                placeholder={
                  view.prompt.placeholder ??
                  (job.method === "setup-token" ? "sk-ant-oat…" : providerName)
                }
                secureTextEntry={!multilineSecret && !revealSecret}
                multiline={multilineSecret}
                textAlignVertical={multilineSecret ? "top" : "center"}
                autoCapitalize="none"
                autoCorrect={false}
                editable={!sending}
                value={inputValue}
                onChangeText={(text) => {
                  setInputValue(text);
                  if (inputError) setInputError(null);
                }}
              />
              {!multilineSecret ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={revealSecret ? t("Hide value") : t("Show value")}
                  onPress={() => setRevealSecret((prev) => !prev)}
                  className="h-11 w-11 items-center justify-center rounded-xl bg-subtle active:opacity-70"
                >
                  <SymbolView
                    name={revealSecret ? "eye.slash" : "eye"}
                    size={18}
                    tintColorClassName="accent-icon"
                    type="monochrome"
                  />
                </Pressable>
              ) : null}
            </View>
            <View className="flex-row gap-2">
              <View className="flex-1">
                <Button
                  label={t("Paste")}
                  tone="secondary"
                  fullWidth
                  disabled={sending}
                  onPress={() => void handlePasteFromClipboard()}
                />
              </View>
              <View className="flex-1">
                <Button
                  label={replacingSetupToken ? t("Replace") : t("Save")}
                  tone={replacingSetupToken ? "danger" : "primary"}
                  fullWidth
                  loading={sending}
                  disabled={!inputValue.trim()}
                  onPress={() => handleSecretSubmit(inputValue, replacingSetupToken)}
                />
              </View>
            </View>
          </View>
        </SettingsSection>
      ) : null}

      {view.kind === "text_prompt" ? (
        <SettingsSection>
          <View className="gap-3 px-4 py-4">
            {view.prompt.message ? (
              <Text textRole="footnote" className="text-foreground-muted">
                {view.prompt.message}
              </Text>
            ) : null}
            <TextInput
              accessibilityLabel={view.prompt.message || t("Authorization code")}
              className="min-h-11 rounded-xl border-[0.5px] border-input-border bg-input px-3 py-2.5 text-base text-foreground"
              placeholderTextColorClassName="accent-placeholder"
              placeholder={view.prompt.placeholder ?? undefined}
              autoCapitalize="none"
              autoCorrect={false}
              editable={!sending}
              value={inputValue}
              onChangeText={(text) => {
                setInputValue(text);
                if (inputError) setInputError(null);
              }}
            />
            <Button
              label={t("Submit")}
              tone="primary"
              fullWidth
              loading={sending}
              disabled={!inputValue.trim()}
              onPress={() => void sendAnswer(inputValue)}
            />
          </View>
        </SettingsSection>
      ) : null}

      {view.kind === "select_prompt" ? (
        <SettingsSection title={view.prompt.message || t("Choose a sign-in method")}>
          {view.options.map((option, index) => (
            <ListChoiceRow
              key={option.id}
              label={option.label}
              selected={false}
              separated={index > 0}
              disabled={sending}
              onPress={() => void sendAnswer(option.id, true)}
            />
          ))}
        </SettingsSection>
      ) : null}

      {view.kind === "done" ? (
        <SettingsSection>
          <View className="flex-row items-center gap-3 px-4 py-4">
            <SymbolView
              name="checkmark.circle.fill"
              size={22}
              tintColorClassName="accent-adaptive-emerald-700-300"
              type="monochrome"
            />
            <Text textRole="body" className="flex-1 text-foreground">
              {t("Provider connected.")}
            </Text>
          </View>
        </SettingsSection>
      ) : null}

      {view.kind === "cancelled" || view.kind === "error" ? (
        <SettingsSection>
          <View className="gap-3 px-4 py-4">
            <Text
              accessibilityRole="alert"
              textRole="body"
              className={
                view.kind === "error" ? "text-danger-foreground" : "text-foreground-muted"
              }
            >
              {view.kind === "cancelled"
                ? t("Sign-in cancelled.")
                : t("Sign-in failed. Try again.")}
            </Text>
            <View className="flex-row gap-2">
              <View className="flex-1">
                <Button
                  label={t("Retry")}
                  tone="primary"
                  fullWidth
                  onPress={handleResetToMethods}
                />
              </View>
              <View className="flex-1">
                <Button label={t("Close")} tone="secondary" fullWidth onPress={onCancel} />
              </View>
            </View>
          </View>
        </SettingsSection>
      ) : null}

      {inputError ? (
        <Text accessibilityRole="alert" textRole="footnote" className="px-2 text-danger-foreground">
          {inputError}
        </Text>
      ) : null}

      {running && pollWarning ? (
        <Text textRole="footnote" className="px-2 text-warning-foreground">
          {t("Reconnecting to Mac…")}
        </Text>
      ) : null}

      {running ? (
        <Button
          label={t("Cancel")}
          tone="text"
          fullWidth
          onPress={() => void handleCancel()}
        />
      ) : null}
    </View>
  );
}
