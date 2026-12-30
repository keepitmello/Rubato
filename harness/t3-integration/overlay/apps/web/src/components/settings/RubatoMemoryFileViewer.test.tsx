// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import type { rubatoMemory } from "../../state/rubatoMemory";
import { FileViewer } from "./RubatoMemorySettings";

const api = vi.hoisted(() => ({ file: vi.fn(), saveFile: vi.fn() }));
vi.mock("../../state/rubatoMemory", () => ({ rubatoMemory: api }));
vi.mock("../ui/toast", () => ({ toastManager: { add: vi.fn() } }));
vi.mock("../ChatMarkdown", () => ({ default: ({ text }: { text: string }) => <p>{text}</p> }));

it("does not accept more edits that would be lost when a project note finishes saving", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const env = "local" as Parameters<typeof rubatoMemory.file>[0];
  const onSaved = vi.fn();
  const pending = Promise.withResolvers<void>();
  api.file.mockResolvedValue({ content: "Before", truncated: false, revision: "r1" });
  api.saveFile.mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ content: "After", revision: "r2", commit: "ok" });
  const click = (name: string) => act(async () => {
    const button = [...host.querySelectorAll("button")].find((el) => el.textContent?.trim() === name);
    if (!button) throw new Error(`Missing button: ${name}`);
    button.click();
  });
  const change = (field: HTMLTextAreaElement | HTMLInputElement, value: string) => act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  try {
    await act(async () => root.render(<FileViewer environmentId={env} store="project" path="notes.md" onAsk={vi.fn()} onSaved={onSaved} />));
    await click("Edit");
    const body = host.querySelector("textarea")!;
    const reason = host.querySelector("input")!;
    await change(body, "After");
    await change(reason, "Correction");
    await click("Save");
    expect(api.saveFile).toHaveBeenCalledWith(env, "project", "notes.md", "After", "Correction", "r1");
    expect([body.readOnly, reason.readOnly]).toEqual([true, true]);
    await act(async () => pending.reject(new Error("offline")));
    expect([body.readOnly, reason.readOnly]).toEqual([false, false]);
    expect([body.value, reason.value]).toEqual(["After", "Correction"]);
    expect(onSaved).not.toHaveBeenCalled();
    await click("Save");
    expect(onSaved).toHaveBeenCalledOnce();
    expect(host.querySelector("textarea")).toBeNull();
    expect(host.textContent).toContain("After");
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});
