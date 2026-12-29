import "~/index.css";
import { DEFAULT_CLIENT_SETTINGS, EnvironmentId, ProjectId, type ClientSettings } from "@t3tools/contracts";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { it, expect, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, render } from "../../test/render";
import { openWorkLocations } from "../lib/rubatoWorkLocation";
import { RubatoWorkLocationsHost, executeWorkLocationCommand, reconcileWorkLocations } from "./RubatoWorkLocations";
import { ProjectPresenceIcon, RubatoProjectPresence } from "./RubatoProjectPresence";
import { useWorkActivity } from "../lib/rubatoWorkLocation";
import { BranchToolbarEnvironmentSelector } from "./BranchToolbarEnvironmentSelector";
import { RegisterFolderDialog } from "./settings/RubatoDeviceDialogs";
import { applyThemePalette } from "../themePalette";
import { setUiLanguage, uiText } from "../rubatoI18n";

const fixtures = vi.hoisted(() => ({
  projects: [
    { environmentId: "mac", id: "book", title: "Writing", workspaceRoot: "/Users/reader/Writing", repositoryIdentity: null },
    { environmentId: "linux", id: "notes", title: "Writing", workspaceRoot: "/home/reader/Writing", repositoryIdentity: null },
  ],
  devices: [
    { environmentId: "mac", label: "MacBook", connection: { phase: "connected" },
      serverConfig: { environment: { platform: { machine: "laptop", os: "darwin" }, capabilities: {} } } },
    { environmentId: "linux", label: "Studio", connection: { phase: "connected" },
      serverConfig: { environment: { platform: { machine: "linux", os: "linux" }, capabilities: { windowsDrivePaths: true } } } },
  ],
  settings: null as ClientSettings | null,
  persist: vi.fn(),
  create: vi.fn(),
  post: vi.fn().mockResolvedValue({ route: "test-route" }),
}));
vi.mock("../state/rubatoHttp", async (original) => ({ ...(await original<Record<string, unknown>>()), postRubato: fixtures.post }));
vi.mock("../state/entities", async (original) => ({ ...(await original<Record<string, unknown>>()),
  useProjects: () => fixtures.projects, readProjects: () => fixtures.projects,
  waitForProject: async ({ projectId }: { projectId: string }) => {
    const { workspaceRoot } = fixtures.create.mock.calls.at(-1)![0].input;
    fixtures.projects.push({ ...fixtures.projects[1]!, id: projectId, workspaceRoot });
    return fixtures.projects.at(-1);
  },
}));
vi.mock("../state/environments", async (original) => ({ ...(await original<Record<string, unknown>>()), useEnvironments: () => ({ environments: fixtures.devices }),
  readPrimaryEnvironmentId: () => "mac",
  readEnvironment: (id: string) => fixtures.devices.find((device) => device.environmentId === id) }));
vi.mock("../state/shell", async (original) => ({ ...(await original<Record<string, unknown>>()), useEnvironmentShellHasSnapshot: () => true }));
vi.mock("../state/session", async (original) => ({ ...(await original<Record<string, unknown>>()), readEnvironmentScope: () => true,
  useEnvironmentsWithScope: () => new Set(["mac", "linux"]),
  readPreparedConnection: (id: string) => fixtures.devices.find(d => d.environmentId === id)?.connection.phase === "connected" ?
    { httpAuthorization: { _tag: "Bearer", token: id } } : null,
}));
vi.mock("../state/rubatoCompanion", async (original) => ({ ...(await original<Record<string, unknown>>()), useWithoutCompanionProjects: (projects: unknown) => projects }));
vi.mock("../state/projects", async (original) => ({ ...(await original<Record<string, unknown>>()), projectEnvironment: { create: {} } }));
vi.mock("../state/use-atom-command", async (original) => ({ ...(await original<Record<string, unknown>>()), useAtomCommand: () => fixtures.create }));
vi.mock("../state/filesystem", async (original) => ({ ...(await original<Record<string, unknown>>()), useFilesystemReadAccess: () => ({ canReadFiles: true }),
  filesystemEnvironment: { browse: (request: unknown) => request } }));
vi.mock("../state/queries", async (original) => ({ ...(await original<Record<string, unknown>>()), useDebouncedValue: (value: unknown) => value }));
vi.mock("../state/query", async (original) => ({ ...(await original<Record<string, unknown>>()), useEnvironmentQuery: (request: { input: { partialPath: string } } | null) => {
  const root = request?.input.partialPath.replace(/\/$/, "");
  return { data: root ? { parentPath: root } : null, isSuccess: !!root && root !== "/missing", error: root === "/missing" };
} }));
vi.mock("../hooks/useSettings", async (original) => ({ ...(await original<Record<string, unknown>>()),
  useClientSettings: (select?: (s: ClientSettings) => unknown) => select ? select(fixtures.settings!) : fixtures.settings,
  getClientSettings: () => fixtures.settings,
  persistClientSettingsUpdate: async (update: (value: ClientSettings) => ClientSettings) => {
    await fixtures.persist();
    fixtures.settings = update(fixtures.settings!);
  },
}));

const local = scopeProjectRef(EnvironmentId.make("mac"), ProjectId.make("book"));
const remote = scopeProjectRef(EnvironmentId.make("linux"), ProjectId.make("notes"));

it("keeps a failed Git discovery neutral until a work location has been linked", async () => {
  const icon = (linked: boolean) => <ProjectPresenceIcon detailed linked={linked} devices={["MacBook", "Studio"]} state="blocked" />;
  await using screen = await render(icon(false), { router: false });
  await expect.element(screen.getByRole("img", { name: "On both devices · MacBook · Studio" })).toBeVisible();
  expect(document.querySelector('[data-rubato-presence] .text-warning')).toBeNull();
  await screen.rerender(icon(true));
  await expect.element(screen.getByRole("img", { name: "Sync paused · MacBook · Studio" })).toBeVisible();
  expect(document.querySelector('[data-rubato-presence] .text-warning')).not.toBeNull();
});

it("suppresses stale sidebar errors when sync is paused or disabled in another window", async () => {
  const key = "book";
  const sidebar = (syncFiles: boolean, paused: boolean) => {
    fixtures.settings = { ...DEFAULT_CLIENT_SETTINGS,
      rubatoWorkLocations: [{ key, preferred: remote, members: [local, remote], syncFiles }],
      rubatoPausedWorkSync: paused ? [key] : [],
    };
    return <RubatoProjectPresence group={{ projectKey: key } as never} />;
  };
  useWorkActivity.setState({ [key]: { state: "blocked", error: "stale" } });
  try {
    await using screen = await render(sidebar(true, false), { router: false });
    await expect.element(screen.getByRole("img")).toHaveAttribute("data-rubato-presence", "blocked");
    await screen.rerender(sidebar(true, true));
    await expect.element(screen.getByRole("img")).toHaveAttribute("data-rubato-presence", "multiple");
    await screen.rerender(sidebar(false, false));
    await expect.element(screen.getByRole("img")).toHaveAttribute("data-rubato-presence", "multiple");
  } finally {
    useWorkActivity.setState({}, true);
  }
});

it("requires opt-in for Git files and pauses or resumes without changing memory or the preferred project", async () => {
  fixtures.settings = DEFAULT_CLIENT_SETTINGS;
  const pair = fixtures.projects.map(p => ({ ...p, repositoryIdentity: { canonicalKey: "github.com/example/book" } }));
  const wait = Promise.withResolvers<void>();
  const transfer = vi.fn().mockReturnValueOnce(wait.promise);
  const syncMemory = vi.fn();
  const deps = {
    primaryEnvironmentId: () => "mac", environments: () => fixtures.devices,
    projects: () => pair as never, createProject: fixtures.create, transfer, syncMemory, canOperate: () => true,
  };
  const state = async () => (await executeWorkLocationCommand({ kind: "list_work_locations" }, deps) as
    { projects: Array<{ presence: string; syncFiles: boolean }> }).projects[0]!;
  const link = { kind: "link_work_location", sourceProjectId: local.projectId,
    targetProjectId: remote.projectId, targetEnvironmentId: remote.environmentId } as const;
  await reconcileWorkLocations(deps);
  expect(await state()).toMatchObject({ presence: "multiple", syncFiles: false, linked: false });
  await executeWorkLocationCommand(link, deps);
  await reconcileWorkLocations(deps);
  expect(transfer).not.toHaveBeenCalled();
  expect(syncMemory).toHaveBeenCalledTimes(1);
  const saved = fixtures.settings.rubatoWorkLocations[0]!;
  expect(saved).toMatchObject({ preferred: remote, members: [local, remote], syncFiles: false });
  useWorkActivity.setState({ [saved.key]: { state: "blocked", error: "stale" } });
  expect(await state()).toMatchObject({ presence: "multiple", syncFiles: false, linked: true });
  expect(await state()).not.toHaveProperty("syncError");
  await executeWorkLocationCommand({ ...link, syncFiles: true }, deps);
  const first = reconcileWorkLocations(deps);
  expect((await state()).presence).toBe("syncing");
  wait.resolve();
  await first;
  expect(await state()).toMatchObject({ presence: "synced", syncFiles: true });
  transfer.mockRejectedValueOnce(new Error("conflict"));
  await reconcileWorkLocations(deps);
  expect(await state()).toMatchObject({ presence: "blocked", syncError: "conflict" });
  for (let tick = 0; tick < 4; tick++) await reconcileWorkLocations(deps);
  await executeWorkLocationCommand({ kind: "pause_sync", sourceProjectId: local.projectId }, deps);
  expect(useWorkActivity.getState()[saved.key]).toBeUndefined();
  expect(await state()).not.toHaveProperty("syncError");
  expect(await state()).toMatchObject({ presence: "multiple", syncPaused: true, syncFiles: false, linked: true });
  expect(fixtures.settings.rubatoWorkLocations).toEqual([saved]);
  await reconcileWorkLocations(deps);
  expect(transfer).toHaveBeenCalledTimes(2);
  await executeWorkLocationCommand({ kind: "resume_sync", sourceProjectId: local.projectId }, deps);
  expect(fixtures.settings.rubatoPausedWorkSync).toEqual([]);
  expect(fixtures.settings.rubatoWorkLocations).toEqual([{ ...saved, syncFiles: true }]);
  await reconcileWorkLocations(deps);
  expect(transfer).toHaveBeenCalledTimes(3);
  await executeWorkLocationCommand({ kind: "pause_sync", sourceProjectId: local.projectId }, deps);
  await executeWorkLocationCommand({ ...link, operation: "sync" }, deps);
  expect(await state()).toMatchObject({ presence: "synced", syncPaused: false, syncFiles: true });
  expect(syncMemory).toHaveBeenCalledTimes(2);
  await executeWorkLocationCommand({ kind: "reset_work_location", sourceProjectId: local.projectId }, deps);
  await executeWorkLocationCommand({ ...link, operation: "sync" }, deps);
  expect(fixtures.settings.rubatoWorkLocations).toEqual([]);
  expect(syncMemory).toHaveBeenCalledTimes(3);
  expect(transfer).toHaveBeenCalledTimes(5);
  useWorkActivity.setState({}, true);
});

it("lets the user pause a linked Git conflict in Korean without unlinking memory", async () => {
  fixtures.settings = DEFAULT_CLIENT_SETTINGS;
  const original = fixtures.projects;
  fixtures.projects = original.map(p => ({ ...p, repositoryIdentity: { canonicalKey: "github.com/example/book" } })) as never;
  const transfer = vi.fn().mockRejectedValue(new Error("Git HEAD differs between project folders."));
  const deps = {
    primaryEnvironmentId: () => "mac", environments: () => fixtures.devices,
    projects: () => fixtures.projects as never, createProject: fixtures.create, transfer, canOperate: () => true,
  };
  fixtures.post.mockClear();
  try {
    await setUiLanguage("ko");
    await executeWorkLocationCommand({ kind: "link_work_location", syncFiles: true,
      sourceProjectId: local.projectId, targetProjectId: remote.projectId, targetEnvironmentId: remote.environmentId },
      { ...deps, syncMemory: vi.fn() });
    await reconcileWorkLocations(deps);
    await using screen = await render(<RubatoWorkLocationsHost />, { router: false });
    await act(() => openWorkLocations(local));
    await expect.element(page.getByRole("alert")).toBeVisible();
    expect(page.getByRole("alert").element().textContent ?? "").toMatch(/[가-힣]/);
    await page.getByRole("button", { name: uiText("Pause automatic sync") }).click();
    await expect.poll(() => fixtures.settings?.rubatoPausedWorkSync).toHaveLength(1);
    await reconcileWorkLocations(deps);
    expect(transfer).toHaveBeenCalledTimes(1);
    expect(fixtures.post).not.toHaveBeenCalled();
    await act(() => openWorkLocations(local));
    const resumeLabel = uiText("Resume sync");
    await expect.element(page.getByRole("button", { name: resumeLabel })).toBeEnabled();
    fixtures.post.mockRejectedValueOnce(new Error("Project file conflict: src/read me.ts"));
    await page.getByRole("button", { name: resumeLabel }).click();
    await expect.poll(() => page.getByRole("alert").element().textContent ?? "").toContain("src/read me.ts");
    expect(fixtures.settings.rubatoWorkLocations).toHaveLength(1);
    expect(fixtures.settings.rubatoPausedWorkSync).toHaveLength(1);
  } finally {
    await act(() => openWorkLocations(null));
    await setUiLanguage("en");
    fixtures.projects = original;
    useWorkActivity.setState({}, true);
  }
});

it("keeps an explicit memory link intact when a scheduled transfer stops and is retried", async () => {
  fixtures.settings = DEFAULT_CLIENT_SETTINGS;
  const transfer = vi.fn().mockRejectedValueOnce(new Error("Project transfer exceeds 64 MiB."));
  const syncMemory = vi.fn();
  const deps = {
    primaryEnvironmentId: () => "linux", environments: () => fixtures.devices,
    projects: () => fixtures.projects as never, createProject: fixtures.create, transfer, syncMemory, canOperate: () => true,
  };
  const link = { kind: "link_work_location", sourceEnvironmentId: local.environmentId,
    sourceProjectId: local.projectId, targetProjectId: remote.projectId, targetEnvironmentId: remote.environmentId } as const;
  await executeWorkLocationCommand(link, deps);
  const previous = fixtures.settings.rubatoWorkLocations;
  expect(previous[0]?.members).toEqual([local, remote]);
  await reconcileWorkLocations(deps);
  await reconcileWorkLocations(deps);
  expect(transfer).toHaveBeenCalledTimes(1);
  expect(transfer.mock.calls[0]![0].environmentId).toBe(local.environmentId);
  await executeWorkLocationCommand({ ...link, operation: "sync" }, deps);
  await reconcileWorkLocations(deps);
  expect(transfer).toHaveBeenCalledTimes(3);
  expect(syncMemory).toHaveBeenCalledTimes(1);
  expect(fixtures.settings.rubatoWorkLocations).toEqual(previous);
  useWorkActivity.setState({}, true);
});

it("routes a desktop path to WSL, verifies the move before registration and retains the original model", async () => {
  fixtures.settings = DEFAULT_CLIENT_SETTINGS;
  const [mac, linux] = fixtures.devices;
  const desktop = { environmentId: "windows", label: "Studio", connection: { phase: "connected" },
    serverConfig: { environment: { platform: { os: "windows" }, desktopHostScope: "machine" } } };
  const wsl = { ...linux!, label: "Studio WSL (Ubuntu)", serverConfig: { environment: {
    ...linux!.serverConfig.environment, desktopHostScope: "machine", wslDistro: "Ubuntu" } } };
  const model = { instanceId: "original", model: "selected" };
  const projects = [{ ...fixtures.projects[0]!, repositoryIdentity: { canonicalKey: "github.com/example/book" }, defaultModelSelection: model }];
  const wait = Promise.withResolvers<void>();
  const createProject = vi.fn().mockResolvedValue({ _tag: "Success" });
  const transfer = vi.fn().mockReturnValueOnce(wait.promise);
  const deps = {
    primaryEnvironmentId: () => "mac", environments: () => [mac!, desktop, wsl],
    projects: () => projects as never, createProject, transfer, canOperate: () => true,
    waitForProject: async () => {
      const { environmentId, input } = createProject.mock.calls[0]![0];
      projects.push({ ...projects[0]!, id: input.projectId, environmentId, workspaceRoot: input.workspaceRoot });
      return projects.at(-1) as never;
    },
  };
  const command = { kind: "link_work_location", operation: "move", sourceProjectId: local.projectId,
    targetEnvironmentId: "Studio", targetWorkspaceRoot: "/home/reader/New" } as const;
  try {
    const move = executeWorkLocationCommand(command, deps);
    expect(transfer).toHaveBeenCalledWith(projects[0], { environmentId: "linux", workspaceRoot: command.targetWorkspaceRoot }, "move");
    expect(Object.values(useWorkActivity.getState()).some(value => value?.state === "moving")).toBe(true);
    expect(createProject).not.toHaveBeenCalled();
    wait.reject(new Error("changed during transfer"));
    await expect(move).rejects.toThrow("changed during transfer");
    expect(fixtures.settings.rubatoWorkLocations).toHaveLength(0);
    expect(createProject).not.toHaveBeenCalled();
    await executeWorkLocationCommand(command, deps);
    expect(createProject.mock.calls[0]![0].input.defaultModelSelection).toEqual(model);
    expect(fixtures.settings.rubatoWorkLocations[0]?.syncFiles).toBe(true);
    expect(fixtures.settings.rubatoWorkLocations[0]?.preferred.environmentId).toBe("linux");
    expect(fixtures.settings.rubatoWorkLocations[0]?.members[0]).toEqual(local);
  } finally {
    useWorkActivity.setState({}, true);
  }
});

it("links an existing folder without cloning, selects the default, and keeps the draft override separate", async () => {
  fixtures.settings = DEFAULT_CLIENT_SETTINGS;
  fixtures.post.mockClear();
  const choose = vi.fn();
  const reopenEmptyDraft = vi.fn();
  const screenFor = (linked: boolean) => <>
    <BranchToolbarEnvironmentSelector environmentId={linked ? remote.environmentId : local.environmentId} envLocked={false}
      manageLocations={() => openWorkLocations(local, reopenEmptyDraft)} onEnvironmentChange={choose}
      availableEnvironments={[
        { ...local, label: "MacBook", machine: "laptop", isPrimary: true },
        ...(linked ? [{ ...remote, label: "Studio · WSL", machine: "linux" as const, isPrimary: false }] : []),
      ]} />
    <RubatoWorkLocationsHost />
  </>;
  await using screen = await render(screenFor(false), { router: false });
  const trigger = screen.getByRole("combobox", { name: "Run on" });
  await trigger.click();
  await page.getByRole("option", { name: "Manage work locations…" }).click();
  await page.getByRole("button", { name: "/home/reader/Writing" }).click();
  await expect.element(page.getByRole("button", { name: "Link as default" })).toBeEnabled();
  await setUiLanguage("ko");
  await expect.element(page.getByRole("button", { name: "기본 위치로 연결하기" })).toBeEnabled();
  await expect.element(page.getByRole("dialog")).toHaveAccessibleDescription("Writing");
  if (import.meta.env.VITE_RUBATO_LOCATION_CAPTURE) {
    for (const [theme, appearance, width] of [["ocean", "light", 700], ["ocean", "dark", 700], ["dusk", "dark", 375]] as const) {
      document.documentElement.classList.toggle("dark", appearance === "dark");
      applyThemePalette(theme, appearance);
      await page.viewport(width, 620);
      await expect.element(page.getByText("기존 폴더 연결")).toBeVisible();
      await page.screenshot({ path: `rb-location-${theme}-${appearance}.png` });
    }
  }
  await setUiLanguage("en");
  await page.getByRole("button", { name: "Link as default" }).click();
  await expect.poll(() => fixtures.settings?.rubatoWorkLocations[0]?.preferred).toEqual(remote);
  const id = fixtures.settings.rubatoWorkLocations[0]!.key;
  expect(fixtures.post.mock.calls.map(([env, , action, body]) => [env, action, body.projects])).toEqual([
    ["mac", "work-link", [{ id, cwd: "/Users/reader/Writing" }]],
    ["linux", "work-link", [{ id, cwd: "/home/reader/Writing" }]],
  ]);
  expect(fixtures.settings.rubatoWorkLocations[0]?.members).toEqual([local, remote]);
  expect(reopenEmptyDraft).toHaveBeenCalledWith(remote);
  expect(fixtures.create).not.toHaveBeenCalled();
  await screen.rerender(screenFor(true));
  await trigger.click();
  await expect.element(page.getByRole("option", { name: /Studio/ })).toBeVisible();
  if (import.meta.env.VITE_RUBATO_LOCATION_CAPTURE) {
    await setUiLanguage("ko");
    await expect.element(page.getByText("작업 위치 관리하기…")).toBeVisible();
    await page.screenshot({ path: "rb-location-draft.png" });
    await setUiLanguage("en");
  }
  await page.getByRole("option", { name: /MacBook/ }).click();
  expect(choose).toHaveBeenCalledWith(local.environmentId);
  expect(fixtures.settings.rubatoWorkLocations[0]?.preferred).toEqual(remote);
  await act(() => openWorkLocations(local));
  await expect.element(page.getByRole("button", { name: /Studio/ })).toHaveAttribute("aria-pressed", "true");
  if (import.meta.env.VITE_RUBATO_LOCATION_CAPTURE) {
    await page.viewport(700, 620);
    await setUiLanguage("ko");
    await expect.element(page.getByText("새 대화 기본 위치")).toBeVisible();
    await page.screenshot({ path: "rb-location-default.png" });
    await setUiLanguage("en");
  }
  await act(() => openWorkLocations(null));
  fixtures.devices[1]!.connection.phase = "disconnected";
  await act(() => openWorkLocations(local));
  await expect.element(page.getByRole("alert")).toBeVisible();
  await expect.element(page.getByRole("button", { name: /Studio/ })).toBeDisabled();
  await setUiLanguage("ko");
  await expect.element(page.getByText("기본 작업 위치를 사용할 수 없습니다.")).toBeVisible();
  await expect.element(page.getByText("기기를 다시 연결하거나 다른 기본 위치를 선택하세요.")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "연결 초기화하기" })).toBeVisible();
  if (import.meta.env.VITE_RUBATO_LOCATION_CAPTURE) {
    await page.screenshot({ path: "rb-location-offline.png" });
  }
  await setUiLanguage("en");
  await page.getByRole("button", { name: /MacBook/ }).click();
  await expect.poll(() => fixtures.settings?.rubatoWorkLocations[0]?.preferred).toEqual(local);
  expect(fixtures.post).toHaveBeenCalledTimes(2);
  const linked = fixtures.settings.rubatoWorkLocations;
  expect(linked[0]?.members).toEqual([local, remote]);
  await act(() => openWorkLocations(local));
  await page.getByRole("button", { name: "Reset links" }).click();
  await expect.element(page.getByRole("alert")).toHaveTextContent("Check the folder and device connection.");
  expect(fixtures.settings.rubatoWorkLocations).toEqual(linked);
  expect(fixtures.post).toHaveBeenCalledTimes(2);
  fixtures.devices[1]!.connection.phase = "connected";
  await page.getByRole("button", { name: "Reset links" }).click();
  await expect.poll(() => fixtures.settings?.rubatoWorkLocations).toEqual([]);
  expect(fixtures.post.mock.calls.slice(-2).map(([env, , , body]) => [env, body.projects])).toEqual([["mac", []], ["linux", []]]);
});

it("a Git match alone shares nothing; selecting an explicit default links only that checkout", async () => {
  fixtures.settings = DEFAULT_CLIENT_SETTINGS;
  fixtures.post.mockClear();
  const original = fixtures.projects;
  const git = { canonicalKey: "github.com/example/book", provider: "github", owner: "example", name: "book" };
  fixtures.projects = [original[1]!, { ...original[1]!, environmentId: "other" }, original[0]!]
    .map((project) => ({ ...project, repositoryIdentity: git })) as unknown as typeof original;
  try {
    const opened = vi.fn();
    await using screen = await render(<RubatoWorkLocationsHost />, { router: false });
    await act(() => openWorkLocations(local, opened));
    const studio = page.getByRole("button", { name: /Studio/ });
    await expect.element(studio).toBeEnabled();
    expect(fixtures.post).not.toHaveBeenCalled();
    fixtures.persist.mockRejectedValueOnce(new Error("Project settings changed. Try again."));
    await studio.click();
    await expect.element(page.getByRole("alert")).toHaveTextContent("Project settings changed. Try again.");
    expect(fixtures.settings.rubatoWorkLocations).toEqual([]);
    expect(opened).not.toHaveBeenCalled();
    expect(fixtures.post.mock.calls.map(([, , , body]) => body.projects.length)).toEqual([1, 1, 0, 0]);
    await studio.click();
    await expect.poll(() => opened.mock.calls.length).toBe(1);
    expect(fixtures.settings.rubatoWorkLocations[0]?.members).toEqual([local, remote]);
    expect(fixtures.post.mock.calls.slice(-2).map(([env]) => env)).toEqual(["mac", "linux"]);
  } finally {
    fixtures.projects = original;
    await act(() => openWorkLocations(null));
  }
});

it("registers an unlisted folder only if it exists on the selected host", async () => {
  fixtures.devices[1]!.connection.phase = "connected";
  fixtures.settings = DEFAULT_CLIENT_SETTINGS;
  fixtures.create.mockResolvedValue({ _tag: "Success" });
  await using screen = await render(<RubatoWorkLocationsHost />, { router: false });
  await act(() => openWorkLocations(local));
  const input = page.getByRole("textbox", { name: "Folder path on this device" });
  const link = page.getByRole("button", { name: "Link as default" });
  await input.fill("/missing");
  await expect.element(link).toBeDisabled();
  await setUiLanguage("ko");
  await expect.element(page.getByRole("button", { name: "프로젝트 옮기기" })).toBeEnabled();
  await expect.element(page.getByText("기존 폴더의 전체 경로를 입력하세요.")).not.toBeInTheDocument();
  await setUiLanguage("en");
  await input.fill("/srv/existing folder");
  await link.click();
  await expect.poll(() => fixtures.settings?.rubatoWorkLocations[0]?.preferred.environmentId).toBe(remote.environmentId);
  expect(fixtures.create).toHaveBeenCalledWith({
    environmentId: remote.environmentId, input: expect.objectContaining({
      workspaceRoot: "/srv/existing folder", createWorkspaceRootIfMissing: false,
    }),
  });
});

it("executes agent work-location commands to list, auto-register/link with memory sync, and reset without GUI clicks", async () => {
  fixtures.devices[1]!.connection.phase = "connected";
  fixtures.settings = DEFAULT_CLIENT_SETTINGS;
  fixtures.post.mockClear();
  fixtures.create.mockClear();
  fixtures.create.mockResolvedValue({ _tag: "Success" });
  const deps = {
    primaryEnvironmentId: () => "mac",
    environments: () => fixtures.devices,
    projects: () => fixtures.projects as never,
    createProject: (args: Parameters<typeof fixtures.create>[0]) => fixtures.create(args),
    waitForProject: async () => {
      const call = fixtures.create.mock.calls.at(-1)![0];
      const created = {
        id: call.input.projectId,
        environmentId: call.environmentId,
        title: call.input.title,
        workspaceRoot: call.input.workspaceRoot,
        isScratch: false,
        archivedAt: null,
        repositoryIdentity: null,
        defaultModelSelection: null,
        scripts: [],
      };
      fixtures.projects = [...fixtures.projects, created as never];
      return created as never;
    },
    canOperate: () => true,
  };
  const original = fixtures.projects;
  try {
    const listed = await executeWorkLocationCommand({ kind: "list_work_locations" }, deps) as {
      primaryEnvironmentId: string;
      environments: Array<{ environmentId: string; label: string }>;
      projects: Array<{ projectId: string }>;
    };
    expect(listed.primaryEnvironmentId).toBe("mac");
    expect(listed.environments.map((e) => e.environmentId)).toEqual(["mac", "linux"]);
    expect(listed.projects.some((p) => p.projectId === fixtures.projects[0]!.id)).toBe(true);

    const linked = await executeWorkLocationCommand({
      kind: "link_work_location",
      sourceWorkspaceRoot: fixtures.projects[0]!.workspaceRoot,
      targetEnvironmentId: fixtures.devices[1]!.label,
      targetWorkspaceRoot: "/srv/book-remote",
    }, deps) as { createdRemoteProject: boolean; memorySynced: boolean; target: { workspaceRoot: string } };
    expect(linked.createdRemoteProject).toBe(true);
    expect(linked.memorySynced).toBe(true);
    expect(linked.target.workspaceRoot).toBe("/srv/book-remote");
    expect(fixtures.settings?.rubatoWorkLocations[0]?.preferred.environmentId).toBe("linux");
    expect(fixtures.post.mock.calls.slice(-2).map(([env, , action]) => [env, action])).toEqual([
      ["mac", "work-link"],
      ["linux", "work-link"],
    ]);

    const reset = await executeWorkLocationCommand({
      kind: "reset_work_location",
      sourceWorkspaceRoot: fixtures.projects[0]!.workspaceRoot,
    }, deps) as { reset: boolean; memorySynced: boolean };
    expect(reset).toMatchObject({ reset: true, memorySynced: true });
    expect(fixtures.settings?.rubatoWorkLocations).toEqual([]);
  } finally {
    fixtures.projects = original;
  }
});

it("keeps folder registration open when the matching project on this device is archived", async () => {
  const original = fixtures.projects;
  const close = vi.fn();
  fixtures.projects = original.map(p => ({ ...p, workspaceRoot: "/books",
    archivedAt: p.environmentId === "mac" ? "2026-01-01T00:00:00Z" : null,
  }));
  try {
    await using screen = await render(<RegisterFolderDialog initial="mac" close={close} />);
    const path = page.getByRole("textbox", { name: uiText("Folder path on this device") });
    await path.fill("/books");
    await page.getByRole("button", { name: uiText("Register project") }).click();
    await expect.element(page.getByRole("alert")).toHaveTextContent(
      uiText("This folder belongs to an archived project. Unarchive it in project settings."),
    );
    expect(close).not.toHaveBeenCalled();
    await screen.rerender(<RegisterFolderDialog key="linux" initial="linux" close={close} />);
    await path.fill("/books");
    await page.getByRole("button", { name: uiText("Register project") }).click();
    await expect.poll(() => close.mock.calls.length).toBe(1);
  } finally {
    fixtures.projects = original;
  }
});
