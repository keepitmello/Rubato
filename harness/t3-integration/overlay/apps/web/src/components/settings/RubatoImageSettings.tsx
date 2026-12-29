import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { subscribeUiLanguage, uiLanguage } from "../../rubatoI18n";
import {
  rubatoImageSettings,
  type ImageDefaultModel,
  type ImageKeySource,
  type ImageSettingsStatus,
} from "../../state/rubatoImageSettings";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { toastManager } from "../ui/toast";
import { useReadyEnvironmentId } from "./RubatoMemorySettings";
import { SettingsRow, SettingsSection } from "./settingsLayout";

function sourceLabel(source: ImageKeySource, ko: boolean): string {
  if (source === "settings") return ko ? "직접 저장됨" : "Saved here";
  if (source === "auth") return ko ? "Rubato 인증에서 사용 중" : "From Rubato auth";
  if (source === "voice") return ko ? "음성 설정 키 자동 사용" : "Reusing Voice key";
  if (source === "memory") return ko ? "기억 설정 키 자동 사용" : "Reusing Memory key";
  if (source === "environment") return ko ? "환경변수에서 사용 중" : "From environment";
  return ko ? "미설정" : "Not configured";
}

export function RubatoImageSettingsSection() {
  const environmentId = useReadyEnvironmentId();
  const locale = useSyncExternalStore(subscribeUiLanguage, uiLanguage, uiLanguage);
  const ko = locale === "ko";
  const [status, setStatus] = useState<ImageSettingsStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [openaiDraft, setOpenaiDraft] = useState("");
  const [geminiDraft, setGeminiDraft] = useState("");

  const statusRevision = useRef(0);
  useEffect(() => {
    if (!environmentId) return;
    const revision = statusRevision.current;
    void rubatoImageSettings.status(environmentId).then((next) => {
      if (revision === statusRevision.current) setStatus(next);
    }).catch((cause: unknown) => {
      console.error("[RubatoImageSettings] load failed:", cause);
    });
    return () => { statusRevision.current += 1; };
  }, [environmentId]);

  const save = useCallback(
    async (patch: {
      readonly defaultModel?: ImageDefaultModel;
      readonly openaiApiKey?: string | null;
      readonly geminiApiKey?: string | null;
    }) => {
      if (!environmentId) return;
      const revision = statusRevision.current;
      setBusy(true);
      try {
        const next = await rubatoImageSettings.save(environmentId, patch);
        if (revision !== statusRevision.current) return;
        // The initial read can arrive after this newer acknowledgement.
        statusRevision.current += 1;
        setStatus(next);
        if (patch.openaiApiKey !== undefined) setOpenaiDraft("");
        if (patch.geminiApiKey !== undefined) setGeminiDraft("");
        toastManager.add({
          title: ko ? "이미지 설정을 저장했어요" : "Image settings saved",
          type: "success",
        });
      } catch (cause) {
        toastManager.add({
          title: ko ? "이미지 설정을 저장하지 못했어요" : "Failed to save image settings",
          description: cause instanceof Error ? cause.message : String(cause),
          type: "error",
        });
      } finally {
        setBusy(false);
      }
    },
    [environmentId, ko],
  );

  const defaultModel = status?.defaultModel ?? "gpt";
  const openaiInfo = status?.openaiApiKey;
  const geminiInfo = status?.geminiApiKey;

  return (
    <SettingsSection
      id="rubato-image-generation"
      title={ko ? "이미지 생성" : "Image generation"}
    >
      <SettingsRow
        title={ko ? "기본 이미지 모델" : "Default image model"}
        description={
          ko
            ? "에이전트가 모델을 따로 지정하지 않을 때 먼저 쓰는 모델이에요. 요청할 때 언제든 GPT-Image-2.6이나 Nano Banana 3로 골라 쓸 수 있어요."
            : "Used when an agent does not name a model. Agents can still choose GPT-Image-2.6 or Nano Banana 3 per request."
        }
        control={
          <Select
            value={defaultModel}
            disabled={busy || !environmentId}
            onValueChange={(next) => {
              if (next === "gpt" || next === "nano-banana-3") {
                void save({ defaultModel: next });
              }
            }}
          >
            <SelectTrigger size="sm" className="w-52">
              <SelectValue />
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="gpt">GPT-Image-2.6</SelectItem>
              <SelectItem value="nano-banana-3">Nano Banana 3</SelectItem>
            </SelectPopup>
          </Select>
        }
      />

      <SettingsRow
        title="OpenAI API key"
        description={
          openaiInfo?.configured
            ? `${sourceLabel(openaiInfo.source, ko)}${openaiInfo.preview ? ` (${openaiInfo.preview})` : ""} · ${ko ? "GPT-Image-2.6 4K·최저 모더레이션 사용" : "GPT-Image-2.6 4K & low moderation"}`
            : status?.codexFallbackReady
              ? ko
                ? "미설정 · 현재 ChatGPT Codex 구독 폴백으로 동작해요. Pro 월 API 크레딧 키를 넣으면 4K와 GPT-Image-2.6을 쓸 수 있어요."
                : "Not set · Falling back to ChatGPT Codex login. Add a Pro API key for 4K and GPT-Image-2.6."
              : ko
                ? "GPT-Image-2.6(최대 4K) 생성·편집에 써요. 비워 두면 ChatGPT Codex 로그인으로 폴백해요."
                : "Used for GPT-Image-2.6 (up to 4K). Falls back to ChatGPT Codex login when unset."
        }
        control={
          <div className="flex items-center gap-2">
            <Input
              type="password"
              size="sm"
              className="w-48"
              value={openaiDraft}
              placeholder="sk-..."
              disabled={busy || !environmentId}
              onChange={(event) => setOpenaiDraft(event.target.value)}
            />
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !environmentId || openaiDraft.trim().length === 0}
              onClick={() => void save({ openaiApiKey: openaiDraft.trim() })}
            >
              {ko ? "저장" : "Save"}
            </Button>
            {openaiInfo?.source === "settings" ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => void save({ openaiApiKey: null })}
              >
                {ko ? "삭제" : "Clear"}
              </Button>
            ) : null}
          </div>
        }
      />

      <SettingsRow
        title="Gemini API key"
        description={
          geminiInfo?.configured
            ? `${sourceLabel(geminiInfo.source, ko)}${geminiInfo.preview ? ` (${geminiInfo.preview})` : ""} · ${ko ? "Nano Banana 3 (1K~8K) 사용 가능" : "Nano Banana 3 (1K-8K) ready"}`
            : ko
              ? "Nano Banana 3(1K~8K, 구글 AI Studio / Ultra 월 크레딧)에 써요."
              : "Used for Nano Banana 3 (1K-8K via Google AI Studio / Ultra monthly credits)."
        }
        control={
          <div className="flex items-center gap-2">
            <Input
              type="password"
              size="sm"
              className="w-48"
              value={geminiDraft}
              placeholder="AIza..."
              disabled={busy || !environmentId}
              onChange={(event) => setGeminiDraft(event.target.value)}
            />
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !environmentId || geminiDraft.trim().length === 0}
              onClick={() => void save({ geminiApiKey: geminiDraft.trim() })}
            >
              {ko ? "저장" : "Save"}
            </Button>
            {geminiInfo?.source === "settings" ? (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => void save({ geminiApiKey: null })}
              >
                {ko ? "삭제" : "Clear"}
              </Button>
            ) : null}
          </div>
        }
      />
    </SettingsSection>
  );
}
