import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { useLocation } from "@tanstack/react-router";

import "~/index.css";

import { render } from "../../../test/render";
import { SidebarProvider } from "../ui/sidebar";
import { SettingsSidebarNav } from "./SettingsSidebarNav";
import { SETTINGS_NAV_GROUPS, SETTINGS_SEARCH_ITEMS, searchSettings } from "./settingsSearch";
import { rubatoSettingsSearchItems } from "./rubatoSettingsSurface";
import { setRubatoOnboardingDismissed } from "../../state/rubatoOnboarding";

const searchState = vi.hoisted(() => ({
  items: [] as ReadonlyArray<import("./settingsSearch").SettingsSearchItem>,
  hasSecrets: true,
  hasMcp: true,
}));

vi.mock("./useAvailableSettingsSearchItems", () => ({
  useAvailableSettingsSearchItems: () => searchState.items,
  useHasSecretProvidersEnvironment: () => searchState.hasSecrets,
  useHasMcpGatewayEnvironment: () => searchState.hasMcp,
}));
vi.mock("../chat/GlobalVoiceInputIndicator", () => ({ GlobalVoiceInputIndicator: () => null }));

const availableItems = rubatoSettingsSearchItems(SETTINGS_SEARCH_ITEMS);
searchState.items = availableItems;

function LiveSettingsNav() {
  const location = useLocation();
  return <SettingsSidebarNav pathname={location.pathname} />;
}

async function mount(path = "/settings/providers", width = 1280, height = 800) {
  await page.viewport(width, height);
  const screen = await render(
    <SidebarProvider defaultOpen>
      <LiveSettingsNav />
    </SidebarProvider>,
    { router: path },
  );
  return screen;
}

function resultIds(): string[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[id^="settings-search-result-"]'), (node) =>
    node.id.replace("settings-search-result-", ""),
  );
}

describe("Rubato settings registry in the live settings sidebar", () => {
  it("switches through every sidebar tab in the registry order and highlights the active page", async () => {
    await using screen = await mount();
    const navPaths = SETTINGS_NAV_GROUPS.flatMap((group) => group.paths);
    expect(navPaths).toEqual(
      expect.arrayContaining([...new Set([
        ...SETTINGS_NAV_GROUPS.flatMap((group) => group.paths),
        "/settings/onboarding",
        "/settings/models",
        "/settings/companion",
        "/settings/prompts",
        "/settings/permissions",
        "/settings/sidebar",
        "/settings/notifications",
      ])]),
    );
    for (const path of navPaths) {
      const button = screen.container.querySelector<HTMLButtonElement>(`[data-settings-section="${path}"]`);
      expect(button, path).not.toBeNull();
      expect(button!.querySelector("svg"), `icon for ${path}`).not.toBeNull();
      button!.click();
      await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe(path));
      expect(button!.getAttribute("aria-current")).toBe("page");
    }
    // Every icon the sidebar draws is defined, including the registry's added routes.
    for (const path of navPaths) {
      expect(screen.container.querySelector(`[data-settings-section="${path}"] svg`), path).not.toBeNull();
    }
  });

  it("hides Getting started once dismissed and brings it back when shown again", async () => {
    using _reset = { [Symbol.dispose]: () => setRubatoOnboardingDismissed(false) };
    await using screen = await mount();
    expect(screen.container.querySelector('[data-settings-section="/settings/onboarding"]')).not.toBeNull();
    setRubatoOnboardingDismissed(true);
    await vi.waitFor(() =>
      expect(screen.container.querySelector('[data-settings-section="/settings/onboarding"]')).toBeNull(),
    );
    setRubatoOnboardingDismissed(false);
    await vi.waitFor(() =>
      expect(screen.container.querySelector('[data-settings-section="/settings/onboarding"]')).not.toBeNull(),
    );
  });

  it("filters real registry entries and names the tab the sidebar uses in each result subtitle", async () => {
    await using screen = await mount();
    const search = page.getByRole("combobox", { name: "Search settings" });

    await search.fill("themes");
    const themeOption = page.getByRole("option", { name: /^Themes\s*Display/ });
    await expect.element(themeOption).toBeVisible();

    await search.fill("scheduled tasks");
    await expect.element(page.getByRole("option", { name: /scheduled tasks/i })).toBeVisible();
    expect(resultIds()).toContain("rubato-scheduled-tasks");
    expect(resultIds()).not.toContain("scheduled-tasks");

    await search.fill("translation missing");
    expect(resultIds()).toEqual([]);
    await expect.element(page.getByRole("status")).toHaveTextContent("No settings found");
  });

  it("matches the real search index for random queries and keyboard navigation settles cleanly", async () => {
    await using screen = await mount();
    const search = page.getByRole("combobox", { name: "Search settings" });
    const queries = [
      "theme",
      "sidebar",
      "notifications",
      "settings",
      "model",
      "memory",
      "display",
      "voice",
      "browser",
      "scheduled",
      "통계",
      "알림",
      "sidebar material",
      "getting started",
      "projects",
      "advanced",
      "zzzz-no-match",
    ];
    let seed = 7;
    for (let round = 0; round < 24; round += 1) {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      const query = queries[seed % queries.length]!;
      await search.fill(query);
      const expected = searchSettings(query, availableItems).map((item) => item.id);
      await vi.waitFor(() => expect(resultIds()).toEqual(expected));
    }

    await search.fill("sidebar");
    const results = searchSettings("sidebar", availableItems);
    expect(results.length).toBeGreaterThan(1);
    expect(resultIds()).toEqual(results.map((item) => item.id));

    await userEvent.keyboard("{ArrowDown}");
    await expect.element(page.getByRole("option").nth(1)).toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{ArrowUp}");
    await expect.element(page.getByRole("option").nth(0)).toHaveAttribute("aria-selected", "true");
    await userEvent.keyboard("{ArrowUp}");
    await expect.element(page.getByRole("option").nth(results.length - 1)).toHaveAttribute("aria-selected", "true");

    const last = results.at(-1)!;
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe(last.to));
    expect(screen.router?.state.location.hash).toBe(last.targetId ?? last.id);
  });

  it("keeps the narrow icon rail usable: search opens over the page, result navigation clears and closes", async () => {
    const original = { width: window.innerWidth, height: window.innerHeight };
    await using _viewport = {
      [Symbol.asyncDispose]: () => page.viewport(original.width, original.height),
    };
    await using screen = await mount("/settings/providers", 360, 780);
    await expect.element(page.getByRole("button", { name: "Search settings" })).toBeVisible();
    await page.getByRole("button", { name: "Search settings" }).click();
    const search = page.getByRole("combobox", { name: "Search settings" });
    await search.fill("themes");
    await page.getByRole("option", { name: /^Themes\s*Display/ }).click();
    await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/settings/appearance"));
    // The rail collapses back and the query clears, so no hidden search stays active.
    await expect.element(search).not.toBeInTheDocument();
    expect((screen.container.querySelector('input[aria-label="Search settings"]') as HTMLInputElement).value).toBe("");
    await expect.element(page.getByRole("button", { name: "Search settings" })).toBeVisible();

    // Opening the compact search and pressing Escape (empty query) closes it back to the rail.
    await page.getByRole("button", { name: "Search settings" }).click();
    await expect.element(search).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(search).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Search settings" })).toBeVisible();
  });
});
