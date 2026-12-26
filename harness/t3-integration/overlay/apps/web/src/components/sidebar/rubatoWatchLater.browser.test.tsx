import { type EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import { DEFAULT_CLIENT_SETTINGS, EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import korean from "@t3tools/shared/rubatoI18n.ko.json";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { useHandleNewThread } from "../../hooks/useHandleNewThread";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { useThreadRouteTarget } from "../../hooks/useThreadRouteTarget";
import appCss from "../../index.css?inline";
import { setUiLanguage } from "../../rubatoI18n";
import { useProjects, useQuietThreadShells, useServerConfigEnvironmentIds, useServerConfigs } from "../../state/entities";
import { makeThreadFixture } from "../../test-fixtures";
import { applyThemePalette } from "../../themePalette";
import Sidebar from "../Sidebar";
import { SidebarProvider } from "../ui/sidebar";

vi.mock("../../state/entities", { spy: true });
vi.mock("../../hooks/useHandleNewThread", { spy: true });
vi.mock("../../hooks/useThreadRouteTarget", { spy: true });
vi.mock(import("../../state/session"), async (original) => ({
  ...await original(),
  readEnvironmentScope: () => true,
  useEnvironmentScope: () => true,
  useEnvironmentScopeDenied: () => false,
}));
vi.mock(import("../../state/use-orchestration-command"), async (original) => ({
  ...await original(), threadTriagePermitted: () => true,
}));
vi.mock(import("./rubatoThreadFork"), async (original) => ({
  ...await original(), threadCanFork: () => true,
}));
vi.mock("./SidebarChrome", () => ({
  SidebarChromeHeader: () => null,
  SidebarChromeFooter: () => null,
}));

it("shows the Korean Watch Later drawer before pins, row actions, and a single More submenu", async () => {
  using stack = new DisposableStack();
  const style = document.createElement("style");
  style.textContent = appCss;
  document.head.append(style);
  stack.defer(() => style.remove());
  const previous = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(previous));
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, sidebarWorkingShelfEnabled: true });
  const root = document.documentElement;
  const priorStyle = root.style.cssText;
  const priorClass = root.className;
  const priorTheme = root.dataset.themeId;
  stack.defer(() => {
    root.style.cssText = priorStyle;
    root.className = priorClass;
    if (priorTheme === undefined) delete root.dataset.themeId;
    else root.dataset.themeId = priorTheme;
  });
  await using asyncStack = new AsyncDisposableStack();
  const viewport = [window.innerWidth, window.innerHeight] as const;
  await page.viewport(960, 760);
  asyncStack.defer(() => page.viewport(...viewport));
  await setUiLanguage("ko");
  asyncStack.defer(() => setUiLanguage("en"));
  const environmentId = EnvironmentId.make("local");
  const projectId = ProjectId.make("rubato-lab");
  const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  vi.mocked(useProjects).mockReturnValue([{
    environmentId, id: projectId, title: "rubato-lab", workspaceRoot: "/projects/rubato-lab",
    repositoryIdentity: null, defaultModelSelection: null, scripts: [], createdAt: at(90), updatedAt: at(3),
  }]);
  const config = {
    environment: { capabilities: { threadSettlement: true, threadSnooze: true } },
    settings: { threadGroupsEnabled: true }, providers: [],
  } as unknown as EnvironmentServerConfig;
  vi.mocked(useServerConfigs).mockReturnValue(new Map([[environmentId, config]]));
  vi.mocked(useServerConfigEnvironmentIds).mockReturnValue(new Set([environmentId]));
  vi.mocked(useThreadRouteTarget).mockReturnValue(null);
  vi.mocked(useHandleNewThread).mockReturnValue({
    activeDraftThread: null, activeThread: null, defaultProjectRef: { environmentId, projectId },
    defaultProjectFallbackReady: true, handleNewThread: vi.fn(), routeDraftId: null, routeThreadRef: null,
  });
  const row = (id: string, title: string, minutes: number) => ({
    ...makeThreadFixture({ environmentId, projectId, id: ThreadId.make(id), title }),
    createdAt: at(minutes), updatedAt: at(minutes), latestUserMessageAt: at(minutes),
  });
  const active = row("active", "제미나이 쿼터 조사", 12);
  vi.mocked(useQuietThreadShells).mockReturnValue([
    { ...row("later", "스크롤 속도 맞추기", 40), watchLater: true },
    { ...row("later2", "모바일에서 긴 대화 제목이 한 줄에 들어오는지 확인하기", 50), watchLater: true },
    { ...row("later3", "테마 색상 비교", 55), watchLater: true },
    { ...row("pinned", "모바일 알림 실험", 20), pinnedAt: at(20) },
    active,
    { ...row("working", "사이드바 스레드 UX 재구성", 4), runtime: {
      status: "running", activeRunId: null, providerInstanceId: ProviderInstanceId.make("codex"),
      providerName: "Codex", lastError: null, updatedAt: at(1),
    } },
    { ...row("settled", "앱 아이콘 다듬기", 60), settledOverride: "settled", settledAt: at(30) },
  ]);
  await using screen = await render(
    <SidebarProvider>
      <div className="flex h-screen w-72 flex-col overflow-hidden bg-sidebar text-sidebar-foreground">
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </div>
    </SidebarProvider>, { locale: "ko" },
  );
  const drawer = screen.getByTestId("sidebar-watch-later-toggle");
  await expect.element(drawer).toHaveTextContent("나중에 보기 (3)");
  await expect.element(drawer).toHaveAttribute("aria-expanded", "false");
  const pin = screen.getByText("모바일 알림 실험").first();
  await expect.element(pin).toBeVisible();
  expect(drawer.element().getBoundingClientRect().top).toBeLessThan(pin.element().getBoundingClientRect().top);
  const title = screen.getByText(active.title).first();
  await expect.element(title).toBeVisible();
  for (const name of ["working", "settled"]) {
    const shelf = screen.getByTestId(`sidebar-${name}-shelf-toggle`);
    if (shelf.element().getAttribute("aria-expanded") !== "true") await userEvent.click(shelf);
  }
  await expect.element(screen.getByText("사이드바 스레드 UX 재구성").first()).toBeVisible();
  await expect.element(screen.getByText("앱 아이콘 다듬기").first()).toBeVisible();
  for (const [theme, mode] of [["ocean", "light"], ["ocean", "dark"], ["dusk", "dark"]] as const) {
    root.classList.toggle("dark", mode === "dark");
    applyThemePalette(theme, mode);
    await userEvent.hover(title);
    const actions = title.element().closest("[data-thread-item]")!;
    for (const label of ["나중에 보기", korean.exact["Settle"]]) {
      await vi.waitFor(() => expect(actions.querySelector(`[aria-label="${label}"]`)).toBeTruthy());
    }
    if (import.meta.env.VITE_RUBATO_SCREENSHOTS) {
      await document.fonts.ready;
      await page.screenshot({ path: `rubato-${theme}-${mode}-hover.png` });
    }
    await userEvent.click(title, { button: "right" });
    await expect.element(page.getByRole("menuitem", { name: "나중에 보기" })).toBeVisible();
    expect(Array.from(document.querySelectorAll('[role="menuitem"]'), (el) => el.textContent?.trim()))
      .toEqual([korean.exact["Settle"], "나중에 보기", "고정", "이름 바꾸기", korean.exact["Fork thread"], "더보기", "아카이브"]);
    if (import.meta.env.VITE_RUBATO_SCREENSHOTS) {
      await document.fonts.ready;
      await page.screenshot({ path: `rubato-${theme}-${mode}-menu.png` });
    }
    await userEvent.keyboard("{Escape}");
    await userEvent.hover(drawer);
  }
  await userEvent.click(drawer);
  const savedTitle = screen.getByText("스크롤 속도 맞추기").first();
  await expect.element(savedTitle).toBeVisible();
  const children = Array.from(screen.container.querySelectorAll('[data-sidebar-section="watchLater"]'));
  expect(children).toHaveLength(3);
  const activeRow = title.element().closest("[data-sidebar-row]")!.getBoundingClientRect();
  for (const [index, child] of children.entries()) {
    const surface = child.querySelector('[data-testid="sidebar-row-outline"]')!;
    const box = surface.getBoundingClientRect();
    expect(box.left).toBeGreaterThan(activeRow.left);
    expect(box.height).toBeLessThan(activeRow.height);
    expect(box.height).toBeLessThanOrEqual(36);
    const rail = child.querySelector(":scope > span[aria-hidden]")!;
    expect(rail.getBoundingClientRect().width).toBeGreaterThan(0);
    expect(rail.children).toHaveLength(index === children.length - 1 ? 1 : 2);
  }
  expect(pin.element().closest("[data-thread-item]")!.getBoundingClientRect().top -
    children.at(-1)!.getBoundingClientRect().bottom).toBeGreaterThanOrEqual(8);
  for (const mode of ["light", "dark"] as const) {
    root.classList.toggle("dark", mode === "dark");
    applyThemePalette("ocean", mode);
    await userEvent.hover(savedTitle);
    const quick = savedTitle.element().closest("[data-thread-item]")!
      .querySelector("[data-rubato-thread-actions]")!;
    await vi.waitFor(() => expect(getComputedStyle(quick).opacity).toBe("1"));
    expect(Array.from(quick.querySelectorAll("button"), (button) => button.getAttribute("aria-label")))
      .toEqual(["나중에 보기 해제", korean.exact["Settle"]]);
    if (import.meta.env.VITE_RUBATO_SCREENSHOTS) {
      await document.fonts.ready;
      await page.screenshot({ path: `rubato-expanded-${mode}.png` });
    }
  }
  await userEvent.click(savedTitle, { button: "right" });
  await expect.element(page.getByRole("menuitem", { name: "나중에 보기 해제" })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await userEvent.dblClick(savedTitle);
  await vi.waitFor(() => expect(
    Array.from(screen.container.querySelectorAll("input"), (field) => field.value),
  ).toContain("스크롤 속도 맞추기"));
  await userEvent.keyboard("{Escape}");
  await userEvent.click(drawer);
  await userEvent.dblClick(title);
  await vi.waitFor(() => expect(
    Array.from(screen.container.querySelectorAll("input"), (field) => field.value),
  ).toContain(active.title));
});
