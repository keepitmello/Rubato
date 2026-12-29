import type { EnvironmentId } from "@t3tools/contracts";
import { FilePlusIcon, FolderOpenIcon, PencilIcon, RotateCcwIcon, XIcon } from "lucide-react";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

import { subscribeUiLanguage, uiLanguage } from "../../rubatoI18n";
import { useReadyEnvironmentId } from "../../state/rubatoCompanion";
import { rubatoPrompts, type RubatoPromptsState } from "../../state/rubatoPrompts";
import {
  canRegisterSessionPromptFiles,
  loadRubatoSessionPrompts,
  pickAndRegisterSessionPrompt,
  renameRubatoSessionPrompt,
  type SessionPromptEntry,
  unregisterRubatoSessionPrompt,
  useRubatoSessionPromptLibrary,
} from "../chat/RubatoSessionPrompt";
import { Badge } from "../ui/badge";
import { Input } from "../ui/input";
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
  console.error("[RubatoPromptsSettings]", title, error);
  toastManager.add({
    type: "error",
    title,
    description: uiLanguage() === "ko" ? "잠시 후 다시 시도하세요." : "Try again in a moment.",
  });
}

export function RubatoPromptsSettingsPanel() {
  const ko = useKo();
  const appliesAt = ko
    ? "새 대화에 바로 적용됩니다. 진행 중인 대화는 새 대화로 이어가거나 요약한 뒤 반영됩니다."
    : "Applies to new chats now. Open chats update at the next new conversation or summary.";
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
      console.error("[RubatoPromptsSettings] load failed", error);
      setLoadError(
        uiLanguage() === "ko"
          ? "프롬프트 설정을 불러올 수 없습니다. 잠시 후 다시 시도하세요."
          : "Could not load prompt settings. Try again in a moment.",
      );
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
          {ko ? "다시 시도하기" : "Retry"}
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
      setAgentsDraft((current) => current === agentsDraft ? updated.agents.text : current);
      toastManager.add({
        type: "success",
        title: updated.agents.exists
          ? (ko ? "사용자 지침을 저장했습니다" : "Saved user instructions")
          : (ko ? "사용자 지침을 비웠습니다" : "Cleared user instructions"),
        description: appliesAt,
      });
    } catch (error) {
      reportError(ko ? "사용자 지침을 저장할 수 없습니다" : "Could not save user instructions", error);
    } finally {
      setAgentsSaving(false);
    }
  };

  const openAgentsFile = async () => {
    if (environmentId === null) return;
    try {
      await rubatoPrompts.openAgents(environmentId);
    } catch (error) {
      reportError(ko ? "파일 위치를 열 수 없습니다" : "Could not open file location", error);
    }
  };

  const saveLead = async () => {
    if (environmentId === null || leadSaving || leadEmpty) return;
    setLeadSaving(true);
    try {
      const updated = await rubatoPrompts.saveLead(environmentId, leadDraft);
      setData(updated);
      setLeadDraft((current) => current === leadDraft ? updated.lead.text : current);
      toastManager.add({
        type: "success",
        title: ko ? "리드 시스템 프롬프트를 저장했습니다" : "Saved lead system prompt",
        description: appliesAt,
      });
    } catch (error) {
      reportError(ko ? "리드 시스템 프롬프트를 저장할 수 없습니다" : "Could not save lead system prompt", error);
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
      setLeadDraft((current) => current === leadDraft ? updated.lead.text : current);
      setShowDefault(false);
      toastManager.add({
        type: "success",
        title: ko ? "기본값으로 되돌렸습니다" : "Reset to default",
        description: appliesAt,
      });
    } catch (error) {
      reportError(ko ? "기본값으로 되돌릴 수 없습니다" : "Could not reset lead system prompt", error);
    } finally {
      setLeadSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <SettingsSection
        id="rubato-user-agents"
        title={ko ? "사용자 지침" : "User instructions"}
      >
        <SettingsRow
          id="rubato-user-agents-editor"
          title={
            <span className="flex flex-wrap items-center gap-2">
              <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">{data.agents.path}</code>
              {agentsDraft.trim() || data.agents.exists ? <span>{textStats(agentsDraft, ko)}</span> : null}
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
                {ko ? "Rubato와 Antigravity 대화에 모두 적용됩니다." : "Applies to Rubato and Antigravity conversations."}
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
                  {ko ? "취소하기" : "Discard"}
                </Button>
                <Button
                  size="sm"
                  disabled={agentsSaving || !agentsChanged}
                  onClick={() => void saveAgents(agentsDraft)}
                >
                  {agentsSaving ? <Spinner className="size-3.5" /> : null}
                  {ko ? "저장하기" : "Save"}
                </Button>
              </div>
            </div>
          </div>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection
        id="rubato-lead-system-prompt"
        title={ko ? "리드 시스템 프롬프트" : "Lead system prompt"}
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
                {leadOpen ? (ko ? "닫기" : "Close") : (ko ? "확인 · 편집하기" : "View & Edit")}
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
                      {ko ? "저장하면 개인 사본으로 대체되며, 언제든 기본값으로 되돌릴 수 있습니다." : "Saving replaces the default with your copy. You can reset anytime."}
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
                    {ko ? "취소하기" : "Discard"}
                  </Button>
                  <Button
                    size="sm"
                    disabled={leadSaving || !leadChanged || leadEmpty}
                    onClick={() => void saveLead()}
                  >
                    {leadSaving ? <Spinner className="size-3.5" /> : null}
                    {ko ? "저장하기" : "Save"}
                  </Button>
                </div>
              </div>
              {leadEmpty ? (
                <p className="text-destructive text-xs">
                  {ko ? "리드 시스템 프롬프트는 비워 둘 수 없습니다. '기본값으로 되돌리기'를 누르세요." : "Lead system prompt cannot be empty. Use Back to default instead."}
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

      {environmentId !== null ? <SessionPromptsSection environmentId={environmentId} ko={ko} /> : null}
    </div>
  );
}

const displayPath = (source: string) => source.replace(/^\/Users\/[^/]+/, "~");

/**
 * The files a new conversation can open with in place of Rubato's prompt: the model picker's
 * bottom row and the slash items list these. A file stays where it is; the list only remembers it.
 */
function SessionPromptsSection(props: { readonly environmentId: EnvironmentId; readonly ko: boolean }) {
  const { environmentId, ko } = props;
  const prompts = useRubatoSessionPromptLibrary(environmentId);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    loadRubatoSessionPrompts(environmentId)
      .then(() => { if (!cancelled) setLoadError(null); })
      .catch((error: unknown) => {
        console.error("[RubatoPromptsSettings] load session prompts failed", error);
        if (!cancelled) {
          setLoadError(
            ko
              ? "등록한 프롬프트 목록을 불러올 수 없습니다. 잠시 후 다시 시도하세요."
              : "Could not load registered prompts. Try again in a moment.",
          );
        }
      });
    return () => { cancelled = true; };
  }, [environmentId]);

  const register = async () => {
    setBusy(true);
    try {
      const entry = await pickAndRegisterSessionPrompt(environmentId);
      if (entry) toastManager.add({ type: "success", title: ko ? `${entry.label} 프롬프트를 등록했습니다` : `Registered ${entry.label}` });
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsSection
      id="rubato-session-prompts"
      title={ko ? "새 대화 시스템 프롬프트" : "New conversation system prompts"}
    >
      <SettingsRow
        id="rubato-session-prompts-register"
        title={ko ? "등록한 프롬프트" : "Registered prompts"}
        description={
          ko
            ? "새 대화의 모델 메뉴 맨 아래나 /이름으로 고르면 그 파일이 전체 시스템 프롬프트로 적용됩니다. 새 대화로 이어가거나 요약할 때 같은 파일을 다시 읽습니다."
            : "Choose a file in a new chat’s model menu or with /name. It supplies the whole system prompt. Rubato reads it again at each new conversation or summary."
        }
        control={
          canRegisterSessionPromptFiles() ? (
            <Button size="sm" variant="outline" disabled={busy} onClick={() => void register()}>
              {busy ? <Spinner className="size-3.5" /> : <FilePlusIcon className="size-3.5" />}
              {ko ? "파일에서 등록하기…" : "Register a file…"}
            </Button>
          ) : null
        }
      >
        {loadError !== null ? <p className="mt-3 text-destructive text-xs">{loadError}</p> : null}
        {prompts.length === 0 && loadError === null ? (
          <p className="mt-3 text-muted-foreground text-xs">
            {ko ? "아직 등록한 프롬프트가 없습니다." : "No prompts registered yet."}
          </p>
        ) : null}
        {prompts.length > 0 ? (
          <ul className="mt-3 flex flex-col divide-y divide-border/70 rounded-xl border border-border/70">
            {prompts.map((entry) => (
              <SessionPromptRow key={entry.id} environmentId={environmentId} entry={entry} ko={ko} />
            ))}
          </ul>
        ) : null}
      </SettingsRow>
    </SettingsSection>
  );
}

function SessionPromptRow(props: { readonly environmentId: EnvironmentId; readonly entry: SessionPromptEntry; readonly ko: boolean }) {
  const { environmentId, entry, ko } = props;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(entry.label);
  const [busy, setBusy] = useState(false);

  const saveName = async () => {
    const next = draft.trim();
    setEditing(false);
    if (!next || next === entry.label) { setDraft(entry.label); return; }
    setBusy(true);
    try { await renameRubatoSessionPrompt(environmentId, entry.id, next); }
    catch (error) { setDraft(entry.label); reportError(ko ? "이름을 바꿀 수 없습니다" : "Could not rename", error); }
    finally { setBusy(false); }
  };
  const remove = async () => {
    setBusy(true);
    try { await unregisterRubatoSessionPrompt(environmentId, entry.id); }
    catch (error) { reportError(ko ? "목록에서 뺄 수 없습니다" : "Could not remove", error); setBusy(false); }
  };

  return (
    <li className="flex items-center gap-3 px-3 py-2.5" data-rubato-session-prompt-entry="">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        {editing ? (
          <Input
            autoFocus
            size="sm"
            value={draft}
            aria-label={ko ? "프롬프트 이름" : "Prompt name"}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={() => void saveName()}
            onKeyDown={(event) => {
              if (event.key === "Enter") { event.preventDefault(); void saveName(); }
              if (event.key === "Escape") { event.preventDefault(); setDraft(entry.label); setEditing(false); }
            }}
          />
        ) : (
          <span className="flex min-w-0 items-center gap-2 text-sm">
            <span className="truncate">{entry.label}</span>
            {entry.missing ? <Badge variant="outline">{ko ? "파일 없음" : "File missing"}</Badge> : null}
          </span>
        )}
        <span className="truncate font-mono text-muted-foreground text-xs">{displayPath(entry.source)}</span>
      </div>
      <Button
        size="icon-sm"
        variant="ghost"
        disabled={busy || editing}
        aria-label={ko ? "이름 바꾸기" : "Rename"}
        onClick={() => { setDraft(entry.label); setEditing(true); }}
      >
        <PencilIcon className="size-3.5" />
      </Button>
      <Button
        size="icon-sm"
        variant="ghost"
        disabled={busy}
        aria-label={ko ? "목록에서 빼기" : "Remove from list"}
        onClick={() => void remove()}
      >
        <XIcon className="size-3.5" />
      </Button>
    </li>
  );
}
