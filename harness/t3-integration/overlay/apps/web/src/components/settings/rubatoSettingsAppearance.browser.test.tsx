import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { useState } from "react";

import { act, render } from "../../../test/render";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import {
  __resetClientSettingsPersistenceForTests,
  __setClientSettingsForTests,
  useClientSettings,
} from "../../hooks/useSettings";
import { useRubatoWindowMaterialSync } from "../../rubatoWindowMaterial";
import { SidebarMaterialSettingsRow } from "./RubatoSidebarMaterialRow";
import { ThemeLibrary } from "./ThemeSettings";
import { useThemeEditorStore } from "./themeEditorStore";

vi.hoisted(() => {
  (window as unknown as { rubatoWindowMaterial?: { argument: string } }).rubatoWindowMaterial = {
    argument: "--rubato-window-material=opaque;opaque,vibrancy,liquid-glass;vibrancy",
  };
});
vi.mock("../../hooks/useEnvironmentTheme", () => ({
  useEnvironmentThemeDefinitions: () => [],
}));

function prepareClientSettings(sidebarMaterial?: "opaque" | "vibrancy" | "liquid-glass") {
  __resetClientSettingsPersistenceForTests();
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    ...(sidebarMaterial === undefined ? {} : { sidebarMaterial }),
  });
  return {
    [Symbol.dispose]() {
      __resetClientSettingsPersistenceForTests();
      delete document.documentElement.dataset.windowMaterial;
    },
  };
}

function MaterialProbe() {
  useRubatoWindowMaterialSync();
  const material = useClientSettings((settings) => settings.sidebarMaterial);
  return <output data-material-saved="">{material ?? "unset"}</output>;
}

describe("Sidebar material setting", () => {
  it("switches between opaque and macOS material live and asks for a restart to enter or leave Liquid Glass", async () => {
    using _settings = prepareClientSettings("opaque");
    await using _screen = await render(
      <>
        <SidebarMaterialSettingsRow />
        <MaterialProbe />
      </>,
    );
    const trigger = page.getByRole("combobox", { name: "Sidebar material" });
    await expect.element(trigger).toHaveTextContent("Opaque");
    expect(document.documentElement.dataset.windowMaterial).toBe("opaque");

    await trigger.click();
    await page.getByRole("option", { name: /^macOS material/ }).click();
    await expect.element(trigger).toHaveTextContent("macOS material");
    await vi.waitFor(() => expect(document.documentElement.dataset.windowMaterial).toBe("vibrancy"));
    await expect.element(page.getByText("Restart Rubato to apply.")).not.toBeInTheDocument();

    await trigger.click();
    await page.getByRole("option", { name: /^Liquid Glass/ }).click();
    await expect.element(trigger).toHaveTextContent("Liquid Glass");
    await expect.element(page.getByText("Restart Rubato to apply.")).toBeVisible();
    // Liquid Glass waits for the next launch: the window goes back to the material it was made with.
    expect(document.documentElement.dataset.windowMaterial).toBe("opaque");
  });

  it("shows the machine fallback when nothing is saved and keeps it while leaving a saved value available", async () => {
    using _settings = prepareClientSettings(undefined);
    await using _screen = await render(<SidebarMaterialSettingsRow />);
    const trigger = page.getByRole("combobox", { name: "Sidebar material" });
    await expect.element(trigger).toHaveTextContent("macOS material");
    await trigger.click();
    await expect.element(page.getByRole("option", { name: "macOS material (default)" })).toBeVisible();
  });

  it("returns to opaque from Liquid Glass with an explicit restart notice", async () => {
    using _settings = prepareClientSettings("liquid-glass");
    const saved = page.getByRole("combobox", { name: "Sidebar material" });
    await using _screen = await render(<SidebarMaterialSettingsRow />);
    await expect.element(saved).toHaveTextContent("Liquid Glass");
    await expect.element(page.getByText("Restart Rubato to apply.")).toBeVisible();
    await saved.click();
    await page.getByRole("option", { name: "Opaque" }).click();
    await expect.element(saved).toHaveTextContent("Opaque");
    await expect.element(page.getByText("Restart Rubato to apply.")).not.toBeInTheDocument();
  });
});

function ThemeHarness({ onTheme, onMode }: { onTheme: (theme: string) => void; onMode: (mode: string) => void }) {
  const [theme, setTheme] = useState("ocean");
  const [mode, setMode] = useState<"system" | "light" | "dark">("light");
  const [importOpen, setImportOpen] = useState(false);
  return (
    <ThemeLibrary
      appearanceMode={mode}
      customThemes={[]}
      initialAppearance="light"
      isImportOpen={importOpen}
      onImportOpenChange={setImportOpen}
      refreshTheme={() => {}}
      setAppearanceMode={(next) => {
        onMode(next);
        setMode(next);
        return true;
      }}
      setTheme={(next) => {
        onTheme(next);
        setTheme(next);
        return true;
      }}
      setThemeHalf={() => true}
      theme={theme}
      themeHalves={null}
    />
  );
}

describe("Theme library toggles and dialog", () => {
  it("switches appearance mode and theme through the real controls, including randomized picks", async () => {
    const picked: string[] = [];
    const modes: string[] = [];
    await using screen = await render(
      <ThemeHarness onTheme={(theme) => picked.push(theme)} onMode={(mode) => modes.push(mode)} />,
    );
    await expect.element(page.getByRole("button", { name: "Use light mode" })).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "Use dark mode" }).click();
    await expect.element(page.getByRole("button", { name: "Use dark mode" })).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "Follow the system appearance" }).click();
    await expect
      .element(page.getByRole("button", { name: "Follow the system appearance" }))
      .toHaveAttribute("aria-pressed", "true");
    expect(modes).toEqual(["dark", "system"]);

    const labels = ["Ink", "Ocean Reverse", "Nocturne", "Manuscript", "Studio", "Dusk", "Moss", "Garnet"];
    let seed = 11;
    for (let index = 0; index < 14; index += 1) {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      const label = labels[seed % labels.length]!;
      const button = page.getByRole("button", { name: new RegExp(`^Use ${label} theme`) });
      await button.click();
      await vi.waitFor(() => expect(picked.at(-1)).toBeTruthy());
      await expect
        .element(page.getByRole("button", { name: new RegExp(`^Use ${label} theme`) }))
        .toHaveAttribute("aria-pressed", "true");
    }
    expect(picked.length).toBe(14);
    expect(picked.every((id) => typeof id === "string" && id.length > 0)).toBe(true);
  });

  it("opens the add-theme modal, validates bad JSON in place, and closes with Escape returning focus", async () => {
    await using screen = await render(<ThemeHarness onTheme={() => {}} onMode={() => {}} />);
    const openButton = page.getByRole("button", { name: "Add theme" });
    await openButton.click();
    const dialog = page.getByRole("dialog");
    await expect.element(dialog).toBeVisible();
    const input = page.getByRole("textbox", { name: "Theme JSON" });
    const submit = dialog.getByRole("button", { name: "Add theme" });
    await expect.element(submit).toBeDisabled();
    await input.fill("{ not valid json");
    await expect.element(submit).not.toBeDisabled();
    await submit.click();
    await expect.element(dialog).toBeVisible();
    await input.fill("{");
    await userEvent.keyboard("{Escape}");
    await expect.element(dialog).not.toBeInTheDocument();
    await expect.element(openButton).toHaveFocus();

    // The editor button writes the editor store session instead of leaving the page.
    await page.getByRole("button", { name: "Create theme" }).click();
    expect(useThemeEditorStore.getState().session?.initialAppearance).toBe("light");
    useThemeEditorStore.getState().closeThemeEditor();
  });
});
