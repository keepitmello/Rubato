// Consolidated Settings UI for External Companions (intent external-companion-mcp, §2.5).
// Opened from Settings › Companion OR by clicking an External Companion in the sidebar rail.
// Never opens a fake chat room; never embeds plaintext tokens in copyable setup prompts.
import { useNavigate } from "@tanstack/react-router";
import {
  CheckIcon,
  CopyIcon,
  ExternalLinkIcon,
  PlugIcon,
  RefreshCwIcon,
  RotateCcwIcon,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { uiText } from "../../rubatoI18n";
import { useReadyEnvironmentId } from "../../state/rubatoCompanion";
import {
  createExternalCompanion,
  deleteExternalCompanion,
  rotateExternalCompanionTokens,
  rubatoExternalCompanion,
  setExternalCompanionFollow,
  updateExternalCompanion,
  type ExternalCompanion,
  type ExternalCompanionPreset,
  type ExternalCompanionSetup,
  type ExternalCompanionTokens,
} from "../../state/rubatoExternalCompanion";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { Switch } from "../ui/switch";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { toastManager } from "../ui/toast";
import {
  RubatoGroupedCard,
  RubatoListRow,
  RubatoSettingsGroupSection,
  RubatoStatusTag,
} from "./RubatoSettingsPatterns";
import { RubatoTailscaleSetup } from "./RubatoTailscaleSetup";
import { SettingsGroup } from "./SettingsGroup";
import { SettingsRow } from "./settingsLayout";

function reportError(title: string, error: unknown) {
  console.error("[RubatoExternalCompanionSettings]", title, error);
  toastManager.add({
    type: "error",
    title: uiText(title),
    description: uiText("Try again in a moment."),
  });
}

function presetLabel(preset: ExternalCompanionPreset): string {
  return preset === "muse" ? "Meta Muse" : "Generic MCP";
}

function formatActivityTime(iso: string | null): string {
  if (!iso) return "Not yet";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

async function copyText(text: string, label: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    toastManager.add({ type: "success", title: `Copied ${label}` });
    return true;
  } catch (cause) {
    reportError(`Could not copy ${label}`, cause);
    return false;
  }
}

function CopyButton({
  value,
  label,
  buttonText = "Copy",
  variant = "outline",
  testAttr,
}: {
  readonly value: string;
  readonly label: string;
  readonly buttonText?: string;
  readonly variant?: "outline" | "default" | "ghost";
  readonly testAttr?: string;
}) {
  const [copied, setCopied] = useState(false);
  const onCopy = async () => {
    const ok = await copyText(value, label);
    if (!ok) return;
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };
  return (
    <Button
      type="button"
      size="sm"
      variant={variant}
      data-rubato-copy={testAttr}
      onClick={() => void onCopy()}
    >
      {copied ? (
        <CheckIcon aria-hidden="true" className="size-3.5" />
      ) : (
        <CopyIcon aria-hidden="true" className="size-3.5" />
      )}
      <span>{copied ? "Copied" : buttonText}</span>
    </Button>
  );
}

/** Creation form shown inside Settings › Companion › Add when External Companion is selected. */
export function ExternalCompanionCreateForm({
  onCancel,
  onCreated,
}: {
  readonly onCancel: () => void;
  readonly onCreated: (id: string, tokens: ExternalCompanionTokens | null) => void;
}) {
  const environmentId = useReadyEnvironmentId();
  const [preset, setPreset] = useState<ExternalCompanionPreset>("muse");
  const [title, setTitle] = useState("");
  const [creating, setCreating] = useState(false);

  const placeholder = preset === "muse" ? "Meta Muse" : "GrokBot";

  const submit = async () => {
    if (environmentId === null || creating) return;
    const effectiveTitle = title.trim() || (preset === "muse" ? "Meta Muse" : "Generic MCP");
    setCreating(true);
    try {
      const result = await createExternalCompanion(environmentId, {
        title: effectiveTitle,
        preset,
      });
      onCreated(result.id, result.tokens ?? null);
    } catch (cause) {
      reportError("Could not add external companion", cause);
    } finally {
      setCreating(false);
    }
  };

  return (
    <div data-rubato-external-create-form="" className="divide-y divide-border/60">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5">
        <div className="min-w-0">
          <div className="text-[13px] leading-4 text-foreground">Preset</div>
          <p className="mt-0.5 text-[11px] leading-[14px] text-muted-foreground">
            Chooses the 1-click setup prompt format.
          </p>
        </div>
        <ToggleGroup
          value={[preset]}
          disabled={creating}
          onValueChange={(next) => {
            const picked = next[0];
            if (picked === "muse" || picked === "generic") setPreset(picked);
          }}
        >
          <Toggle value="muse" data-rubato-external-preset="muse" translate="no">
            Meta Muse
          </Toggle>
          <Toggle value="generic" data-rubato-external-preset="generic" translate="no">
            Generic MCP
          </Toggle>
        </ToggleGroup>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5">
        <label
          htmlFor="rubato-external-companion-title"
          className="text-[13px] leading-4 text-foreground"
        >
          Name
        </label>
        <Input
          id="rubato-external-companion-title"
          data-rubato-external-title=""
          value={title}
          disabled={creating}
          placeholder={placeholder}
          maxLength={60}
          className="w-full sm:w-64"
          onChange={(event) => setTitle(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              void submit();
            }
          }}
        />
      </div>
      <div className="flex items-center justify-end gap-2 px-4 py-2.5">
        <Button type="button" size="sm" variant="ghost" disabled={creating} onClick={onCancel}>
          Cancel
        </Button>
        <Button
          type="button"
          size="sm"
          data-rubato-external-create-submit=""
          disabled={creating || environmentId === null}
          onClick={() => void submit()}
        >
          {creating ? <Spinner className="size-3.5" /> : null}
          <span>{creating ? "Creating…" : "Create companion"}</span>
        </Button>
      </div>
    </div>
  );
}

/** One-time credentials card shown immediately after creation or token rotation. */
function OneTimeTokensCard({
  tokens,
  onDismiss,
}: {
  readonly tokens: ExternalCompanionTokens;
  readonly onDismiss: () => void;
}) {
  return (
    <RubatoSettingsGroupSection
      data-rubato-external-tokens=""
      title="Save these tokens now"
      headerAction={
        <Button type="button" size="sm" variant="ghost" onClick={onDismiss}>
          Done
        </Button>
      }
      footer="Shown once. Paste each token into your client's secure credential fields — they will not be shown again."
    >
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5">
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-medium leading-4 text-foreground">
            API token
          </div>
          <code
            data-rubato-external-mcp-token=""
            className="mt-1 block break-all font-mono text-xs text-muted-foreground select-all"
          >
            {tokens.mcpToken}
          </code>
        </div>
        <CopyButton value={tokens.mcpToken} label="API token" testAttr="mcp-token" />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5">
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-medium leading-4 text-foreground">
            Notification token
          </div>
          <code
            data-rubato-external-signal-token=""
            className="mt-1 block break-all font-mono text-xs text-muted-foreground select-all"
          >
            {tokens.signalToken}
          </code>
        </div>
        <CopyButton value={tokens.signalToken} label="Notification token" testAttr="signal-token" />
      </div>
    </RubatoSettingsGroupSection>
  );
}

/** Consolidated Settings detail view for one External Companion (desktop & mobile). */
export function ExternalCompanionDetail({
  companion,
  oneTimeTokens,
  onTokensChange,
}: {
  readonly companion: ExternalCompanion;
  readonly oneTimeTokens: ExternalCompanionTokens | null;
  readonly onTokensChange: (tokens: ExternalCompanionTokens | null) => void;
}) {
  const environmentId = useReadyEnvironmentId();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [setup, setSetup] = useState<ExternalCompanionSetup | null>(null);
  const [setupLoading, setSetupLoading] = useState(true);
  const [setupError, setSetupError] = useState<string | null>(null);
  const [unfollowingId, setUnfollowingId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);

  const loadSetup = useCallback(
    async (signal?: AbortSignal) => {
      if (environmentId === null) return;
      setSetupLoading(true);
      setSetupError(null);
      try {
        const result = await rubatoExternalCompanion.setup(environmentId, companion.id, signal);
        if (signal?.aborted) return;
        setSetup(result);
      } catch (cause) {
        if (signal?.aborted) return;
        console.error("[RubatoExternalCompanionSettings] load setup failed", cause);
        setSetup(null);
        setSetupError(uiText("Could not load connection details. Try again in a moment."));
      } finally {
        if (!signal?.aborted) setSetupLoading(false);
      }
    },
    [environmentId, companion.id],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadSetup(controller.signal);
    return () => controller.abort();
  }, [loadSetup]);

  const toggleEnabled = async (next: boolean) => {
    if (environmentId === null || busy) return;
    setBusy(true);
    try {
      await updateExternalCompanion(environmentId, { id: companion.id, enabled: next });
    } catch (cause) {
      reportError("Could not update external companion", cause);
    } finally {
      setBusy(false);
    }
  };

  const rotateTokens = async () => {
    if (environmentId === null || busy) return;
    const message = uiText(
      `Regenerate tokens for ${companion.title}? Existing API and notification tokens stop working immediately.`,
    );
    const answer = requestConfirmDialog(message, { variant: "destructive" });
    const confirmed = answer ? await answer : window.confirm(message);
    if (!confirmed) return;
    setBusy(true);
    try {
      const result = await rotateExternalCompanionTokens(environmentId, companion.id);
      onTokensChange(result.tokens ?? null);
      toastManager.add({ type: "success", title: "Issued new tokens" });
    } catch (cause) {
      reportError("Could not regenerate tokens", cause);
    } finally {
      setBusy(false);
    }
  };

  const unfollowLead = async (leadId: string) => {
    if (environmentId === null || unfollowingId !== null) return;
    setUnfollowingId(leadId);
    try {
      await setExternalCompanionFollow(environmentId, companion.id, leadId, false);
    } catch (cause) {
      reportError("Could not unfollow lead", cause);
    } finally {
      setUnfollowingId(null);
    }
  };

  const remove = async () => {
    if (environmentId === null || deleting) return;
    const message = uiText(
      `Delete ${companion.title}? Its tokens are revoked immediately and followed lead alerts stop.`,
    );
    const answer = requestConfirmDialog(message, { variant: "destructive" });
    const confirmed = answer ? await answer : window.confirm(message);
    if (!confirmed) return;
    setDeleting(true);
    try {
      await deleteExternalCompanion(environmentId, companion.id);
      onTokensChange(null);
      toastManager.add({ type: "success", title: `Deleted ${companion.title}` });
    } catch (cause) {
      reportError(`Could not delete ${companion.title}`, cause);
      setDeleting(false);
    }
  };

  return (
    <div
      data-rubato-external-companion-detail={companion.id}
      className="flex min-w-0 flex-col gap-6"
    >
      <SettingsGroup data-rubato-external-profile="">
        <div className="flex items-center gap-3.5 px-4 py-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted/60 text-foreground">
            <PlugIcon aria-hidden="true" className="size-4" />
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="truncate font-semibold text-[17px] leading-6 text-foreground">
              {companion.title}
            </div>
            <p className="truncate text-muted-foreground text-xs">
              External companion · <span translate="no">{presetLabel(companion.preset)}</span>
            </p>
          </div>
          <Switch
            aria-label={`Turn ${companion.title} on`}
            checked={companion.enabled}
            disabled={busy || environmentId === null}
            onCheckedChange={(next) => void toggleEnabled(next)}
          />
        </div>
      </SettingsGroup>

      {oneTimeTokens ? (
        <OneTimeTokensCard tokens={oneTimeTokens} onDismiss={() => onTokensChange(null)} />
      ) : null}

      <RubatoSettingsGroupSection
        data-rubato-external-connection=""
        title="Connection"
        headerAction={
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={setupLoading || environmentId === null}
            onClick={() => void loadSetup()}
          >
            <RefreshCwIcon
              aria-hidden="true"
              className={setupLoading ? "size-3.5 animate-spin" : "size-3.5"}
            />
            <span>Refresh</span>
          </Button>
        }
      >
        <div className="flex flex-wrap items-start justify-between gap-3 px-4 py-2.5">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="text-[13px] leading-4 text-foreground">
                Remote HTTPS (Tailscale)
              </span>
              {setupLoading ? (
                <Spinner className="size-3.5" />
              ) : setup?.ready ? (
                <RubatoStatusTag tone="success">Ready</RubatoStatusTag>
              ) : (
                <RubatoStatusTag tone="warning">Setup required</RubatoStatusTag>
              )}
            </div>
            {setupError ? (
              <p className="mt-1 text-xs text-destructive-foreground">{setupError}</p>
            ) : setup && !setup.ready ? (
              <div className="mt-1.5 text-xs text-muted-foreground">
                <RubatoTailscaleSetup
                  hint={setup.reason ?? "Connect Tailscale and enable remote HTTPS."}
                />
              </div>
            ) : null}
          </div>
          {setup && !setup.ready ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void navigate({ to: "/settings/phone" })}
            >
              Open Tailscale setup
            </Button>
          ) : null}
        </div>

        {setup?.ready && setup.mcpUrl ? (
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5">
            <div className="min-w-0 flex-1">
              <div className="text-[13px] leading-4 text-foreground">
                Connection URL
              </div>
              <code
                data-rubato-external-mcp-url=""
                className="mt-0.5 block break-all font-mono text-xs text-muted-foreground select-all"
              >
                {setup.mcpUrl}
              </code>
            </div>
            <CopyButton value={setup.mcpUrl} label="Connection URL" testAttr="mcp-url" />
          </div>
        ) : null}

        {setup?.ready && setup.signalUrl ? (
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5">
            <div className="min-w-0 flex-1">
              <div className="text-[13px] leading-4 text-foreground">
                Notification URL
              </div>
              <code
                data-rubato-external-signal-url=""
                className="mt-0.5 block break-all font-mono text-xs text-muted-foreground select-all"
              >
                {setup.signalUrl}
              </code>
            </div>
            <CopyButton value={setup.signalUrl} label="Notification URL" testAttr="signal-url" />
          </div>
        ) : null}

        <RubatoListRow
          title="Last checked"
          value={formatActivityTime(companion.lastSignalAt)}
          muted={!companion.lastSignalAt}
        />
        <RubatoListRow
          title="Last request"
          value={formatActivityTime(companion.lastMcpAt)}
          muted={!companion.lastMcpAt}
        />

        <SettingsRow
          id="rubato-external-rotate"
          title="Regenerate tokens"
          description="Issues a new API token and notification token. Existing tokens stop working immediately."
          control={
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-rubato-external-rotate=""
              disabled={busy || environmentId === null}
              onClick={() => void rotateTokens()}
            >
              <RotateCcwIcon aria-hidden="true" className="size-3.5" />
              <span>Regenerate tokens…</span>
            </Button>
          }
        />
      </RubatoSettingsGroupSection>

      {setup?.ready && setup.prompt ? (
        <RubatoSettingsGroupSection
          data-rubato-external-prompt=""
          title="Setup prompt"
          headerAction={
            <CopyButton
              value={setup.prompt}
              label="setup prompt"
              buttonText="Copy setup prompt"
              variant="default"
              testAttr="setup-prompt"
            />
          }
          footer="Tokens are never included in this prompt. Enter them separately in your client's secure credential fields."
        >
          <div className="px-4 py-3">
            <pre
              data-rubato-external-prompt-text=""
              className="max-h-96 overflow-auto rounded-md bg-muted/40 p-3 font-mono text-xs leading-relaxed text-foreground whitespace-pre-wrap"
            >
              {setup.prompt}
            </pre>
          </div>
        </RubatoSettingsGroupSection>
      ) : null}

      <RubatoSettingsGroupSection
        data-rubato-external-followed=""
        title="Tracked conversations"
        footer="Follow conversations from a thread's menu in the sidebar."
      >
        {companion.followedLeads.length === 0 ? (
          <div className="px-4 py-3 text-xs text-muted-foreground">
            No tracked conversations yet.
          </div>
        ) : (
          companion.followedLeads.map((lead) => (
            <RubatoListRow
              key={lead.leadId}
              title={lead.title}
              control={
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    data-rubato-external-jump={lead.leadId}
                    disabled={environmentId === null}
                    onClick={() => {
                      if (environmentId === null) return;
                      void navigate({
                        to: "/$environmentId/$threadId",
                        params: { environmentId, threadId: lead.leadId },
                      });
                    }}
                  >
                    <ExternalLinkIcon aria-hidden="true" className="size-3.5" />
                    <span>Open</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    data-rubato-external-unfollow={lead.leadId}
                    disabled={unfollowingId === lead.leadId || environmentId === null}
                    onClick={() => void unfollowLead(lead.leadId)}
                  >
                    {unfollowingId === lead.leadId ? <Spinner className="size-3.5" /> : null}
                    <span>Unfollow</span>
                  </Button>
                </div>
              }
            />
          ))
        )}
      </RubatoSettingsGroupSection>

      <RubatoGroupedCard data-rubato-external-delete="">
        <SettingsRow
          id="rubato-external-delete"
          title="Delete external companion"
          description="Revokes its tokens immediately and removes it from Rubato."
          control={
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="text-destructive-foreground"
              data-rubato-external-delete-button=""
              disabled={deleting || environmentId === null}
              onClick={() => void remove()}
            >
              {deleting ? <Spinner className="size-3.5" /> : null}
              <span>Delete…</span>
            </Button>
          }
        />
      </RubatoGroupedCard>
    </div>
  );
}
