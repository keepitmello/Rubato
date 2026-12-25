// @vitest-environment jsdom
import type { BranchNamingMode, ServerSettingsPatch } from "@t3tools/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

type InputProps = {
  accessibilityLabel: string;
  defaultValue: string;
  onChangeText: (text: string) => void;
  onEndEditing: () => void;
};

const inputs = vi.hoisted(() => new Map<string, InputProps>());

vi.mock("react-native", () => ({
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  AppTextInput: (props: InputProps) => {
    inputs.set(props.accessibilityLabel, props);
    return null;
  },
}));
vi.mock("../settings/components/SettingsSection", () => ({
  SettingsSection: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));

import { RubatoBranchNamingSettings } from "./RubatoBranchNamingSettings";

const PREFIX = "Branch prefix";
let root: Root;
const onChange = vi.fn<(patch: ServerSettingsPatch) => void>();

function render(mode: BranchNamingMode | null, prefix: string | null = "rubato", disabled = false) {
  act(() =>
    root.render(
      <RubatoBranchNamingSettings
        mode={mode}
        prefix={prefix}
        disabled={disabled}
        onChange={onChange}
      />,
    ),
  );
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  root = createRoot(document.createElement("div"));
  inputs.clear();
  onChange.mockClear();
});

afterEach(() => {
  act(() => root.unmount());
});

describe("RubatoBranchNamingSettings", () => {
  it("only renders the static prefix input (no unsupported AI instructions field)", () => {
    render("static");
    expect([...inputs.keys()]).toEqual([PREFIX]);
  });

  it("saves trimmed prefix on unmount and switches non-static modes to static", () => {
    render("custom", "t3");
    act(() => inputs.get(PREFIX)!.onChangeText("  feat/  "));
    act(() => root.unmount());
    root = createRoot(document.createElement("div"));

    expect(onChange).toHaveBeenCalledExactlyOnceWith({
      branchNamingMode: "static",
      branchNamePrefix: "feat/",
    });
  });

  it("only patches branchNamePrefix when already in static mode", () => {
    render("static", "rubato");
    act(() => inputs.get(PREFIX)!.onChangeText("dev/"));
    act(() => inputs.get(PREFIX)!.onEndEditing());

    expect(onChange).toHaveBeenCalledExactlyOnceWith({
      branchNamePrefix: "dev/",
    });
  });
});
