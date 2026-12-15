import { createMemoryHistory } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { useRightPanelStore } from "~/rightPanelStore";
import { getRouter } from "~/router";
import { ENVIRONMENT_ID, installFakeEnvironment, threadWithHistory, type FakeDriver } from "../../../test/fakeEnvironment";
import { act, render } from "../../../test/render";

vi.mock("../../../../../packages/client-runtime/src/connection/driver.ts", async (original) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    original<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

async function openPanel(thread: ReturnType<typeof threadWithHistory>) {
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, onboardingCompletedAt: "2026-01-01T00:00:00.000Z" });
  await page.viewport(1450, 880);
  const router = getRouter(createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }));
  await router.load();
  const app = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByTestId("composer-editor")).toBeVisible();
  await act(() => useRightPanelStore.getState().show(scopeThreadRef(ENVIRONMENT_ID, thread.id)));
  await expect.element(page.getByText("Open a surface", { exact: true })).toBeVisible();
  return app;
}

it("keeps the launcher reachable on a short window and moves focus with the highlighted row", async () => {
  const thread = threadWithHistory("launcher", 2);
  using _environment = installFakeEnvironment([thread]);
  await using app = await openPanel(thread);
  await page.viewport(1450, 420);
  const launcher = app.container.querySelector<HTMLElement>("[data-surface-launcher-keys]")!;
  const buttons = launcher.querySelectorAll("button");
  const first = buttons[0]!;
  expect(first.textContent).toContain("Agents");
  launcher.scrollTop = 0;
  expect.soft(first.getBoundingClientRect().top).toBeGreaterThanOrEqual(launcher.getBoundingClientRect().top);
  first.focus();
  await userEvent.keyboard("{ArrowDown}");
  expect(document.activeElement).toBe(buttons[1]);
  await userEvent.keyboard("{ArrowUp}{Enter}");
  await expect.element(page.getByText("No agents yet")).toBeVisible();
});

it("opens Agents and Diff, switches, resizes and closes back to the launcher", async () => {
  const thread = threadWithHistory("panel-flow", 2);
  using _environment = installFakeEnvironment([thread]);
  await using app = await openPanel(thread);
  const panel = app.container.querySelector<HTMLElement>('[data-preview-panel-mode="inline"]')!;
  const handle = panel.querySelector('[role="separator"]')!;
  const width = panel.getBoundingClientRect().width;
  // Synthetic pointer events follow the native resize path except for pointer capture.
  using _capture = vi.spyOn(handle, "setPointerCapture").mockImplementation(() => {});
  const drag = (type: string, clientX: number) =>
    handle.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerId: 1, clientX }));
  await act(() => {
    drag("pointerdown", 500);
    drag("pointermove", 455);
    drag("pointerup", 455);
  });
  await vi.waitFor(() => expect(panel.getBoundingClientRect().width).toBeGreaterThan(width));
  await page.getByRole("button", { name: /^Agents/ }).click();
  await expect.element(page.getByText("No agents yet")).toBeVisible();
  await page.getByRole("button", { name: "Add panel surface" }).click();
  const menu = page.getByRole("menu");
  await expect.element(menu).toBeVisible();
  await vi.waitFor(() => expect(menu.element().contains(document.activeElement)).toBe(true));
  await userEvent.keyboard("d");
  const active = () => document.querySelector("[data-active-tab='true']");
  await vi.waitFor(() => expect(active()).toHaveTextContent("Diff"));
  await page.getByText("Agents", { exact: true }).first().click();
  await vi.waitFor(() => expect(active()).toHaveTextContent("Agents"));
  for (const name of ["Close Agents", "Close Diff"]) await page.getByRole("button", { name }).click();
  await expect.element(page.getByText("Open a surface", { exact: true })).toBeVisible();
  await page.viewport(700, 740);
  await vi.waitFor(() => expect(document.querySelector('[data-preview-panel-mode="sheet"]')).not.toBeNull());
  (page.getByRole("button", { name: /^Agents/ }).element() as HTMLElement).focus();
  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(document.querySelector("[data-surface-launcher-keys]")).toBeNull());
});
