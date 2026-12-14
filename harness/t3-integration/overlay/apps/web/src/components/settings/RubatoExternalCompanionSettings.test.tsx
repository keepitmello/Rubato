// @vitest-environment jsdom
// External Companion MCP UI & lead-thread follow menu tests (intent external-companion-mcp, §2.5).
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const fake = vi.hoisted(() => ({
  navigate: vi.fn(async () => undefined),
  confirm: vi.fn(async (_message: string) => true),
  clipboardWrite: vi.fn(async (_text: string) => undefined),
  companionThreads: new Set<string>(["thread-segno-room"]),
  externalCompanions: [] as ExternalCompanion[],
  setupResponse: {
    ready: true,
    reason: null as string | null,
    mcpUrl: "https://mac.tailnet.ts.net/rubato/external-companion/muse-1/mcp" as string | null,
    signalUrl: "https://mac.tailnet.ts.net/rubato/external-companion/muse-1/signal" as string | null,
    prompt:
      "Set up a Meta Muse Custom Connector, a polling Hook and a delegation skill for Rubato.\n" +
      "Use stateless Streamable HTTP POST https://mac.tailnet.ts.net/rubato/external-companion/muse-1/mcp with Authorization: Bearer <MCP_TOKEN>.\n" +
      "Every 10 seconds GET https://mac.tailnet.ts.net/rubato/external-companion/muse-1/signal with X-Rubato-Signal-Token: <SIGNAL_TOKEN>." as
        | string
        | null,
  },
  requests: [] as Array<{ method: string; url: string; body?: Record<string, unknown> }>,
}));

vi.mock("../../confirmDialog", () => ({
  requestConfirmDialog: (message: string) => fake.confirm(message),
}));
vi.mock("../../state/environments", () => ({
  usePrimaryEnvironmentId: () => "local",
}));
vi.mock("../../state/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../state/session")>();
  const Option = await import("effect/Option");
  return {
    ...actual,
    usePreparedConnection: () => Option.some({ baseUrl: "http://127.0.0.1:3773" }),
    readPreparedConnection: () => ({ baseUrl: "http://127.0.0.1:3773" }),
  };
});
vi.mock("../../state/rubatoHttp", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../state/rubatoHttp")>();
  return {
    ...actual,
    rubatoHttpAccess: async () => ({
      baseUrl: "http://127.0.0.1:3773",
      credentials: "include" as const,
      headers: {},
    }),
    postRubato: async (_env: unknown, _route: string, action: string) => {
      if (action === "companions") {
        return {
          companions: [
            {
              id: "segno",
              title: "Segno",
              home: "/segno",
              sessionId: "s-segno",
              settings: {
                enabled: true,
                heartbeat: { enabled: true, everyMinutes: 30 },
                greetings: { enabled: true },
                schedule: { sources: [] },
                call: { effort: "conversation" },
              },
              heartbeatMinutes: [15, 30],
              profile: null,
              avatarVersion: null,
              onboarding: null,
              telegram: false,
            },
          ],
        };
      }
      if (action === "thread") return { threadId: "thread-segno-room" };
      if (action === "summaries") return { who: null, me: null, updatedAt: null };
      if (action === "pieces") return { pieces: [] };
      if (action === "telegram") {
        return {
          telegram: {
            settings: { enabled: false, approvalRequired: true },
            bot: { token: null },
            pairing: { status: "unpaired" },
            handoff: {},
            home: "/h",
            waiting: [],
            recent: [],
          },
        };
      }
      if (action === "avatar") return { avatar: null };
      return {};
    },
  };
});
vi.mock("../../state/rubatoCompanion", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../state/rubatoCompanion")>();
  return {
    ...actual,
    isCompanionThread: (threadId: string) => fake.companionThreads.has(threadId),
  };
});
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => fake.navigate,
}));
vi.mock("gt-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("gt-react")>()),
  useGT: () => (text: string | TemplateStringsArray, ...rest: unknown[]) => {
    if (Array.isArray(text)) {
      return text.reduce(
        (acc, part, idx) => acc + part + (idx < rest.length ? String(rest[idx]) : ""),
        "",
      );
    }
    return String(text);
  },
  useMessages: () => (text: string) => text,
  T: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("./settingsLayout", () => ({
  SettingsSection: ({ title, children }: { title: string; children: ReactNode }) => (
    <section>
      <h2>{title}</h2>
      {children}
    </section>
  ),
  SettingsRow: ({
    id,
    title,
    control,
    children,
  }: {
    id?: string;
    title: string;
    control?: ReactNode;
    children?: ReactNode;
  }) => (
    <div id={id}>
      <span>{title}</span>
      {control}
      {children}
    </div>
  ),
}));
vi.mock("./RubatoCompanionPicture", () => ({
  RubatoCompanionPicture: () => <div data-testid="picture" />,
}));
vi.mock("../ui/toast", () => ({
  toastManager: { add: vi.fn() },
}));

import {
  buildExternalCompanionFollowMenuItems,
  handleExternalCompanionFollowAction,
  resetExternalCompanionStoreForTest,
  selectExternalCompanion,
  type ExternalCompanion,
} from "../../state/rubatoExternalCompanion";
import { RubatoCompanionSettingsPanel } from "./RubatoCompanionSettings";

let root: ReturnType<typeof createRoot> | null = null;
let container: HTMLDivElement | null = null;

function extRow(id: string, overrides: Partial<ExternalCompanion> = {}): ExternalCompanion {
  return {
    id,
    title: "Meta Muse",
    preset: "muse",
    enabled: true,
    createdAt: "2026-12-14T00:00:00.000Z",
    lastSignalAt: "2026-12-14T05:10:00.000Z",
    lastMcpAt: "2026-12-14T05:12:00.000Z",
    followedLeads: [{ leadId: "lead-42", title: "Fix billing race", workspaceId: "ws-1" }],
    ...overrides,
  };
}

function installFetchMock() {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body =
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : undefined;
      fake.requests.push({ method, url, ...(body ? { body } : {}) });

      if (url.endsWith("/rubato/external-companions") && method === "GET") {
        return new Response(JSON.stringify({ companions: fake.externalCompanions }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (/\/rubato\/external-companions\/[^/]+\/setup$/.test(url) && method === "GET") {
        return new Response(JSON.stringify(fake.setupResponse), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.endsWith("/rubato/external-companions") && method === "POST" && body) {
        const action = String(body.action);
        if (action === "create") {
          const created = extRow("muse-1", {
            title: String(body.title ?? "Meta Muse"),
            preset: (body.preset === "generic" ? "generic" : "muse") as "muse" | "generic",
            followedLeads: [],
          });
          fake.externalCompanions = [...fake.externalCompanions, created];
          return new Response(
            JSON.stringify({
              ok: true,
              id: created.id,
              tokens: {
                mcpToken: "rb_mcp_secret_once_123",
                signalToken: "rb_sig_secret_once_456",
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (action === "rotate") {
          return new Response(
            JSON.stringify({
              ok: true,
              id: String(body.id),
              tokens: {
                mcpToken: "rb_mcp_rotated_789",
                signalToken: "rb_sig_rotated_012",
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (action === "update") {
          fake.externalCompanions = fake.externalCompanions.map((item) =>
            item.id === body.id ? { ...item, enabled: Boolean(body.enabled) } : item,
          );
          return new Response(JSON.stringify({ ok: true, id: String(body.id) }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (action === "follow") {
          fake.externalCompanions = fake.externalCompanions.map((item) =>
            item.id === body.id
              ? {
                  ...item,
                  followedLeads: body.watching
                    ? [
                        ...item.followedLeads,
                        { leadId: String(body.leadId), title: "New lead", workspaceId: "ws-1" },
                      ]
                    : item.followedLeads.filter((l) => l.leadId !== body.leadId),
                }
              : item,
          );
          return new Response(JSON.stringify({ ok: true, id: String(body.id) }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        if (action === "delete") {
          fake.externalCompanions = fake.externalCompanions.filter((item) => item.id !== body.id);
          return new Response(JSON.stringify({ ok: true, id: String(body.id) }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
      }
      return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    }),
  );
}

async function mount() {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(<RubatoCompanionSettingsPanel />);
  });
  return container;
}

beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  fake.navigate.mockClear();
  fake.confirm.mockReset();
  fake.confirm.mockResolvedValue(true);
  fake.clipboardWrite.mockClear();
  fake.requests = [];
  fake.externalCompanions = [];
  fake.setupResponse = {
    ready: true,
    reason: null,
    mcpUrl: "https://mac.tailnet.ts.net/rubato/external-companion/muse-1/mcp",
    signalUrl: "https://mac.tailnet.ts.net/rubato/external-companion/muse-1/signal",
    prompt:
      "Set up a Meta Muse Custom Connector, a polling Hook and a delegation skill for Rubato.\n" +
      "Use stateless Streamable HTTP POST https://mac.tailnet.ts.net/rubato/external-companion/muse-1/mcp with Authorization: Bearer <MCP_TOKEN>.\n" +
      "Every 10 seconds GET https://mac.tailnet.ts.net/rubato/external-companion/muse-1/signal with X-Rubato-Signal-Token: <SIGNAL_TOKEN>.",
  };
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: fake.clipboardWrite },
  });
  resetExternalCompanionStoreForTest();
  installFetchMock();
});

afterEach(async () => {
  if (root) {
    await act(async () => {
      root!.unmount();
    });
    root = null;
  }
  container?.remove();
  container = null;
  vi.unstubAllGlobals();
});

it("creates an External Companion from Settings › Companion › Add, shows one-time tokens, and keeps setup prompt secret-free", async () => {
  const host = await mount();
  await vi.waitFor(() => expect(host.querySelector("[data-rubato-companion-new]")).not.toBeNull());

  // Open Add chooser and switch to External Companion
  await act(async () => host.querySelector<HTMLButtonElement>("[data-rubato-companion-new]")!.click());
  await vi.waitFor(() => expect(host.querySelector('[data-rubato-add-kind="external"]')).not.toBeNull());
  await act(async () => host.querySelector<HTMLButtonElement>('[data-rubato-add-kind="external"]')!.click());

  await vi.waitFor(() => expect(host.querySelector("[data-rubato-external-create-form]")).not.toBeNull());
  const titleInput = host.querySelector<HTMLInputElement>("[data-rubato-external-title]")!;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    setter.call(titleInput, "My Muse");
    titleInput.dispatchEvent(new Event("input", { bubbles: true }));
    titleInput.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () =>
    host.querySelector<HTMLButtonElement>("[data-rubato-external-create-submit]")!.click(),
  );

  await vi.waitFor(() =>
    expect(host.querySelector('[data-rubato-external-companion-detail="muse-1"]')).not.toBeNull(),
  );
  // One-time tokens shown once with clear notice
  expect(host.querySelector("[data-rubato-external-mcp-token]")?.textContent).toBe(
    "rb_mcp_secret_once_123",
  );
  expect(host.querySelector("[data-rubato-external-signal-token]")?.textContent).toBe(
    "rb_sig_secret_once_456",
  );

  // Copy setup prompt — must be strictly secret-free and use X-Rubato-Signal-Token
  await vi.waitFor(() => expect(host.querySelector('[data-rubato-copy="setup-prompt"]')).not.toBeNull());
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[data-rubato-copy="setup-prompt"]')!.click(),
  );
  expect(fake.clipboardWrite).toHaveBeenCalledTimes(1);
  const copiedPrompt = fake.clipboardWrite.mock.calls[0]![0];
  expect(copiedPrompt).toContain("X-Rubato-Signal-Token");
  expect(copiedPrompt).not.toContain("rb_mcp_secret_once_123");
  expect(copiedPrompt).not.toContain("rb_sig_secret_once_456");
});

it("shows Tailscale readiness CTA when Serve root is not ready, and supports rotate, jump, unfollow, and delete", async () => {
  fake.externalCompanions = [extRow("muse-1")];
  fake.setupResponse = {
    ready: false,
    reason: "Tailscale Serve on port 443 must route / to this Rubato server.",
    mcpUrl: null,
    signalUrl: null,
    prompt: null,
  };
  resetExternalCompanionStoreForTest([extRow("muse-1")], "muse-1");

  const host = await mount();
  await vi.waitFor(() =>
    expect(host.querySelector('[data-rubato-external-companion-detail="muse-1"]')).not.toBeNull(),
  );
  await vi.waitFor(() =>
    expect(host.textContent).toContain("Tailscale Serve on port 443 must route / to this Rubato server."),
  );
  expect(host.querySelector("[data-rubato-external-prompt]")).toBeNull();

  // Followed lead jump-to-thread
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[data-rubato-external-jump="lead-42"]')!.click(),
  );
  expect(fake.navigate).toHaveBeenCalledWith({
    to: "/$environmentId/$threadId",
    params: { environmentId: "local", threadId: "lead-42" },
  });

  // Unfollow lead
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[data-rubato-external-unfollow="lead-42"]')!.click(),
  );
  await vi.waitFor(() =>
    expect(
      fake.requests.some(
        (r) =>
          r.body?.action === "follow" &&
          r.body?.id === "muse-1" &&
          r.body?.leadId === "lead-42" &&
          r.body?.watching === false,
      ),
    ).toBe(true),
  );

  // Rotate tokens shows new one-time tokens
  await act(async () =>
    host.querySelector<HTMLButtonElement>("[data-rubato-external-rotate]")!.click(),
  );
  await vi.waitFor(() =>
    expect(host.querySelector("[data-rubato-external-mcp-token]")?.textContent).toBe(
      "rb_mcp_rotated_789",
    ),
  );

  // Delete external companion after confirmation
  await act(async () =>
    host.querySelector<HTMLButtonElement>("[data-rubato-external-delete-button]")!.click(),
  );
  await vi.waitFor(() =>
    expect(fake.requests.some((r) => r.body?.action === "delete" && r.body?.id === "muse-1")).toBe(
      true,
    ),
  );
});

it("builds lead-thread follow menu items for ordinary leads only, and never on companion rooms", async () => {
  const muse = extRow("muse-1", {
    title: "Meta Muse",
    followedLeads: [{ leadId: "lead-1", title: "Watched", workspaceId: "ws-1" }],
  });
  fake.externalCompanions = [muse];
  resetExternalCompanionStoreForTest([muse]);

  // Never shown on companion rooms
  expect(buildExternalCompanionFollowMenuItems("thread-segno-room")).toEqual([]);

  // Single enabled external companion: Unfollow for watched lead, Follow for unwatched lead
  expect(buildExternalCompanionFollowMenuItems("lead-1")).toEqual([
    { id: "rubato-external-follow:muse-1:0", label: "Unfollow Meta Muse" },
  ]);
  expect(buildExternalCompanionFollowMenuItems("lead-2")).toEqual([
    { id: "rubato-external-follow:muse-1:1", label: "Follow with Meta Muse" },
  ]);

  // Action handler dispatches follow request
  const handled = await handleExternalCompanionFollowAction(
    "local" as never,
    "lead-2",
    "rubato-external-follow:muse-1:1",
  );
  expect(handled).toBe(true);
  expect(
    fake.requests.some(
      (r) =>
        r.body?.action === "follow" &&
        r.body?.id === "muse-1" &&
        r.body?.leadId === "lead-2" &&
        r.body?.watching === true,
    ),
  ).toBe(true);

  // Only threads in the environment whose external companions were loaded get follow items (#81)
  resetExternalCompanionStoreForTest([muse], null, "local" as never);
  expect(buildExternalCompanionFollowMenuItems("lead-2", "local" as never)).toEqual([
    { id: "rubato-external-follow:muse-1:1", label: "Follow with Meta Muse" },
  ]);
  expect(buildExternalCompanionFollowMenuItems("lead-2", "remote-mac" as never)).toEqual([]);

  // Disabled external companions produce no menu item
  resetExternalCompanionStoreForTest([extRow("muse-1", { enabled: false })], null, "local" as never);
  expect(buildExternalCompanionFollowMenuItems("lead-2", "local" as never)).toEqual([]);

  // Clearing selection works cleanly
  selectExternalCompanion(null);
});
