// @vitest-environment jsdom
import type { WorkLocations } from "@t3tools/client-runtime/state/project-grouping";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { memoryPost, syncWorkMemory } from "../state/rubatoWorkMemory";
import { RubatoMemoryRelay } from "./RubatoMemoryRelay";

const host = { environmentId: "host", projectId: "p1" };
const client = { environmentId: "client", projectId: "p2" };
const links = [{ key: "link", members: [host, client], preferred: client }] as unknown as WorkLocations;
const projects = [
  { id: "p1", environmentId: "host", workspaceRoot: "/archive/missing" },
  { id: "p2", environmentId: "client", workspaceRoot: "/work/copy" },
  { id: "other", environmentId: "client", workspaceRoot: "/unrelated" },
];
const pair = { hostId: "host", clientId: "client" };
let saved: WorkLocations = [];
let online = true;
vi.mock("../state/environments", () => ({
  readPrimaryEnvironmentId: () => "host",
  useEnvironments: () => ({
    environments: ["host", "client", "unrelated"].map(environmentId => ({ environmentId,
      connection: { phase: online || environmentId !== "client" ? "connected" : "offline" } })),
  }),
}));
vi.mock("../state/session", () => ({
  readPreparedConnection: (env: string) => ({
    httpBaseUrl: `https://${env}.example`,
    httpAuthorization: env === "missing" ? null : { _tag: "Bearer", token: `token-${env}` },
  }),
}));
vi.mock("../hooks/useSettings", () => ({ useClientSettings: () => saved }));
vi.mock("../rubatoI18n", () => ({ uiText: (s: string) => s }));
afterEach(() => { vi.unstubAllGlobals(); saved = []; online = true; });

it("will not use the desktop token for an unprepared secondary device", async () => {
  vi.stubGlobal("fetch", vi.fn());
  await expect(memoryPost("missing", "link", {})).rejects.toThrow("unavailable");
  expect(fetch).not.toHaveBeenCalled();
});

it("binds only explicit folders to the original, ignores default switches and clears both on unlink", async () => {
  const messages: unknown[] = [];
  const route = { id: "one-use", key: "opaque" };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    messages.push([url, body]);
    return Response.json({ route: body.projects.length === 0 ? null : route });
  }));
  await syncWorkMemory([], [], projects);
  await syncWorkMemory([], links, projects);
  await syncWorkMemory(links, [{ ...links[0]!, preferred: links[0]!.members[0]! }], projects);
  await syncWorkMemory(links, [], projects);
  const url = (env: string) => `https://${env}.example/rubato/memory/work-link`;
  expect(messages).toEqual([
    [url("host"), { ...pair, expected: [], projects: [{ id: "link", cwd: "/archive/missing" }] }],
    [url("client"), { ...pair, expected: [], projects: [{ id: "link", cwd: "/work/copy" }], route }],
    [url("host"), { ...pair, expected: [{ id: "link", cwd: "/archive/missing" }], projects: [] }],
    [url("client"), { ...pair, expected: [{ id: "link", cwd: "/work/copy" }], projects: [], route: null }],
  ]);
});

it("reverts a partial link when the second device rejects it", async () => {
  const changes: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    const { projects } = JSON.parse(String(init.body));
    const device = new URL(url).hostname.split(".")[0];
    if (device === "client" && projects.length) throw new Error("offline");
    changes.push([device, projects.length]);
    return Response.json({ route: projects.length ? { id: "one-use" } : null });
  }));
  await expect(syncWorkMemory([], links, projects)).rejects.toThrow("connection");
  expect(changes).toEqual([["host", 1], ["host", 0], ["client", 0]]);
});

it("rejects conflicting user stores or an unprepared peer before touching either route", async () => {
  vi.stubGlobal("fetch", vi.fn());
  const reverse = { ...links[0]!, key: "other", members: [...links[0]!.members].reverse() };
  await expect(syncWorkMemory(links, [...links, reverse], projects)).rejects.toThrow("different source");
  const unavailable = [{ key: "link", members: [host, { ...client, environmentId: "missing" }], preferred: host }];
  await expect(syncWorkMemory(unavailable as unknown as WorkLocations, [], projects)).rejects.toThrow("connection");
  expect(fetch).not.toHaveBeenCalled();
});

it("restores the original packet key when the client disconnects during reset", async () => {
  const removed = { id: "prior", key: "prior-key" };
  const hostChanges: unknown[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    if (url.startsWith("https://client.")) throw new Error("connection dropped");
    const body = JSON.parse(String(init.body));
    hostChanges.push(body);
    return Response.json(body.projects.length === 0 ? { route: null, removed } : { route: removed });
  }));
  await expect(syncWorkMemory(links, [], projects)).rejects.toThrow("connection");
  expect(hostChanges).toEqual([
    { ...pair, expected: [{ id: "link", cwd: "/archive/missing" }], projects: [] },
    { ...pair, expected: [], projects: [{ id: "link", cwd: "/archive/missing" }], restore: removed },
  ]);
});

it("resumes only connected saved pairs, forwarding a sealed request with each destination's credential", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const request = { id: "i", grant: "pair", box: "opaque" };
  const response = { ...request, box: "sealed" };
  const deliveries: unknown[] = [];
  let sent = false;
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
    const device = new URL(url).hostname.split(".")[0];
    const action = url.split("/work-")[1];
    const body = JSON.parse(String(init.body));
    if (action === "poll" && sent) return new Promise<Response>(() => {});
    deliveries.push([device, action, new Headers(init.headers).get("authorization"), body]);
    if (action === "poll") {
      sent = true;
      return Response.json({ packet: request });
    }
    return Response.json(action === "execute" ? { packet: response } : { delivered: true });
  }));
  const root = createRoot(document.createElement("div"));
  const render = async () => { await act(async () => { root.render(<RubatoMemoryRelay />); }); };
  try {
    await render();
    saved = links;
    online = false;
    await render();
    expect(fetch).not.toHaveBeenCalled();
    online = true;
    await render();
    expect(deliveries).toEqual([
      ["client", "poll", "Bearer token-client", { ...pair, projects: ["link"] }],
      ["host", "execute", "Bearer token-host", { packet: request }],
      ["client", "reply", "Bearer token-client", { grant: request.grant, request: request.id, packet: response }],
    ]);
  } finally {
    await act(async () => { root.unmount(); });
  }
});
