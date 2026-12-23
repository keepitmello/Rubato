// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

const fake = vi.hoisted(() => ({
  apply: vi.fn(),
  decline: vi.fn(),
  setPrompt: vi.fn(),
  focus: vi.fn(),
  accept: vi.fn(),
}));
vi.mock("../../state/session", () => ({ readPreparedConnection: () => null }));
vi.mock("../../state/rubatoCompanion", () => ({
  acceptCompanionAvatar: fake.accept,
  rubatoCompanion: {
    applyProposal: fake.apply,
    declineProposal: fake.decline,
    proposals: async () => ({ proposals: [] }),
    avatar: async () => ({ avatar: { url: "data:image/png;base64,NEW", version: 2 } }),
  },
}));
vi.mock("../../composerDraftStore", () => ({ useComposerDraftStore: { getState: () => ({ setPrompt: fake.setPrompt }) } }));
vi.mock("../ui/toast", () => ({ toastManager: { add: vi.fn() } }));
vi.mock("./RubatoCompanionFace", () => ({ focusRoomComposer: fake.focus }));

import { RubatoRequestError } from "../../state/rubatoHttp";
import type { CompanionProposal } from "../../state/rubatoCompanion";
import { RubatoOnboardingChips, RubatoProposalCard } from "./RubatoCompanionProposals";

let dispose: (() => void) | undefined;
afterEach(() => {
  dispose?.();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function mount(node: React.ReactNode) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  dispose = () => {
    act(() => root.unmount());
    host.remove();
  };
  act(() => root.render(node));
  return host;
}

const proposal: CompanionProposal = {
  id: "p1",
  kind: "piece",
  createdAt: 1,
  status: "open",
  label: "세뇨는 이런 애야 › 말투",
  piece: "soul",
  before: "보통 한두 줄, 길어도 서너 줄.",
  after: "보통 한 줄, 길어도 두 줄.",
};

const buttonNamed = (host: HTMLElement, text: string) =>
  [...host.querySelectorAll("button")].find((button) => button.textContent?.trim() === text)!;

async function openReview(host: HTMLElement) {
  await act(async () => host.querySelector<HTMLButtonElement>("[data-rubato-proposal]")!.click());
  return document.querySelector<HTMLElement>("[data-rubato-proposal-modal]")!;
}

it("keeps both passages off the timeline and applies from separate panes", async () => {
  const onUpdate = vi.fn();
  fake.apply.mockResolvedValue({ proposal: { ...proposal, status: "applied" } });
  const host = mount(
    <RubatoProposalCard proposal={proposal} companionId="segno" environmentId={"env" as never} threadId="t1" onUpdate={onUpdate} onRefresh={vi.fn()} />,
  );
  expect(host.textContent).toContain(proposal.label);
  expect(host.textContent).toContain("Modified 1");
  expect(host.textContent).not.toContain(proposal.before);
  expect(host.textContent).not.toContain(proposal.after);
  const dialog = await openReview(host);
  expect(dialog.querySelector("[data-rubato-proposal-removed]")?.textContent).toContain(proposal.before);
  expect(dialog.querySelector("[data-rubato-proposal-added]")?.textContent).toContain(proposal.after);
  expect(dialog.querySelector("del, ins")).toBeNull();
  await act(async () => buttonNamed(dialog, "Apply").click());
  expect(fake.apply).toHaveBeenCalledWith("env", "segno", "p1");
  expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ status: "applied" }));
});

it("Rewrite more only puts the caret in the composer; nothing is sent or saved", async () => {
  const host = mount(
    <RubatoProposalCard proposal={proposal} companionId="segno" environmentId={"env" as never} threadId="t1" onUpdate={vi.fn()} onRefresh={vi.fn()} />,
  );
  const dialog = await openReview(host);
  await act(async () => buttonNamed(dialog, "Rewrite more").click());
  expect(document.querySelector("[data-rubato-proposal-modal]")).toBeNull();
  expect(fake.focus).toHaveBeenCalled();
  expect(fake.apply).not.toHaveBeenCalled();
  expect(fake.setPrompt).not.toHaveBeenCalled();
});

it("a stale answer turns the card into a gentle ask-again that drafts the request", async () => {
  const onUpdate = vi.fn();
  fake.apply.mockRejectedValue(new RubatoRequestError({ code: "stale", message: "The excerpt moved." }));
  const host = mount(
    <RubatoProposalCard proposal={proposal} companionId="segno" environmentId={"env" as never} threadId="t1" onUpdate={onUpdate} onRefresh={vi.fn()} />,
  );
  const dialog = await openReview(host);
  await act(async () => buttonNamed(dialog, "Apply").click());
  expect(onUpdate).toHaveBeenCalledWith({ ...proposal, status: "stale" });
  dispose?.();
  const stale = mount(
    <RubatoProposalCard proposal={{ ...proposal, status: "stale" }} companionId="segno" environmentId={"env" as never} threadId="t1" onUpdate={onUpdate} onRefresh={vi.fn()} />,
  );
  const staleDialog = await openReview(stale);
  expect(buttonNamed(staleDialog, "Apply")).toBeUndefined();
  await act(async () => buttonNamed(staleDialog, "Ask again").click());
  expect(fake.setPrompt).toHaveBeenCalledTimes(1);
  expect(fake.focus).toHaveBeenCalled();
});

it.each(["applied", "declined", "superseded"] as const)("opens %s history, folds context and previews rendered Markdown", async (status) => {
  const same = "## Voice\n\nKeep **this**.\n\n";
  const host = mount(
    <RubatoProposalCard proposal={{ ...proposal, status, before: same + "old", after: same + "> *New* `rule`\n\n- list" }}
      companionId="segno" environmentId={null} threadId="t1" onUpdate={vi.fn()} onRefresh={vi.fn()} />,
  );
  const dialog = await openReview(host);
  expect(buttonNamed(dialog, "Apply")).toBeUndefined();
  expect(dialog.textContent).not.toContain("Voice");
  await act(async () => buttonNamed(dialog, "Show 2 unchanged paragraphs").click());
  expect(dialog.querySelector("[data-rubato-proposal-context] strong")?.textContent).toBe("this");
  await act(async () => buttonNamed(dialog, "Hide unchanged paragraphs").click());
  expect(dialog.textContent).not.toContain("Voice");
  await act(async () => buttonNamed(dialog, "Full preview").click());
  const preview = dialog.querySelector("[data-rubato-proposal-preview]")!;
  expect(preview.querySelector("h2")?.textContent).toBe("Voice");
  expect(preview.querySelector("blockquote em")?.textContent).toBe("New");
  expect(preview.querySelector("code")?.textContent).toBe("rule");
  expect(preview.querySelector("li")?.textContent).toBe("list");
  expect(preview.querySelectorAll("[data-changed]")).toHaveLength(2);
  expect(preview.textContent).not.toContain("old");
});

it("Keep as is declines, without applying the proposal", async () => {
  const onUpdate = vi.fn();
  fake.decline.mockResolvedValue({ proposal: { ...proposal, status: "declined" } });
  const dialog = await openReview(mount(
    <RubatoProposalCard proposal={proposal} companionId="segno" environmentId={"env" as never} threadId="t1" onUpdate={onUpdate} onRefresh={vi.fn()} />,
  ));
  await act(async () => buttonNamed(dialog, "Keep as is").click());
  expect(fake.decline).toHaveBeenCalledWith("env", "segno", "p1");
  expect(fake.apply).not.toHaveBeenCalled();
  expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ status: "declined" }));
});

it("allows retry on a transport error, but never writes again after a closed response", async () => {
  const refresh = vi.fn();
  fake.apply.mockRejectedValueOnce(new Error("offline"))
    .mockRejectedValueOnce(new RubatoRequestError({ code: "closed", message: "Already decided." }));
  const dialog = await openReview(mount(
    <RubatoProposalCard proposal={proposal} companionId="segno" environmentId={"env" as never} threadId="t1" onUpdate={vi.fn()} onRefresh={refresh} />,
  ));
  await act(async () => buttonNamed(dialog, "Apply").click());
  expect(dialog.querySelector('[role="alert"]')?.textContent).toBe("Could not apply the change");
  expect(buttonNamed(dialog, "Apply").disabled).toBe(false);
  await act(async () => buttonNamed(dialog, "Apply").click());
  expect(refresh).toHaveBeenCalledOnce();
  expect(dialog.textContent).toContain("This proposal is closed.");
  expect(buttonNamed(dialog, "Apply")).toBeUndefined();
  expect(buttonNamed(dialog, "Keep as is")).toBeUndefined();
});

it("an avatar proposal shows the picture, and Apply makes it the app-set picture everywhere", async () => {
  fake.apply.mockResolvedValue({ proposal: { id: "a1", kind: "avatar", createdAt: 1, status: "applied", label: "새 프사" } });
  const host = mount(
    <RubatoProposalCard
      proposal={{ id: "a1", kind: "avatar", createdAt: 1, status: "open", label: "새 프사", image: { url: "data:image/png;base64,AA==" } }}
      companionId="roo"
      environmentId={"env" as never}
      threadId="t1"
      onUpdate={vi.fn()}
      onRefresh={vi.fn()}
    />,
  );
  expect(host.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,AA==");
  await act(async () => buttonNamed(host, "Apply").click());
  expect(fake.apply).toHaveBeenCalledWith("env", "roo", "a1");
  expect(fake.accept).toHaveBeenCalledWith("roo", { url: "data:image/png;base64,NEW", version: 2 }, true);
});

it("onboarding chips check the settled topics and mark the ones left for later", () => {
  const host = mount(
    <RubatoOnboardingChips onboarding={{ items: [{ key: "name", state: "set", value: "미루" }, { key: "look", state: "deferred" }] }} />,
  );
  const chips = [...host.querySelectorAll("[data-rubato-onboarding-chip]")];
  expect(chips.map((chip) => chip.getAttribute("data-rubato-onboarding-chip"))).toEqual([
    "name", "callsUser", "work", "relationship", "look", "speech", "closeness",
  ]);
  expect(chips[0]!.getAttribute("data-state")).toBe("set");
  expect(chips[0]!.querySelector("svg")).not.toBeNull();
  expect(chips[4]!.textContent).toContain("Later");
  expect(chips.filter((chip) => chip.hasAttribute("data-required"))).toHaveLength(4);
  dispose?.();
  expect(mount(<RubatoOnboardingChips onboarding={null} />).childElementCount).toBe(0);
});
