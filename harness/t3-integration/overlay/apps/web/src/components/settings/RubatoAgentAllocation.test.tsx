// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("gt-react", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    useGT: () => (text: string) => text,
    T: ({ children }: { children?: unknown }) => children,
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import type { Allocation, DefaultsUpdateInfo } from "../../state/rubatoAgentAllocation";
import { AgentAllocationView, type AllocationModel } from "./RubatoAgentAllocation";
import { EMPTY_ALLOCATION } from "./RubatoAgentAllocation.logic";
import { MODEL_BENCHMARKS, RubatoWorkerModelCompare } from "./RubatoWorkerModelCompare";

const MODELS: readonly AllocationModel[] = [
  { slug: "anthropic/claude-opus-5-5", name: "Claude Opus 5.5" },
  { slug: "agy/main/gemini-4-neon", name: "Gemini 4 Neon" },
  { slug: "openai-codex/gpt-6.3-astra", name: "GPT 6.3 Astra" },
];

function renderView(props: Parameters<typeof AgentAllocationView>[0]) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(<AgentAllocationView {...props} />);
  });
  return {
    container,
    unmount: () => {
      act(() => root.unmount());
      container.remove();
    },
  };
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("AgentAllocationView", () => {
  it("renders notes first, four model pools without per-role rows, and Rubato recommended Apply", () => {
    const onSave = vi.fn();
    const defaults: Allocation = {
      ...EMPTY_ALLOCATION,
      seats: {
        ...EMPTY_ALLOCATION.seats,
        leadMain: {
          models: [
            { model: "anthropic/claude-opus-5-5", effort: "high" },
            { model: "agy/main/gemini-4-neon", effort: "high" },
            { model: "openai-codex/gpt-6.3-astra", effort: "high" },
          ],
        },
      },
    };
    const twoModels: Allocation = {
      ...EMPTY_ALLOCATION,
      seats: {
        ...EMPTY_ALLOCATION.seats,
        leadMain: {
          models: [
            { model: "anthropic/claude-opus-5-5", effort: "high" },
            { model: "agy/main/gemini-4-neon", effort: "medium" },
          ],
        },
        leadLight: {
          models: [{ model: "agy/main/gemini-4-neon", effort: "low" }],
        },
      },
    };

    const { container, unmount } = renderView({
      stored: twoModels,
      defaults,
      models: MODELS,
      onSave,
      initiallyOpen: ["leadMain", "leadLight"],
    });

    // Notes appear before Models; no per-role Lead/Team/Subagents split, no follow toggles, no selection mode or reorder grips.
    const text = container.textContent ?? "";
    expect(text.indexOf("Model notes")).toBeGreaterThanOrEqual(0);
    expect(text.indexOf("Primary models")).toBeGreaterThan(text.indexOf("Model notes"));
    expect(text).toContain("Light models");
    expect(text).not.toContain("Team owner");
    expect(text).not.toContain("Subagents");
    expect(text).not.toContain("Own models");
    expect(container.textContent).not.toContain("Usual models");
    expect(container.textContent).not.toContain("Reserve models");
    expect(container.querySelectorAll('[aria-label="Selection mode"]').length).toBe(0);
    expect(container.querySelectorAll('[aria-label^="Reorder "]').length).toBe(0);
    expect(container.textContent).toContain("Agents choose from these models based on the task, notes, and quota.");
    // Per-pool Rubato recommended bar and Apply button always available.
    expect(container.textContent).toContain("Rubato recommended");
    const applyRecBtn = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Apply",
    );
    expect(applyRecBtn).toBeTruthy();

    // Clicking per-seat Apply recommended resets standalone leadMain to track upstream defaults (null).
    act(() => {
      applyRecBtn!.click();
    });
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0]![0].seats.leadMain).toBeNull();

    unmount();
  });

  it("surfaces Model notes directly with translate='no' and supports Add note without opening Add rule", () => {
    const onSave = vi.fn();
    const stored: Allocation = {
      ...EMPTY_ALLOCATION,
      rules: [
        { kind: "note", text: "백그라운드 폴더 작업은 Carbon으로" },
        { kind: "approval", models: ["anthropic/claude-opus-5-5"] },
      ],
    };

    const { container, unmount } = renderView({
      stored,
      defaults: EMPTY_ALLOCATION,
      models: MODELS,
      onSave,
    });

    expect(container.textContent).toContain("Model notes");
    const noteEl = Array.from(container.querySelectorAll('[translate="no"]')).find((el) =>
      el.textContent?.includes("백그라운드 폴더 작업은 Carbon으로"),
    );
    expect(noteEl).toBeTruthy();
    // Exception rules count excludes notes.
    expect(container.textContent).toContain("Exception rules");
    expect(container.textContent).toContain("1 rule");

    // Add a new note directly from the surfaced Notes card.
    const addNoteBtn = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Add note",
    );
    expect(addNoteBtn).toBeTruthy();
    act(() => {
      addNoteBtn!.click();
    });

    const input = container.querySelector('input[aria-label="New note"]') as HTMLInputElement | null;
    expect(input).toBeTruthy();
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, "Use Astra medium for deep debugging");
      input!.dispatchEvent(new Event("input", { bubbles: true }));
      input!.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const saveBtn = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Save",
    );
    act(() => {
      saveBtn!.click();
    });

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0]![0].rules).toEqual([
      { kind: "note", text: "백그라운드 폴더 작업은 Carbon으로" },
      { kind: "approval", models: ["anthropic/claude-opus-5-5"] },
      { kind: "note", text: "Use Astra medium for deep debugging" },
    ]);
    unmount();
  });

  it("renders inline upstream defaults banner and fires adopt/dismiss actions", () => {
    const onAdoptDefaults = vi.fn();
    const onDismissDefaultsUpdate = vi.fn();
    const defaultsUpdate: DefaultsUpdateInfo = {
      available: true,
      version: 2,
      acknowledgedVersion: 1,
      summary: "Main now uses GPT 6.3 Astra (medium); Light uses GPT 6.3 Astra (low).",
      targets: { dream: true, allocation: false },
    };

    const { container, unmount } = renderView({
      stored: EMPTY_ALLOCATION,
      defaults: EMPTY_ALLOCATION,
      models: MODELS,
      onSave: vi.fn(),
      defaultsUpdate,
      onAdoptDefaults,
      onDismissDefaultsUpdate,
    });

    expect(container.textContent).toContain("New recommended defaults available");
    expect(container.textContent).toContain(defaultsUpdate.summary);
    expect(container.textContent).toContain("Adopting resets your Memory Dream models. Your other settings stay.");

    const adoptBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Use recommended defaults"),
    );
    const keepBtn = Array.from(container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Keep current settings"),
    );
    expect(adoptBtn).toBeTruthy();
    expect(keepBtn).toBeTruthy();

    act(() => {
      adoptBtn!.click();
      keepBtn!.click();
    });
    expect(onAdoptDefaults).toHaveBeenCalledTimes(1);
    expect(onDismissDefaultsUpdate).toHaveBeenCalledTimes(1);
    unmount();
  });

  it("shows both worker pools with their own model and role description", () => {
    const defaults: Allocation = {
      ...EMPTY_ALLOCATION,
      seats: {
        ...EMPTY_ALLOCATION.seats,
        workerMain: {
          models: [{ model: "anthropic/claude-opus-5-5", effort: "high" }],
        },
        workerLight: {
          models: [{ model: "openai-codex/gpt-6.2-sol", effort: "medium" }],
        },
      },
    };

    const { container, unmount } = renderView({
      stored: EMPTY_ALLOCATION,
      defaults,
      models: [...MODELS, { slug: "openai-codex/gpt-6.2-sol", name: "GPT-6.2 Sol" }],
      onSave: vi.fn(),
    });
    const rows = [...container.querySelectorAll("button")].map((button) => button.textContent ?? "");
    const research = rows.find((text) => text.includes("Multi-site research and synthesis"));
    const desktop = rows.find((text) => text.includes("plus desktop app control"));
    expect(research).toContain("Research");
    expect(research).toContain("Claude Opus 5.5");
    expect(desktop).toContain("Browser & Computer Use");
    expect(desktop).toContain("GPT-6.2 Sol");
    unmount();
  });
});

describe("RubatoWorkerModelCompare (2026-12-15 refresh)", () => {
  const FULL_CATALOGUE = [
    { slug: "anthropic/claude-fable-5-2", name: "Claude Fable 5.2" },
    { slug: "anthropic/claude-opus-5-6", name: "Claude Opus 5.6" },
    { slug: "anthropic/claude-sonnet-5-6", name: "Claude Sonnet 5.6" },
    { slug: "anthropic/claude-haiku-5-5", name: "Claude Haiku 5.5" },
    { slug: "openai-codex/gpt-6.3-astra", name: "GPT-6.3 Astra" },
    { slug: "openai-codex/gpt-6.2-sol", name: "GPT-6.2 Sol" },
    { slug: "openai-codex/gpt-6.1-sol", name: "GPT-6.1 Sol" },
    { slug: "openai-codex/gpt-6-luna", name: "GPT-6 Luna" },
    { slug: "agy/main/gemini-4-neon", name: "Gemini 4 Neon" },
    { slug: "agy/main/gemini-4-carbon", name: "Gemini 4 Carbon" },
    { slug: "agy/main/gemini-helium", name: "Gemini Helium" },
    { slug: "agy/main/gemini-4-hydrogen", name: "Gemini 4 Hydrogen" },
    { slug: "opengateway/deepseek/deepseek-v4.1-flash-eco", name: "DeepSeek V4.1-Flash" },
    { slug: "xai/grok-4.7", name: "Grok 4.7" },
    { slug: "nanogpt/z-ai/glm-5.3-uncensored", name: "GLM-5.3" },
  ];

  it("renders all benchmark models with Intelligence (AA), OSWorld, Speed, and Price columns", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    act(() => {
      root.render(<RubatoWorkerModelCompare connectedModels={FULL_CATALOGUE} />);
    });

    const rows = container.querySelectorAll("tbody tr");
    expect(rows.length).toBe(MODEL_BENCHMARKS.length);
    const sonnet = Array.from(rows).find((row) => row.textContent?.includes("Claude Sonnet 5.6"));
    expect(Array.from(sonnet!.querySelectorAll("td"), (cell) => cell.textContent).slice(1)).toEqual([
      "— (1221)", "—", "—", "$2 / $10",
    ]);
    expect(container.textContent).toContain("Model benchmarks (2026-12-15)");
    expect(container.textContent).toContain("Intelligence (AA)");
    expect(container.textContent).toContain("OSWorld");
    expect(container.textContent).toContain("Claude Fable 5.2");
    expect(container.textContent).toContain("GPT-6.3 Astra");
    expect(container.textContent).toContain("Gemini 4 Neon");
    expect(container.textContent).toContain("DeepSeek V4.1-Flash");
    expect(container.textContent).toContain("Grok 4.7");
    expect(container.textContent).toContain("GLM-5.3");

    // Default sort is Intelligence (AA) desc -> Claude Fable 5.2 (62) first, GPT-6.3 Astra (61) second.
    expect(rows[0]!.textContent).toContain("Claude Fable 5.2");
    expect(rows[1]!.textContent).toContain("GPT-6.3 Astra");

    // Switching scatter metric to OSWorld updates the plotted SVG points cleanly.
    const osworldBtn = Array.from(container.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "OSWorld" && btn.closest('[aria-label="Chart metric"]'),
    );
    expect(osworldBtn).toBeTruthy();
    act(() => {
      osworldBtn!.click();
    });
    expect(container.querySelector("svg text")?.textContent).toBeTruthy();

    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it("renders the Consider quota toggle off by default and saves considerQuota: true when turned on", () => {
    const onSave = vi.fn();
    const { container, unmount } = renderView({
      stored: EMPTY_ALLOCATION,
      defaults: EMPTY_ALLOCATION,
      models: MODELS,
      onSave,
    });

    expect(container.textContent).toContain("Consider quota when picking models");
    const toggle = container.querySelector('[aria-label="Consider quota when picking models"]') as HTMLElement | null;
    expect(toggle).toBeTruthy();
    expect(toggle?.getAttribute("aria-checked")).toBe("false");

    act(() => {
      toggle!.click();
    });
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0]![0].considerQuota).toBe(true);

    unmount();
  });
});
