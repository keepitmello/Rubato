import { FolderOpenIcon, RotateCcwIcon } from "lucide-react";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

import { subscribeUiLanguage, uiLanguage } from "../../rubatoI18n";
import { useReadyEnvironmentId } from "../../state/rubatoCompanion";
import { rubatoPrompts, type RubatoPromptsState } from "../../state/rubatoPrompts";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { SettingsRow, SettingsSection } from "./settingsLayout";

function useKo(): boolean {
  return useSyncExternalStore(subscribeUiLanguage, uiLanguage, uiLanguage) === "ko";
}

function textStats(text: string, ko: boolean): string {
  const trimmed = text.trim();
  if (!trimmed) return ko ? "비어 있음" : "Empty";
  const lines = text.split("\n").length;
  const chars = text.length.toLocaleString();
  return ko ? `${lines.toLocaleString()}줄 · ${chars}자` : `${lines.toLocaleString()} lines · ${chars} chars`;
}

function reportError(title: string, error: unknown) {
  toastManager.add({
    type: "error",
    title,
    description: error instanceof Error ? error.message : String(error),
  });
}

export function RubatoPromptsSettingsPanel() {
  const ko = useKo();
  const environmentId = useReadyEnvironmentId();
  const [data, setData] = useState<RubatoPromptsState | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [agentsDraft, setAgentsDraft] = useState("");
  const [agentsSaving, setAgentsSaving] = useState(false);

  const [leadDraft, setLeadDraft] = useState("");
  const [leadOpen, setLeadOpen] = useState(false);
  const [showDefault, setShowDefault] = useState(false);
  const [leadSaving, setLeadSaving] = useState(false);

  const load = useCallback(async (signal?: AbortSignal) => {
    if (environmentId === null) return;
    setLoading(true);
    setLoadError(null);
    try {
      const next = await rubatoPrompts.state(environmentId, signal);
      if (signal?.aborted) return;
      setData(next);
      setAgentsDraft(next.agents.text);
      setLeadDraft(next.lead.text);
    } catch (error) {
      if (signal?.aborted) return;
      setLoadError(error instanceof Error ? error.message : String(error));
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [environmentId]);

  useEffect(() => {
    if (environmentId === null) return;
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [environmentId, load]);

  if (loading && data === null) {
    return (
      <div className="flex items-center gap-2 py-8 text-muted-foreground text-sm">
        <Spinner className="size-4" />
        <span>{ko ? "프롬프트 설정 불러오는 중…" : "Loading prompt settings…"}</span>
      </div>
    );
  }

  if (loadError !== null && data === null) {
    return (
      <div className="flex flex-col items-start gap-3 py-6 text-sm">
        <p className="text-destructive">{loadError}</p>
        <Button size="sm" variant="outline" onClick={() => void load()}>
          {ko ? "다시 시도" : "Retry"}
        </Button>
      </div>
    );
  }

  if (data === null) return null;

  const agentsChanged = agentsDraft !== data.agents.text;
  const leadChanged = leadDraft !== data.lead.text;
  const leadEmpty = leadDraft.trim().length === 0;

  const saveAgents = async (nextText: string) => {
    if (environmentId === null || agentsSaving) return;
    setAgentsSaving(true);
    try {
      const updated = await rubatoPrompts.saveAgents(environmentId, nextText);
      setData(updated);
      setAgentsDraft(updated.agents.text);
      toastManager.add({
        type: "success",
        title: updated.agents.exists
          ? (ko ? "AGENTS.md 저장 완료" : "Saved AGENTS.md")
          : (ko ? "AGENTS.md 비움" : "Cleared AGENTS.md"),
        description: ko ? "새 세션부터 시스템 프롬프트 끝에 추가됩니다." : "Will be appended to the system prompt in new sessions.",
      });
    } catch (error) {
      reportError(ko ? "AGENTS.md 저장 실패" : "Could not save AGENTS.md", error);
    } finally {
      setAgentsSaving(false);
    }
  };

  const openAgentsFile = async () => {
    if (environmentId === null) return;
    try {
      await rubatoPrompts.openAgents(environmentId);
    } catch (error) {
      reportError(ko ? "파일 위치 열기 실패" : "Could not open file location", error);
    }
  };

  const saveLead = async () => {
    if (environmentId === null || leadSaving || leadEmpty) return;
    setLeadSaving(true);
    try {
      const updated = await rubatoPrompts.saveLead(environmentId, leadDraft);
      setData(updated);
      setLeadDraft(updated.lead.text);
      toastManager.add({
        type: "success",
        title: ko ? "리드 시스템 프롬프트 저장 완료" : "Saved lead system prompt",
        description: ko ? "새 세션부터 변경된 프롬프트가 적용됩니다." : "New sessions will use the updated prompt.",
      });
    } catch (error) {
      reportError(ko ? "리드 시스템 프롬프트 저장 실패" : "Could not save lead system prompt", error);
    } finally {
      setLeadSaving(false);
    }
  };

  const resetLead = async () => {
    if (environmentId === null || leadSaving) return;
    setLeadSaving(true);
    try {
      const updated = await rubatoPrompts.resetLead(environmentId);
      setData(updated);
      setLeadDraft(updated.lead.text);
      setShowDefault(false);
      toastManager.add({
        type: "success",
        title: ko ? "기본값으로 되돌렸습니다" : "Reset to default",
        description: ko ? "새 세션부터 기본 리드 시스템 프롬프트를 사용합니다." : "New sessions will use Rubato's built-in lead prompt.",
      });
    } catch (error) {
      reportError(ko ? "기본값 복원 실패" : "Could not reset lead system prompt", error);
    } finally {
      setLeadSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <SettingsSection
        id="rubato-user-agents"
        title={ko ? "사용자 지침 (AGENTS.md)" : "User instructions (AGENTS.md)"}
        description={
          ko
            ? "새 세션의 시스템 프롬프트 끝에 자동으로 추가되는 개인 지침입니다. 진행 중인 대화는 캐시 유지를 위해 변경하지 않습니다."
            : "Personal instructions appended to the end of the system prompt in new sessions. Active sessions keep their cached prompt."
        }
      >
        <SettingsRow
          id="rubato-user-agents-editor"
          title="AGENTS.md"
          description={
            <span className="flex flex-wrap items-center gap-2">
              <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">{data.agents.path}</code>
              <span>{textStats(agentsDraft, ko)}</span>
            </span>
          }
          status={
            <Badge variant={data.agents.exists ? "default" : "outline"}>
              {data.agents.exists ? (ko ? "적용 중" : "Active") : (ko ? "비어 있음" : "Empty")}
            </Badge>
          }
          control={
            <Button size="sm" variant="outline" onClick={() => void openAgentsFile()}>
              <FolderOpenIcon className="size-3.5" />
              {ko ? "파일 위치 열기" : "Reveal file"}
            </Button>
          }
        >
          <div className="mt-3 flex flex-col gap-2.5">
            <Textarea
              className="min-h-48 font-mono text-xs leading-relaxed"
              value={agentsDraft}
              aria-label="User AGENTS.md"
              spellCheck={false}
              placeholder={
                ko
                  ? "예: 모든 작업에서 한국어 반말로 답하고, 테스트는 항상 bun test로 먼저 돌려줘."
                  : "Example: Prefer concise answers, run unit tests before replying, and follow my local conventions."
              }
              onChange={(event) => setAgentsDraft(event.target.value)}
              onKeyDown={(event) => {
                if ((event.metaKey || event.ctrlKey) && event.key === "s" && agentsChanged && !agentsSaving) {
                  event.preventDefault();
                  void saveAgents(agentsDraft);
                }
              }}
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-muted-foreground text-xs">
                {ko ? "네이티브 Rubato와 Antigravity(AGY) 리드 대화에 모두 적용됩니다." : "Applies to new Native Rubato and Antigravity (AGY) lead sessions."}
              </span>
              <div className="flex items-center gap-2">
                {data.agents.exists ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={agentsSaving}
                    onClick={() => void saveAgents("")}
                  >
                    {ko ? "비우기" : "Clear"}
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={agentsSaving || !agentsChanged}
                  onClick={() => setAgentsDraft(data.agents.text)}
                >
                  {ko ? "취소" : "Discard"}
                </Button>
                <Button
                  size="sm"
                  disabled={agentsSaving || !agentsChanged}
                  onClick={() => void saveAgents(agentsDraft)}
                >
                  {agentsSaving ? <Spinner className="size-3.5" /> : null}
                  {ko ? "저장" : "Save"}
                </Button>
              </div>
            </div>
          </div>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection
        id="rubato-lead-system-prompt"
        title={ko ? "리드 시스템 프롬프트" : "Lead system prompt"}
        description={
          ko
            ? "현재 설정된 리드 시스템 프롬프트를 확인하고 직접 수정하거나 기본값으로 되돌릴 수 있습니다. 변경 내용은 새 세션부터 적용됩니다."
            : "Inspect and customize Rubato lead's system prompt, or return to the built-in default. Changes apply to new sessions."
        }
      >
        <SettingsRow
          id="rubato-lead-system-prompt-editor"
          title={ko ? "리드 기본 프롬프트" : "Lead prompt"}
          description={
            <span className="flex flex-wrap items-center gap-2">
              {data.lead.isCustom ? (
                <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">{data.lead.path}</code>
              ) : null}
              <span>{textStats(leadDraft, ko)}</span>
            </span>
          }
          status={
            <Badge variant={data.lead.isCustom ? "default" : "outline"}>
              {data.lead.isCustom ? (ko ? "사용자 수정됨" : "Customized") : (ko ? "기본값" : "Default")}
            </Badge>
          }
          control={
            <div className="flex items-center gap-2">
              {data.lead.isCustom ? (
                <Button size="sm" variant="ghost" disabled={leadSaving} onClick={() => void resetLead()}>
                  <RotateCcwIcon className="size-3.5" />
                  {ko ? "기본값으로 되돌리기" : "Back to default"}
                </Button>
              ) : null}
              <Button size="sm" variant="outline" onClick={() => setLeadOpen((value) => !value)}>
                {leadOpen ? (ko ? "닫기" : "Close") : (ko ? "확인 · 편집" : "View & Edit")}
              </Button>
            </div>
          }
        >
          {leadOpen ? (
            <div className="mt-3 flex flex-col gap-2.5">
              <Textarea
                className="min-h-80 font-mono text-xs leading-relaxed"
                value={leadDraft}
                aria-label={ko ? "리드 시스템 프롬프트" : "Lead system prompt"}
                spellCheck={false}
                onChange={(event) => setLeadDraft(event.target.value)}
                onKeyDown={(event) => {
                  if ((event.metaKey || event.ctrlKey) && event.key === "s" && leadChanged && !leadEmpty && !leadSaving) {
                    event.preventDefault();
                    void saveLead();
                  }
                }}
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  {data.lead.isCustom ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setShowDefault((value) => !value)}
                    >
                      {showDefault
                        ? (ko ? "기본값 숨기기" : "Hide default")
                        : (ko ? "기본값 보기" : "View default")}
                    </Button>
                  ) : (
                    <span className="text-muted-foreground text-xs">
                      {ko ? "수정해 저장하면 개인 사본이 생성되며, 언제든 기본값으로 되돌릴 수 있습니다." : "Saving creates your own override; you can return to default anytime."}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  {data.lead.isCustom ? (
                    <Button size="sm" variant="ghost" disabled={leadSaving} onClick={() => void resetLead()}>
                      <RotateCcwIcon className="size-3.5" />
                      {ko ? "기본값으로 되돌리기" : "Back to default"}
                    </Button>
                  ) : null}
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={leadSaving || !leadChanged}
                    onClick={() => setLeadDraft(data.lead.text)}
                  >
                    {ko ? "취소" : "Discard"}
                  </Button>
                  <Button
                    size="sm"
                    disabled={leadSaving || !leadChanged || leadEmpty}
                    onClick={() => void saveLead()}
                  >
                    {leadSaving ? <Spinner className="size-3.5" /> : null}
                    {ko ? "저장" : "Save"}
                  </Button>
                </div>
              </div>
              {leadEmpty ? (
                <p className="text-destructive text-xs">
                  {ko ? "리드 시스템 프롬프트는 비워 둘 수 없습니다. '기본값으로 되돌리기'를 눌러 주세요." : "Lead system prompt cannot be empty. Use Back to default instead."}
                </p>
              ) : null}
              {showDefault && data.lead.isCustom ? (
                <div className="mt-2 flex flex-col gap-1.5 rounded-xl border border-border bg-muted/40 p-3">
                  <span className="font-medium text-muted-foreground text-xs">
                    {ko ? "Rubato 기본 리드 시스템 프롬프트 (읽기 전용)" : "Rubato built-in lead system prompt (read-only)"}
                  </span>
                  <Textarea
                    className="min-h-56 bg-background/60 font-mono text-xs leading-relaxed"
                    value={data.lead.defaultText}
                    readOnly
                    aria-label={ko ? "기본 리드 시스템프롬프트" : "Built-in lead system prompt"}
                    spellCheck={false}
                  />
                </div>
              ) : null}
            </div>
          ) : null}
        </SettingsRow>
      </SettingsSection>
    </div>
  );
}
