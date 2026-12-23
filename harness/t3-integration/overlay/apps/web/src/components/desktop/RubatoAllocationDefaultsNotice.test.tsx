// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const fake = vi.hoisted(() => ({
  navigate: vi.fn(async () => undefined),
  toastAdd: vi.fn((_opts: any) => "toast-1"),
  toastClose: vi.fn((_id: string) => undefined),
  status: vi.fn(),
  adoptDefaults: vi.fn(),
  dismissDefaultsUpdate: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => fake.navigate,
}));
vi.mock("../../state/environments", () => ({
  usePrimaryEnvironmentId: () => "local",
}));
vi.mock("../../state/session", async () => {
  const Option = await import("effect/Option");
  return {
    usePreparedConnection: () => Option.some({ baseUrl: "http://127.0.0.1:3773" }),
  };
});
vi.mock("../../state/rubatoAgentAllocation", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../state/rubatoAgentAllocation")>(),
  rubatoAgentAllocation: {
    status: (...args: unknown[]) => fake.status(...args),
    adoptDefaults: (...args: unknown[]) => fake.adoptDefaults(...args),
    dismissDefaultsUpdate: (...args: unknown[]) => fake.dismissDefaultsUpdate(...args),
  },
}));
vi.mock("../ui/toast", () => ({
  stackedThreadToast: (opts: unknown) => opts,
  toastManager: {
    add: (opts: unknown) => fake.toastAdd(opts),
    close: (id: string) => fake.toastClose(id),
  },
}));

import {
  resetShownAllocationDefaultsVersions,
  RubatoAllocationDefaultsNotice,
} from "./RubatoAllocationDefaultsNotice";

beforeEach(() => {
  resetShownAllocationDefaultsVersions();
  fake.navigate.mockClear();
  fake.toastAdd.mockClear();
  fake.toastClose.mockClear();
  fake.status.mockReset();
  fake.adoptDefaults.mockReset();
  fake.dismissDefaultsUpdate.mockReset();
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("RubatoAllocationDefaultsNotice", () => {
  it("shows one-time corner toast when defaultsUpdate.available is true and dedupes remounts", async () => {
    fake.status.mockResolvedValue({
      stored: null,
      allocation: { seats: {}, rules: [] },
      defaults: { seats: {}, rules: [] },
      configPath: "/tmp/agent-allocation.json",
      configError: null,
      hasCustomSeats: true,
      defaultsUpdate: {
        available: true,
        version: 2,
        acknowledgedVersion: 1,
        summary: "Main uses GPT 6.3 Astra (medium).",
      },
    });

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(<RubatoAllocationDefaultsNotice />);
      await Promise.resolve();
    });

    expect(fake.toastAdd).toHaveBeenCalledTimes(1);
    const toastArg = fake.toastAdd.mock.calls[0]![0];
    expect(typeof toastArg.title).toBe("string");
    expect(toastArg.title.length).toBeGreaterThan(0);
    expect(toastArg.timeout).toBe(0);
    expect(typeof toastArg.actionProps.onClick).toBe("function");
    expect(typeof toastArg.data.secondaryActionProps.onClick).toBe("function");
    expect(toastArg.data.additionalActions).toHaveLength(1);

    // Remounting in the same session does NOT re-pop the toast for version 2.
    act(() => root.unmount());
    const root2 = createRoot(container);
    await act(async () => {
      root2.render(<RubatoAllocationDefaultsNotice />);
      await Promise.resolve();
    });
    expect(fake.toastAdd).toHaveBeenCalledTimes(1);
    act(() => root2.unmount());
  });

  it("wires adopt, keep current, and Settings navigation actions", async () => {
    fake.status.mockResolvedValue({
      defaultsUpdate: {
        available: true,
        version: 2,
        acknowledgedVersion: 1,
        summary: "Updated defaults.",
      },
    });
    fake.adoptDefaults.mockResolvedValue({});
    fake.dismissDefaultsUpdate.mockResolvedValue({});

    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(<RubatoAllocationDefaultsNotice />);
      await Promise.resolve();
    });

    const toastArg = fake.toastAdd.mock.calls[0]![0];

    await act(async () => {
      toastArg.data.additionalActions[0].props.onClick();
      await Promise.resolve();
    });
    expect(fake.navigate).toHaveBeenCalledWith({ to: "/settings/models" });

    await act(async () => {
      toastArg.data.secondaryActionProps.onClick();
      await Promise.resolve();
    });
    expect(fake.dismissDefaultsUpdate).toHaveBeenCalledWith("local");

    await act(async () => {
      toastArg.actionProps.onClick();
      await Promise.resolve();
    });
    expect(fake.adoptDefaults).toHaveBeenCalledWith("local");

    act(() => root.unmount());
  });
});
