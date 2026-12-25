import type { AgyAccount } from "@t3tools/shared/rubatoAgyAccounts";
import { describe, expect, it } from "vite-plus/test";

import type { LoginJob, LoginPrompt, ProviderAccount, ProviderStatus } from "./rubatoAuthClient";
import {
  ANTIGRAVITY_ACP_NAV_ID,
  MAX_MOBILE_AUTO_ANSWER_ATTEMPTS,
  agyBinaryPathOf,
  baseModelCandidates,
  buildAgyIsolatedInstance,
  canAddCustomModel,
  classifyLoginJob,
  hasExistingSetupToken,
  isAgyProviderActive,
  isAutoAnswerExhausted,
  isMultilineSecretProvider,
  isPollUnreachable,
  isRubatoProviderActive,
  markAutoAnswerAccepted,
  markAutoAnswerFailed,
  mobileLoginMethodLabelKey,
  modelIdFromSlug,
  partitionProviderItems,
  pendingCustomModelEntries,
  planAntigravityExitCleanup,
  planMobileAutoAnswer,
  providerDisplayName,
  reconcileAutoAnswerOnPoll,
  rubatoAccountLabel,
  selectMobileOAuthPromptOption,
  shouldAutoStartSingleMethod,
  shouldShowAccountTag,
  sortAgyEntries,
  sortProviderAccounts,
  summarizeProviderRow,
  validateLoginAnswer,
  type AutoAnswerTracker,
  type ProviderNavItem,
} from "./rubatoProvidersLogic";

function makeAccount(overrides: Partial<ProviderAccount> = {}): ProviderAccount {
  return {
    name: "default",
    modelSuffix: "",
    source: "login",
    type: "oauth",
    state: "connected",
    pinned: false,
    removable: true,
    ...overrides,
  };
}

function makeProvider(overrides: Partial<ProviderStatus> = {}): ProviderStatus {
  return {
    id: "openai-codex",
    label: "Codex",
    methods: ["oauth"],
    state: "absent",
    accounts: [],
    ...overrides,
  };
}

function makeJob(overrides: Partial<LoginJob> = {}): LoginJob {
  return {
    id: "job-1",
    provider: "openai-codex",
    method: "oauth",
    status: "running",
    authUrl: null,
    deviceCode: null,
    info: [],
    prompt: null,
    message: null,
    ...overrides,
  };
}

function makeAgyAccount(overrides: Partial<AgyAccount> = {}): AgyAccount {
  return {
    key: "agy-rubato-lead-main",
    isolated: true,
    name: "Main",
    state: "connected",
    models: ["Gemini 4 Neon"],
    prompts: [],
    ...overrides,
  };
}

describe("provider partitioning & sorting", () => {
  it("sorts connected and not-connected providers by DISPLAY_ORDER", () => {
    const opencode = makeProvider({ id: "opencode", label: "OpenCode", methods: ["api_key"] });
    const codex = makeProvider({
      id: "openai-codex",
      label: "Codex",
      state: "connected",
      accounts: [makeAccount()],
    });
    const anthropic = makeProvider({
      id: "anthropic",
      label: "Anthropic",
      methods: ["oauth", "setup-token"],
      state: "connected",
      accounts: [makeAccount()],
    });
    const xai = makeProvider({ id: "xai", label: "xAI", methods: ["oauth", "api_key"] });

    const items: ProviderNavItem[] = [
      { kind: "rubato", id: opencode.id, provider: opencode, active: isRubatoProviderActive(opencode) },
      { kind: "antigravity-acp", id: ANTIGRAVITY_ACP_NAV_ID, active: true },
      { kind: "rubato", id: codex.id, provider: codex, active: isRubatoProviderActive(codex) },
      { kind: "rubato", id: xai.id, provider: xai, active: isRubatoProviderActive(xai) },
      { kind: "rubato", id: anthropic.id, provider: anthropic, active: isRubatoProviderActive(anthropic) },
    ];

    const { connected, notConnected } = partitionProviderItems(items);
    expect(connected.map((item) => item.id)).toEqual([
      "anthropic",
      "openai-codex",
      ANTIGRAVITY_ACP_NAV_ID,
    ]);
    expect(notConnected.map((item) => item.id)).toEqual(["xai", "opencode"]);
  });

  it("moves disabled providers with accounts into notConnected and flags them Off", () => {
    const disabled = makeProvider({
      id: "cursor",
      label: "Cursor",
      state: "connected",
      disabled: true,
      accounts: [makeAccount()],
    });
    expect(isRubatoProviderActive(disabled)).toBe(false);
    const badge = summarizeProviderRow(
      { kind: "rubato", id: disabled.id, provider: disabled, active: false },
      [],
    );
    expect(badge).toEqual({ kind: "off" });
  });

  it("detects Antigravity active status and summarizes row states", () => {
    expect(isAgyProviderActive([])).toBe(false);
    expect(isAgyProviderActive([makeAgyAccount({ state: "off" })])).toBe(false);
    expect(isAgyProviderActive([makeAgyAccount({ state: "connected" })])).toBe(true);

    const agyItem: ProviderNavItem = { kind: "antigravity-acp", id: ANTIGRAVITY_ACP_NAV_ID, active: true };
    expect(summarizeProviderRow(agyItem, [makeAgyAccount({ state: "connected" })])).toEqual({
      kind: "accounts",
      count: 1,
      tone: "success",
    });
    expect(summarizeProviderRow(agyItem, [makeAgyAccount({ state: "signin" })])).toEqual({
      kind: "state",
      state: "signin",
      tone: "warning",
    });
  });

  it("maps display names cleanly with fallback to provider.label", () => {
    expect(providerDisplayName({ id: "anthropic", label: "Anthropic" })).toBe("Claude");
    expect(providerDisplayName({ id: "xai", label: "xAI" })).toBe("Grok");
    expect(providerDisplayName({ id: "google-vertex", label: "Vertex" })).toBe("Vertex AI");
    expect(providerDisplayName({ id: "custom-vendor", label: "Custom" })).toBe("Custom");
  });
});

describe("mobile headless OAuth auto-selection", () => {
  it("auto-selects device_code for openai-codex to avoid localhost:1455", () => {
    const prompt: LoginPrompt = {
      id: 1,
      kind: "select",
      message: "Select OpenAI Codex login method:",
      placeholder: null,
      options: [
        { id: "browser", label: "Browser login (default)" },
        { id: "device_code", label: "Device code login (headless)" },
      ],
    };
    expect(selectMobileOAuthPromptOption("openai-codex", prompt)).toBe("device_code");
  });

  it("auto-selects copy_code for anthropic to avoid localhost:53692", () => {
    const prompt: LoginPrompt = {
      id: 1,
      kind: "select",
      message: "Select Anthropic login method:",
      placeholder: null,
      options: [
        { id: "browser", label: "Browser login (default)" },
        { id: "copy_code", label: "Copy code login (headless)" },
      ],
    };
    expect(selectMobileOAuthPromptOption("anthropic", prompt)).toBe("copy_code");
  });

  it("prefers device_code or copy_code over localhost browser for generic future providers", () => {
    const prompt: LoginPrompt = {
      id: 2,
      kind: "select",
      message: "Choose login",
      placeholder: null,
      options: [
        { id: "browser", label: "Browser" },
        { id: "device_code", label: "Device code" },
      ],
    };
    expect(selectMobileOAuthPromptOption("future-provider", prompt)).toBe("device_code");
  });

  it("returns null for non-select prompts or select prompts with no headless option", () => {
    expect(
      selectMobileOAuthPromptOption("anthropic", {
        id: 2,
        kind: "manual_code",
        message: "Paste code",
        placeholder: "code#state",
        options: null,
      }),
    ).toBeNull();
    expect(
      selectMobileOAuthPromptOption("other", {
        id: 3,
        kind: "select",
        message: "Pick plan",
        placeholder: null,
        options: [
          { id: "personal", label: "Personal" },
          { id: "team", label: "Team" },
        ],
      }),
    ).toBeNull();
  });
});

describe("login job state transitions", () => {
  it("keeps Codex & Anthropic in 'starting' while headless select prompt is auto-answered", () => {
    const codexSelect = makeJob({
      provider: "openai-codex",
      prompt: {
        id: 1,
        kind: "select",
        message: "Select OpenAI Codex login method:",
        placeholder: null,
        options: [
          { id: "browser", label: "Browser login (default)" },
          { id: "device_code", label: "Device code login (headless)" },
        ],
      },
    });
    expect(classifyLoginJob(codexSelect)).toEqual({ kind: "starting", info: null });
  });

  it("classifies device_code jobs for Codex and xAI", () => {
    const job = makeJob({
      provider: "xai",
      deviceCode: {
        userCode: "ABCD-1234",
        verificationUri: "https://auth.x.ai/activate",
      },
      info: ["Waiting…"],
    });
    expect(classifyLoginJob(job)).toEqual({
      kind: "device_code",
      userCode: "ABCD-1234",
      verificationUri: "https://auth.x.ai/activate",
      info: "Waiting…",
    });
  });

  it("classifies Anthropic copy_code as auth_url_with_code", () => {
    const prompt: LoginPrompt = {
      id: 2,
      kind: "manual_code",
      message: "Paste the code Anthropic shows after you sign in:",
      placeholder: "code#state",
      options: null,
    };
    const job = makeJob({
      provider: "anthropic",
      authUrl: {
        url: "https://claude.ai/oauth/authorize?code=true",
        instructions: "Copy code",
      },
      prompt,
    });
    expect(classifyLoginJob(job)).toEqual({
      kind: "auth_url_with_code",
      url: "https://claude.ai/oauth/authorize?code=true",
      instructions: "Copy code",
      prompt,
      info: null,
    });
  });

  it("classifies Cursor browser approval as auth_url_polling", () => {
    const job = makeJob({
      provider: "cursor",
      authUrl: {
        url: "https://cursor.com/loginDeepControl?uuid=123",
        instructions: "Approve the login request in your browser.",
      },
      info: ["Waiting for browser authentication..."],
    });
    expect(classifyLoginJob(job)).toEqual({
      kind: "auth_url_polling",
      url: "https://cursor.com/loginDeepControl?uuid=123",
      instructions: "Approve the login request in your browser.",
      info: "Waiting for browser authentication...",
    });
  });

  it("classifies API key and setup-token prompts as secret_prompt", () => {
    const prompt: LoginPrompt = {
      id: 1,
      kind: "secret",
      message: "Paste API key",
      placeholder: null,
      options: null,
    };
    const job = makeJob({
      provider: "b-ai",
      method: "api_key",
      prompt,
    });
    expect(classifyLoginJob(job)).toEqual({ kind: "secret_prompt", prompt, info: null });
  });

  it("classifies terminal states: done, cancelled, error", () => {
    expect(classifyLoginJob(makeJob({ status: "done", message: "Connected" }))).toEqual({
      kind: "done",
      message: "Connected",
    });
    expect(classifyLoginJob(makeJob({ status: "cancelled" }))).toEqual({ kind: "cancelled" });
    expect(classifyLoginJob(makeJob({ status: "error", message: "Timed out" }))).toEqual({
      kind: "error",
      message: "Timed out",
    });
  });

  it("falls back to select_prompt and text_prompt when non-headless prompts arrive", () => {
    const selectPrompt: LoginPrompt = {
      id: 4,
      kind: "select",
      message: "Choose region",
      placeholder: null,
      options: [
        { id: "us", label: "US" },
        { id: "eu", label: "EU" },
      ],
    };
    expect(classifyLoginJob(makeJob({ provider: "custom", prompt: selectPrompt }))).toEqual({
      kind: "select_prompt",
      prompt: selectPrompt,
      options: selectPrompt.options,
      info: null,
    });

    const textPrompt: LoginPrompt = {
      id: 5,
      kind: "text",
      message: "Enter project ID",
      placeholder: "my-project",
      options: null,
    };
    expect(classifyLoginJob(makeJob({ provider: "custom", prompt: textPrompt }))).toEqual({
      kind: "text_prompt",
      prompt: textPrompt,
      info: null,
    });
  });
});

describe("validation, method helpers, and error handling", () => {
  it("auto-starts single-method providers and labels multi-method choices accurately", () => {
    expect(shouldAutoStartSingleMethod(["oauth"])).toBe("oauth");
    expect(shouldAutoStartSingleMethod(["api_key"])).toBe("api_key");
    expect(shouldAutoStartSingleMethod(["oauth", "api_key"])).toBeNull();
    expect(mobileLoginMethodLabelKey("xai", "oauth")).toBe("Sign in with device code");
    expect(mobileLoginMethodLabelKey("xai", "api_key")).toBe("Add API key");
    expect(mobileLoginMethodLabelKey("anthropic", "oauth")).toBe("Sign in with Claude account");
    expect(mobileLoginMethodLabelKey("anthropic", "setup-token")).toBe("Paste setup token");
    expect(
      mobileLoginMethodLabelKey("anthropic", "setup-token", { hasExistingSetupToken: true }),
    ).toBe("Replace setup token");
    expect(
      mobileLoginMethodLabelKey("anthropic", "oauth", { hasExistingSetupToken: true }),
    ).toBe("Sign in with Claude account");
    expect(mobileLoginMethodLabelKey("cursor", "oauth")).toBe("Sign in with browser");
  });

  it("detects existing Claude setup-token separately from OAuth accounts", () => {
    const oauthOnly = makeProvider({
      id: "anthropic",
      accounts: [makeAccount({ name: "default", source: "login", type: "oauth" })],
    });
    expect(hasExistingSetupToken(oauthOnly)).toBe(false);

    const withSetupToken = makeProvider({
      id: "anthropic",
      accounts: [
        makeAccount({ name: "default", source: "login", type: "oauth" }),
        makeAccount({ name: "setup-token", source: "setup-token", type: "setup-token" }),
      ],
    });
    expect(hasExistingSetupToken(withSetupToken)).toBe(true);

    const otherProvider = makeProvider({
      id: "openai-codex",
      accounts: [makeAccount({ name: "setup-token", source: "setup-token", type: "setup-token" })],
    });
    expect(hasExistingSetupToken(otherProvider)).toBe(false);
  });

  it("validates non-empty answers and sk-ant-oat prefix for setup-token", () => {
    expect(validateLoginAnswer("api_key", "secret", "   ")).toEqual({ ok: false, reason: "empty" });
    expect(validateLoginAnswer("api_key", "secret", " sk-1234 ")).toEqual({ ok: true, value: "sk-1234" });
    expect(validateLoginAnswer("setup-token", "secret", "sk-wrong")).toEqual({
      ok: false,
      reason: "invalid_setup_token",
    });
    expect(validateLoginAnswer("setup-token", "secret", "sk-ant-oat")).toEqual({
      ok: false,
      reason: "invalid_setup_token",
    });
    expect(validateLoginAnswer("setup-token", "secret", "  sk-ant-oat-valid-token  ")).toEqual({
      ok: true,
      value: "sk-ant-oat-valid-token",
    });
  });

  it("enables multiline input only for google-vertex api_key and tracks poll unreachability", () => {
    expect(isMultilineSecretProvider("google-vertex", "api_key")).toBe(true);
    expect(isMultilineSecretProvider("b-ai", "api_key")).toBe(false);
    expect(isPollUnreachable(3)).toBe(false);
    expect(isPollUnreachable(4)).toBe(true);
  });
});

describe("accounts, custom models, and Antigravity helpers", () => {
  it("sorts accounts Main -> Sub -> Sub 2 -> others and formats tags", () => {
    const sorted = sortProviderAccounts([
      makeAccount({ name: "extra", modelSuffix: null }),
      makeAccount({ name: "sub2", modelSuffix: "-sub2" }),
      makeAccount({ name: "main", modelSuffix: "" }),
      makeAccount({ name: "sub", modelSuffix: "-sub" }),
    ]);
    expect(sorted.map((a) => a.name)).toEqual(["main", "sub", "sub2", "extra"]);
    expect(rubatoAccountLabel("")).toBe("Main account");
    expect(rubatoAccountLabel("-sub")).toBe("Sub account");
    expect(rubatoAccountLabel("-sub2")).toBe("Sub account 2");
    expect(shouldShowAccountTag("Work", "sub")).toBe(true);
    expect(shouldShowAccountTag("Work [sub]", "sub")).toBe(false);
  });

  it("filters custom model candidates and pending custom models", () => {
    expect(canAddCustomModel("anthropic")).toBe(true);
    expect(canAddCustomModel("b-ai")).toBe(false);
    expect(canAddCustomModel("agy")).toBe(false);
    expect(modelIdFromSlug("anthropic", "anthropic/claude-opus")).toBe("claude-opus");

    const liveModels = [
      { slug: "anthropic/claude-opus", name: "Claude Opus", isCustom: false },
      { slug: "anthropic/claude-opus-sub", name: "Claude Opus [sub]", isCustom: false },
      { slug: "anthropic/my-custom", name: "My Custom", isCustom: true },
    ];
    const customEntries = [
      { id: "my-custom", baseId: "claude-opus", name: "My Custom" },
      { id: "pending-model", baseId: "claude-opus" },
    ];
    expect(baseModelCandidates("anthropic", liveModels, customEntries)).toEqual([
      { id: "claude-opus", name: "Claude Opus" },
    ]);
    expect(pendingCustomModelEntries("anthropic", liveModels, customEntries)).toEqual([
      { id: "pending-model", baseId: "claude-opus" },
    ]);
  });

  it("builds isolated Antigravity instance config with rubato-lead & isolated flags", () => {
    const config = buildAgyIsolatedInstance({
      displayName: "Antigravity [sub]",
      binaryPath: "/usr/local/bin/agy",
    });
    expect(config.driver).toBe("antigravity");
    expect(config.displayName).toBe("Antigravity [sub]");
    expect(config.enabled).toBe(true);
    expect(config.environment).toEqual([
      { name: "RUBATO_LOCAL_AGY_AGENT", value: "rubato-lead", sensitive: false },
      { name: "RUBATO_LOCAL_AGY_ISOLATED", value: "1", sensitive: false },
    ]);
    expect(config.config).toEqual({
      authMethod: "oauth-personal",
      binaryPath: "/usr/local/bin/agy",
    });
  });

  it("sorts Antigravity entries with agy-rubato-lead first and extracts binaryPath", () => {
    const sub = buildAgyIsolatedInstance({ displayName: "Sub", binaryPath: "" });
    const main = buildAgyIsolatedInstance({ displayName: "Main", binaryPath: "/opt/agy/bin/agy" });
    const sorted = sortAgyEntries({
      "agy-rubato-lead-sub": sub,
      "agy-rubato-lead": main,
      "agy-rubato-lead-alpha": sub,
    });
    expect(sorted.map(([id]) => id)).toEqual([
      "agy-rubato-lead",
      "agy-rubato-lead-alpha",
      "agy-rubato-lead-sub",
    ]);
    expect(agyBinaryPathOf(sorted)).toBe("/opt/agy/bin/agy");
  });
});

describe("OAuth select auto-answer retry & lost-response safety", () => {
  const codexPrompt: LoginPrompt = {
    id: 1,
    kind: "select",
    message: "Select OpenAI Codex login method:",
    placeholder: null,
    options: [
      { id: "browser", label: "Browser login (default)" },
      { id: "device_code", label: "Device code login (headless)" },
    ],
  };

  it("retries after a rejected POST only when a subsequent poll sees the same job and prompt still open", () => {
    const initialJob = makeJob({ id: "job-codex", provider: "openai-codex", prompt: codexPrompt });

    const firstPlan = planMobileAutoAnswer(initialJob, null);
    expect(firstPlan.action).toBe("send");
    if (firstPlan.action !== "send") return;
    expect(firstPlan.optionId).toBe("device_code");
    expect(firstPlan.nextTracker).toEqual({
      jobId: "job-codex",
      promptId: 1,
      status: "in_flight",
      attempts: 1,
    });

    // While in flight, never double-send.
    expect(planMobileAutoAnswer(initialJob, firstPlan.nextTracker)).toEqual({ action: "none" });

    // Dropped POST -> waits for next poll before retrying.
    const afterFailure = markAutoAnswerFailed(firstPlan.nextTracker, "job-codex", 1);
    expect(afterFailure?.status).toBe("failed_pending_poll");
    expect(planMobileAutoAnswer(initialJob, afterFailure)).toEqual({ action: "none" });

    // Subsequent poll confirms the same job and prompt are still open -> unlocks retry.
    const afterPoll = reconcileAutoAnswerOnPoll(initialJob, afterFailure);
    expect(afterPoll).toEqual({
      jobId: "job-codex",
      promptId: 1,
      status: "retry_ready",
      attempts: 1,
    });

    const retryPlan = planMobileAutoAnswer(initialJob, afterPoll);
    expect(retryPlan.action).toBe("send");
    if (retryPlan.action !== "send") return;
    expect(retryPlan.nextTracker.attempts).toBe(2);
    expect(retryPlan.nextTracker.status).toBe("in_flight");

    // Accepted response stays accepted and does not re-send.
    const accepted = markAutoAnswerAccepted(retryPlan.nextTracker, "job-codex", 1);
    expect(planMobileAutoAnswer(initialJob, accepted)).toEqual({ action: "none" });
  });

  it("does not retry when the Mac actually accepted a lost response and the next poll advances the job", () => {
    const anthropicSelect: LoginPrompt = {
      id: 1,
      kind: "select",
      message: "Select Anthropic login method:",
      placeholder: null,
      options: [
        { id: "browser", label: "Browser login (default)" },
        { id: "copy_code", label: "Copy code login (headless)" },
      ],
    };
    const initialJob = makeJob({ id: "job-anth", provider: "anthropic", prompt: anthropicSelect });
    const firstPlan = planMobileAutoAnswer(initialJob, null);
    expect(firstPlan.action).toBe("send");
    if (firstPlan.action !== "send") return;
    expect(firstPlan.optionId).toBe("copy_code");

    // Response lost after Mac accepted the answer.
    const failed = markAutoAnswerFailed(firstPlan.nextTracker, "job-anth", 1);
    expect(failed?.status).toBe("failed_pending_poll");

    // Next poll shows the job advanced to copy_code authUrl + manual_code prompt #2.
    const advancedJob = makeJob({
      id: "job-anth",
      provider: "anthropic",
      authUrl: { url: "https://claude.ai/oauth/authorize?code=true", instructions: null },
      prompt: {
        id: 2,
        kind: "manual_code",
        message: "Paste code",
        placeholder: "code#state",
        options: null,
      },
    });
    const reconciled = reconcileAutoAnswerOnPoll(advancedJob, failed);
    expect(reconciled).toBeNull();
    expect(planMobileAutoAnswer(advancedJob, reconciled)).toEqual({ action: "none" });
    expect(classifyLoginJob(advancedJob).kind).toBe("auth_url_with_code");
  });

  it("falls back to manual select_prompt once auto-answer attempts are exhausted", () => {
    const job = makeJob({ id: "job-codex", provider: "openai-codex", prompt: codexPrompt });
    let tracker: AutoAnswerTracker | null = null;
    for (let i = 0; i < MAX_MOBILE_AUTO_ANSWER_ATTEMPTS; i += 1) {
      const plan = planMobileAutoAnswer(job, tracker);
      expect(plan.action).toBe("send");
      if (plan.action !== "send") return;
      tracker = reconcileAutoAnswerOnPoll(
        job,
        markAutoAnswerFailed(plan.nextTracker, "job-codex", 1),
      );
    }
    expect(planMobileAutoAnswer(job, tracker)).toEqual({ action: "manual_fallback" });
    expect(isAutoAnswerExhausted(job, tracker)).toBe(true);
    expect(classifyLoginJob(job, { autoAnswerExhausted: true })).toEqual({
      kind: "select_prompt",
      prompt: codexPrompt,
      options: codexPrompt.options,
      info: null,
    });
  });
});

describe("Antigravity exit cleanup planning", () => {
  it("cancels active auth flow on existing account without removing the account slot", () => {
    expect(
      planAntigravityExitCleanup({
        active: true,
        flowId: "flow-existing",
        createdForSignIn: false,
        authenticated: false,
        completed: false,
      }),
    ).toEqual({
      cancelFlowId: "flow-existing",
      removeProvisionalSlot: false,
    });

    expect(
      planAntigravityExitCleanup({
        active: false,
        flowId: "flow-existing",
        createdForSignIn: false,
        authenticated: false,
        completed: false,
      }),
    ).toEqual({
      cancelFlowId: null,
      removeProvisionalSlot: false,
    });
  });

  it("cancels active flow AND removes unauthenticated provisional slot, but keeps authenticated/completed slot", () => {
    expect(
      planAntigravityExitCleanup({
        active: true,
        flowId: "flow-provisional",
        createdForSignIn: true,
        authenticated: false,
        completed: false,
      }),
    ).toEqual({
      cancelFlowId: "flow-provisional",
      removeProvisionalSlot: true,
    });

    expect(
      planAntigravityExitCleanup({
        active: false,
        flowId: null,
        createdForSignIn: true,
        authenticated: false,
        completed: false,
      }),
    ).toEqual({
      cancelFlowId: null,
      removeProvisionalSlot: true,
    });

    expect(
      planAntigravityExitCleanup({
        active: false,
        flowId: "flow-provisional",
        createdForSignIn: true,
        authenticated: true,
        completed: false,
      }),
    ).toEqual({
      cancelFlowId: null,
      removeProvisionalSlot: false,
    });

    expect(
      planAntigravityExitCleanup({
        active: false,
        flowId: null,
        createdForSignIn: true,
        authenticated: false,
        completed: true,
      }),
    ).toEqual({
      cancelFlowId: null,
      removeProvisionalSlot: false,
    });
  });
});
