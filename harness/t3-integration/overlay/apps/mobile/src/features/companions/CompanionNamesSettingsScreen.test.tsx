// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const state = vi.hoisted(() => ({
  appLocale: "ko",
  postRubato: vi.fn(),
}));

vi.mock("gt-react-native", () => ({
  useLocale: () => state.appLocale,
}));

vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 }),
}));

vi.mock("react-native", () => ({
  Alert: { alert: vi.fn() },
  Platform: { OS: "ios" },
  Settings: { get: () => ["en-US"] },
  StyleSheet: { hairlineWidth: 0.5 },
  Switch: ({ accessibilityLabel }: { accessibilityLabel?: string }) => (
    <input type="checkbox" aria-label={accessibilityLabel} readOnly />
  ),
  TextInput: ({ accessibilityLabel, placeholder }: { accessibilityLabel?: string; placeholder?: string }) => (
    <input type="text" aria-label={accessibilityLabel} placeholder={placeholder} readOnly />
  ),
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));

vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../components/ui/Button", () => ({
  Button: ({ label }: { label: string }) => <button type="button">{label}</button>,
}));
vi.mock("../../components/ui/ScreenScrollView", () => ({
  ScreenScrollView: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/ListChoiceRow", () => ({
  ListChoiceRow: ({ label, description }: { label: string; description?: string }) => (
    <div>
      {label}
      {description ? ` ${description}` : ""}
    </div>
  ),
}));
vi.mock("../../components/ui/ListRow", () => ({
  ListRow: ({ label, description, detail }: { label: string; description?: string; detail?: string }) => (
    <div>
      {label} {description ?? ""} {detail ?? ""}
    </div>
  ),
}));
vi.mock("../../components/ui/ListRowLayout", () => ({
  ListRowLayout: ({ label, description, detail }: { label: string; description?: string; detail?: string }) => (
    <div>
      {label} {description ?? ""} {detail ?? ""}
    </div>
  ),
}));
vi.mock("../../components/ui/ListSection", () => ({
  ListSection: ({ title, footer, children }: { title?: string; footer?: string; children?: ReactNode }) => (
    <section>
      {title ? <h3>{title}</h3> : null}
      {children}
      {footer ? <p>{footer}</p> : null}
    </section>
  ),
}));
vi.mock("../../components/ui/Sheet", () => ({
  Sheet: ({ title, children }: { title: string; children?: ReactNode }) => (
    <div role="dialog" aria-label={title}>
      {children}
    </div>
  ),
}));
vi.mock("../settings/components/SettingsScreen", () => ({
  SettingsScreen: ({ title, children }: { title: string; children?: ReactNode }) => (
    <main>
      <h1>{title}</h1>
      {children}
    </main>
  ),
}));
vi.mock("../settings/components/SettingsSection", () => ({
  SettingsSection: ({ title, footer, children }: { title?: string; footer?: string; children?: ReactNode }) => (
    <section>
      {title ? <h2>{title}</h2> : null}
      {children}
      {footer ? <p>{footer}</p> : null}
    </section>
  ),
}));
vi.mock("../../state/use-remote-environment-registry", () => ({
  useRemoteEnvironmentRuntime: () => null,
}));
vi.mock("./CompanionAvatar", () => ({ CompanionAvatar: () => null }));
vi.mock("./companionNames", () => ({
  companionRename: () => null,
  DEFAULT_COMPANION_NAMES: { segno: "세뇨" },
  renameCompanion: vi.fn(),
  useCompanionNames: () => ({}),
}));
vi.mock("./companionsStore", () => ({
  CALL_EFFORTS: ["conversation", "low", "medium", "high"],
  VOICE_MODEL_EFFORTS: ["low", "medium", "high"],
  saveAutoProposePromptUpdates: vi.fn(async () => {}),
  saveCallEffort: vi.fn(async () => {}),
  saveCallVoiceModel: vi.fn(async () => {}),
  useCompanions: () => ({
    companions: [
      {
        environmentId: "mac-1",
        id: "segno",
        title: "세뇨",
        macTitle: "세뇨",
        sessionId: "s-1",
        threadId: "t-1",
        art: null,
        avatarVersion: null,
        callsUser: null,
        since: null,
        onboarding: null,
        callable: null,
        calls: true,
        callEffort: "medium",
        callVoiceModel: null,
        autoProposePromptUpdates: true,
      },
    ],
  }),
}));
vi.mock("./rubatoHttp", () => ({
  postRubato: state.postRubato,
}));
// Simulate a phone whose device locale is English while the in-app GT locale is Korean (and vice versa).
vi.mock("./copy", async () => {
  const actual = await vi.importActual<typeof import("./copy")>("./copy");
  return {
    ...actual,
    copy: actual.copyFor("en-US"),
  };
});

import { CompanionNamesSettingsScreen, companionSettingsCopyFor } from "./CompanionNamesSettingsScreen";

describe("CompanionNamesSettingsScreen app locale", () => {
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    state.postRubato.mockReset();
    state.postRubato.mockImplementation(async (_env: string, _route: string, action: string) => {
      if (action === "status") {
        return {
          settings: {
            heartbeat: { enabled: true },
            schedule: { sources: [] },
            approval: { askFirst: null },
          },
        };
      }
      if (action === "pieces") {
        return { reviewSupported: true, reviewRequested: null };
      }
      return {};
    });
  });

  it("selects localized copy opposite to the device locale", () => {
    const ko = companionSettingsCopyFor("ko");
    const en = companionSettingsCopyFor("en");
    expect(ko.copy.companionsSettings).toBe("컴패니언");
    expect(ko.extra.lifeSection).toBe("생활");
    expect(ko.askFirstPlaceholder).toContain("화면과 디자인");

    expect(en.copy.companionsSettings).toBe("Companions");
    expect(en.extra.lifeSection).toBe("Life");
    expect(en.askFirstPlaceholder).toContain("Screens and design");
  });

  it("renders Korean when GT locale is ko on an English device and refreshes to English immediately", async () => {
    state.appLocale = "ko";
    const host = document.createElement("div");
    const root = createRoot(host);
    try {
      await act(async () => {
        root.render(<CompanionNamesSettingsScreen />);
      });
      await act(async () => {
        await Promise.resolve();
      });

      expect(host.textContent).toContain("컴패니언");
      expect(host.textContent).toContain("이름");
      expect(host.textContent).toContain("음성 통화");
      expect(host.textContent).toContain("생활");
      expect(host.textContent).toContain("먼저 말 걸기");
      expect(host.textContent).toContain("승인 기준");
      expect(host.textContent).toContain("미리 물어볼 일");
      expect(host.textContent).toContain("프롬프트 업데이트");
      expect(host.textContent).not.toContain("Reach out");
      expect(host.textContent).not.toContain("What it approves for you");

      state.appLocale = "en";
      await act(async () => {
        root.render(<CompanionNamesSettingsScreen />);
      });
      await act(async () => {
        await Promise.resolve();
      });

      expect(host.textContent).toContain("Companions");
      expect(host.textContent).toContain("Names");
      expect(host.textContent).toContain("Voice call");
      expect(host.textContent).toContain("Life");
      expect(host.textContent).toContain("Reach out");
      expect(host.textContent).toContain("What it approves for you");
      expect(host.textContent).toContain("Ask me first");
      expect(host.textContent).toContain("Prompt updates");
      expect(host.textContent).not.toContain("먼저 말 걸기");
    } finally {
      await act(async () => {
        root.unmount();
      });
    }
  });
});
