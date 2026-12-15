import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";
import { SettingsScopeSentence } from "./SettingsScopeSentence";
import { RUBATO_SETTINGS_DEVICE_ONLY_PATHS } from "./rubatoSettingsRegistry";
import { RubatoSectionSizesSection } from "./RubatoSectionSizes";
import {
  SECTION_PARTS,
  SECTION_SCALE_STORAGE_KEY,
  SECTION_SCALE_DEFAULT,
  sectionScaleVariable,
} from "../sidebar/rubatoSectionScale.logic";

const scopeState = vi.hoisted(() => ({
  pathname: "/settings/sidebar",
  scope: {
    search: {},
    scope: { kind: "all" },
    groups: [],
    singleEnvironment: false,
    connectedEnvironments: [],
    targets: [],
    target: null,
    selectScope: () => {},
  } as unknown,
}));

vi.mock("./SettingsScopeContext", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./SettingsScopeContext")>();
  return { ...actual, useOptionalSettingsScope: () => scopeState.scope };
});
vi.mock("./useRenderedSettingsPathname", () => ({
  useRenderedSettingsPathname: () => scopeState.pathname,
}));
vi.mock("../../state/environments", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../state/environments")>();
  return { ...actual, useEnvironments: () => ({ environments: [] }) };
});

describe("Settings scope sentence on Rubato's pages", () => {
  it("hides the scope sentence on every device-only page and shows it on a scoped page", async () => {
    const deviceOnly = [
      ...RUBATO_SETTINGS_DEVICE_ONLY_PATHS,
      "/settings/general",
      "/settings/appearance",
      "/settings/about",
    ];
    await using screen = await render(<SettingsScopeSentence />);
    for (const pathname of deviceOnly) {
      scopeState.pathname = pathname;
      await screen.rerender(<SettingsScopeSentence />);
      expect(screen.container.textContent ?? "", pathname).not.toContain("Applying settings for");
    }
    scopeState.pathname = "/settings/sidebar";
    await screen.rerender(<SettingsScopeSentence />);
    expect(screen.container.textContent).toContain("Applying settings for");
  });
});

describe("Section sizes sliders", () => {
  it("moves each part's slider, saves the scale and writes the CSS variable, then resets", async () => {
    localStorage.removeItem(SECTION_SCALE_STORAGE_KEY);
    using _cleanup = { [Symbol.dispose]: () => localStorage.removeItem(SECTION_SCALE_STORAGE_KEY) };
    await using screen = await render(<RubatoSectionSizesSection />);

    const sliders = SECTION_PARTS.map((part) =>
      screen.container.querySelector<HTMLInputElement>(`#section-size-${part.id}`),
    );
    for (const [index, part] of SECTION_PARTS.entries()) {
      const slider = sliders[index]!;
      expect(slider, part.id).not.toBeNull();
      expect(slider.type).toBe("range");
      expect(slider.value).toBe(String(SECTION_SCALE_DEFAULT));
      await expect.element(page.getByRole("slider", { name: `${part.label} size` })).toHaveValue(
        String(SECTION_SCALE_DEFAULT),
      );
    }

    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    for (const [index, part] of SECTION_PARTS.entries()) {
      const value = index % 2 === 0 ? 120 : 90;
      const slider = sliders[index]!;
      await act(() => {
        setter.call(slider, String(value));
        slider.dispatchEvent(new Event("input", { bubbles: true }));
      });
      await vi.waitFor(() => expect(slider.value).toBe(String(value)));
      expect(screen.container.querySelector(`output[for="section-size-${part.id}"]`)?.textContent).toBe(
        `${value}%`,
      );
      const variable = sectionScaleVariable(part.id);
      expect(Number(document.documentElement.style.getPropertyValue(variable))).toBeCloseTo(value / 100, 5);
      const saved = JSON.parse(localStorage.getItem(SECTION_SCALE_STORAGE_KEY) ?? "{}");
      expect(saved[part.id]).toBe(value);
      await expect.element(page.getByRole("slider", { name: `${part.label} size` })).toHaveValue(
        String(value),
      );
    }

    // Values off the step snap to the nearest allowed percent.
    const rail = sliders[0]!;
    await act(() => {
      setter.call(rail, "137");
      rail.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await vi.waitFor(() => expect(rail.value).toBe("140"));

    rail.focus();
    await userEvent.keyboard("{ArrowLeft}");
    await vi.waitFor(() => expect(rail.value).toBe("130"));

    const resetRail = page.getByRole("button", { name: "Reset rail to default" });
    await resetRail.click();
    await vi.waitFor(() => expect(rail.value).toBe("100"));
    await expect.element(page.getByRole("button", { name: "Reset rail to default" })).not.toBeInTheDocument();

    await page.getByRole("button", { name: "Reset section sizes to default" }).click();
    await vi.waitFor(() => {
      expect(localStorage.getItem(SECTION_SCALE_STORAGE_KEY)).toBeNull();
    });
    for (const slider of sliders) expect(slider?.value).toBe(String(SECTION_SCALE_DEFAULT));
    await expect.element(page.getByRole("button", { name: "Reset section sizes to default" })).not.toBeInTheDocument();
  });
});
