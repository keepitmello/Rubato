// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { RubatoScheduleSettingsPanel } from "./RubatoScheduleSettings";
import { copyFor } from "./RubatoScheduleSettings.logic";

const fixture = vi.hoisted(() => ({ language: "en", tasks: [] as object[] }));
vi.mock("../../state/entities", () => ({ useProjects: () => [] }));
vi.mock("../../state/environments", () => ({
  usePrimaryEnvironmentId: () => "local",
  useEnvironments: () => ({ environments: [{ environmentId: "local", label: "Mac", connection: { phase: "connected" } }] }),
}));
vi.mock("../../state/rubatoSchedule", () => ({
  rubatoSchedule: { list: async () => ({ revision: 1, scheduler: { running: true }, tasks: fixture.tasks }) },
}));
vi.mock("../../rubatoI18n", () => ({ uiLanguage: () => fixture.language, subscribeUiLanguage: () => () => {} }));
vi.mock("./settingsLayout", () => ({ SettingsPageContainer: ({ children }: { children: ReactNode }) => <main>{children}</main> }));

it.each(["ko", "en"] as const)("offers one create action, in the empty state or above existing tasks (%s)", async (language) => {
  fixture.language = language;
  const copy = copyFor(language);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  try {
    for (const empty of [true, false]) {
      fixture.tasks = empty ? [] : [{ id: "t", name: "Review", enabled: true, cwd: "/repo", schedule: { kind: "daily" } }];
      await act(async () => root.render(<RubatoScheduleSettingsPanel key={String(empty)} />));
      const actions = [...host.querySelectorAll("button")].filter((button) => button.textContent === copy.newTask);
      expect(actions).toHaveLength(1);
      expect(!!actions[0]?.closest("[data-rubato-page-tabs]")).toBe(!empty);
      expect(!!host.querySelector("[data-rubato-filter-bar]")).toBe(!empty);
      expect(host.textContent?.includes(copy.emptyBody)).toBe(empty);
    }
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
