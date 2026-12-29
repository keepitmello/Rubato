import { readDisabledProviders } from "../../pi-runtime/features/session-link/agent-allocation.mjs";

export function computerUseHint(state) {
  if (state.error) return state.error;
  if (!state.installed) return "Install cua-driver.";
  if (!state.running) return "Start cua-driver.";
  if (state.nextAction === "restart-cua-driver") return "Restart Cua Driver to apply the granted Screen Recording permission.";
  if (state.nextAction === "check-cua-permissions") return "Check Cua Driver permissions and try again.";
  return "Grant Accessibility and Screen Recording in macOS and retry.";
}

// Health probes don't call a provider, start an MCP process, execute a scheduled
// task, or issue a new pairing link. Keep private prompts and task bodies out.
export async function doctor(ctx, domains) {
  const show = (domain) => domains[domain].show(ctx, {});
  const checks = {};
  const nextActions = [];
  function record(name, ready, details, domain, reason, operation) {
    checks[name] = { status: ready === null ? "unavailable" : ready ? "ready" : "attention", ...details };
    if (!ready) nextActions.push({ check: name, reason, action: operation ? "change" : "show", domain, ...(operation ? { operation } : {}) });
  }
  const onboarding = show("onboarding");
  const probes = {
    onboarding: async () => {
      const { values: { steps } } = await onboarding;
      const { models, browser, computerUse } = steps;
      // The auth CLI reports provider accounts; AGY uses T3's profile registry instead.
      const disabled = readDisabledProviders(ctx.env);
      const connected = new Set(models.connectedProviders.filter(id => !disabled.has(id)));
      if (steps.auxiliary) record("auxiliary", steps.auxiliary.done, { configured: steps.auxiliary.configured }, "onboarding",
        "Configure missing models and verify Dream and titles. Ask for the phone choice before setup.");
      record("models", connected.size > 0, { connectedProviders: [...connected], disabled: [...disabled] }, "auth",
        models.authError ? "Provider status failed. Inspect auth." : models.connectedProviders.length
          ? "Enable a connected provider or connect another." : "Connect a provider using one of its advertised methods.");
      record("browser", browser.done, { backend: browser.backend, installed: browser.installed, ...(browser.remote && { remote: browser.remote }) }, "browser",
        browser.error ?? `Install ${browser.backend} or choose an installed backend.`);
      record("computerUse", computerUse.done, computerUse, "onboarding",
        computerUseHint(computerUse), computerUse.nextAction === "restart-cua-driver" ? "setup-computer-use" : undefined);
    },
    memory: async () => {
      const { values: state } = await show("memory");
      const ready = state.route === state.effectiveRoute && state.effectiveRoute !== "none";
      record("memory", ready, { route: state.route, effectiveRoute: state.effectiveRoute, rerank: state.rerank },
        "memory", state.route === "codex" ? "Connect Codex or select a different search route." :
          "Check the configured search credentials or select an available search route.");
    },
    phone: async () => {
      const phone = (await onboarding).values.steps.phone;
      if (phone) {
        record("phone", phone.done, { state: phone.state }, "onboarding", phone.next ?? "Inspect phone setup.");
        return;
      }
      const { values: { tailscale, apk, testflightUrl }, next } = await show("phone");
      record("phone", tailscale.state === "ready",
        { tailscale: tailscale.state, androidDownload: Boolean(apk?.downloadUrl), testflight: Boolean(testflightUrl) },
        "tailscale", next ?? "Inspect Tailscale and HTTPS status.");
    },
    companions: async () => {
      const { values } = await show("companions");
      const enabled = values.filter(c => c.settings.enabled);
      const telegram = enabled.filter(c => c.telegram.registered && c.telegram.settings.enabled);
      const unpaired = telegram.filter(c => !c.telegram.botConfigured || c.telegram.pairing !== "paired");
      record("companions", enabled.length > 0 && unpaired.length === 0,
        { count: values.length, enabled: enabled.map(c => c.id), telegramNeedsSetup: unpaired.map(c => c.id) },
        "companions", enabled.length ? "Check Telegram bot and pairing status." : "Enable a companion or create one.");
    },
    schedules: async () => {
      const { values: { tasks, scheduler } } = await show("schedules");
      const enabled = tasks.filter(task => task.enabled).length;
      record("schedules", !enabled || scheduler.running, { enabled, running: scheduler.running },
        "schedules", "Start the scheduler for enabled tasks.", "start-scheduler");
    },
    skills: async () => {
      const { values } = await show("skills");
      record("skills", values.length > 0, { count: values.length }, "skills", "Check the installed skill directories.");
    },
    mcp: async () => {
      const { values } = await show("mcp");
      const invalid = values.filter(s => s.invalid).map(s => s.name);
      record("mcp", invalid.length === 0, { configured: values.length, enabled: values.filter(s => s.enabled).length, invalid },
        "mcp", "Repair the invalid server declarations.");
    },
  };
  await Promise.all(Object.entries(probes).map(async ([name, run]) => {
    try { await run(); }
    catch {
      const affected = name === "onboarding" ? ["models", "browser", "computerUse"] : [name];
      for (const check of affected) record(check, null, {}, name, `Inspect ${name}; check the local service and retry.`);
    }
  }));
  ctx.signal?.throwIfAborted();
  return { ok: nextActions.length === 0, checks, nextActions };
}
