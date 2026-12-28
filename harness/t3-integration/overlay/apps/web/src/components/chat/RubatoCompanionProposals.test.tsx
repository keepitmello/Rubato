// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";

const fake = vi.hoisted(() => ({
  apply: vi.fn(),
  decide: vi.fn(),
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
    decideProposal: fake.decide,
    declineProposal: fake.decline,
    roomProposals: async () => ({ proposals: [] }),
    avatar: async () => ({ avatar: { url: "data:image/png;base64,NEW", version: 2 } }),
  },
}));
vi.mock("../../composerDraftStore", () => ({ useComposerDraftStore: { getState: () => ({ setPrompt: fake.setPrompt }) } }));
vi.mock("../ui/toast", () => ({ toastManager: { add: vi.fn() } }));
vi.mock("./RubatoCompanionFace", () => ({ focusRoomComposer: fake.focus }));

import { RubatoRequestError } from "../../state/rubatoHttp";
import type { CompanionProposal } from "../../state/rubatoCompanion";
import { reviewCopy } from "@t3tools/shared/rubatoProposal";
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

const actionsButton = (root: HTMLElement) =>
  root.querySelector<HTMLButtonElement>("[data-rubato-proposal-actions] button:last-of-type");
const headerToggleButton = (dialog: HTMLElement) =>
  dialog.querySelector<HTMLButtonElement>("header button:last-of-type")!;
const headerCloseButton = (dialog: HTMLElement) =>
  dialog.querySelector<HTMLButtonElement>("header button:first-of-type")!;

async function openReview(host: HTMLElement) {
  await act(async () => host.querySelector<HTMLButtonElement>("[data-rubato-proposal]")!.click());
  return document.querySelector<HTMLElement>("[data-rubato-proposal-modal]")!;
}

const edit = (id: string, piece: string) => ({ id, piece, status: "open" as const, label: `edit ${id}`, before: `old ${id}`, after: `new ${id}` });
const bundle = { ...proposal, items: [edit("a", "identity"), edit("b", "soul"), edit("c", "identity")] };
function input(area: HTMLTextAreaElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(area, value);
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("keeps exact passages off the timeline and applies a legacy flat card", async () => {
  const onUpdate = vi.fn();
  fake.apply.mockResolvedValue({ proposal: { ...proposal, status: "applied" } });
  const host = mount(
    <RubatoProposalCard proposal={proposal} companionId="segno" environmentId={"env" as never} threadId="t1" onUpdate={onUpdate} onRefresh={vi.fn()} />,
  );
  expect(host.textContent).toContain(reviewCopy("en").summary(proposal));
  expect(host.textContent).not.toContain(proposal.before);
  const dialog = await openReview(host);
  expect(dialog.querySelector("[data-rubato-proposal-removed]")?.textContent).toContain(proposal.before);
  expect(dialog.querySelector("[data-rubato-proposal-added]")?.textContent).toContain(proposal.after);
  expect(dialog.querySelector("del")?.closest('[translate="no"]')).not.toBeNull();
  await act(async () => actionsButton(dialog)!.click());
  expect(fake.apply).toHaveBeenCalledWith("env", "segno", "p1");
  expect(onUpdate).toHaveBeenCalledWith(expect.objectContaining({ status: "applied" }));
});

it("renders one grouped review, resumes a draft, and sends only unchecked notes", async () => {
  const onUpdate = vi.fn();
  fake.decide.mockResolvedValue({ proposal: { ...bundle, status: "applied" } });
  const host = mount(<RubatoProposalCard proposal={bundle} name="루" companionId="roo" environmentId={"env" as never}
    threadId="room" onUpdate={onUpdate} onRefresh={vi.fn()} />);
  expect(host.textContent).toContain(reviewCopy("en").summary(bundle));
  let dialog = await openReview(host);
  expect([...dialog.querySelectorAll("h3")].map(node => node.textContent)).toEqual(["Identity", "Soul"]);
  act(() => headerToggleButton(dialog).click());
  expect(dialog.querySelectorAll("textarea")).toHaveLength(3);
  input(dialog.querySelector("textarea")!, "  keep this  ");
  input(dialog.querySelectorAll("textarea")[1]!, "unsent");
  act(() => headerToggleButton(dialog).click());
  act(() => dialog.querySelector<HTMLInputElement>("input")!.click());
  expect(dialog.querySelector('[role="status"]')?.textContent).toContain("1");
  await act(async () => headerCloseButton(dialog).click());
  expect(fake.decide).not.toHaveBeenCalled();
  dialog = await openReview(host);
  expect(dialog.querySelector("textarea")?.value).toBe("  keep this  ");
  expect(dialog.querySelector("textarea")?.placeholder).toContain("루");
  expect(dialog.querySelectorAll("input:checked")).toHaveLength(2);
  await act(async () => actionsButton(dialog)!.click());
  expect(fake.decide).toHaveBeenCalledWith("env", "roo", "p1", { applyIds: ["b", "c"], declineIds: ["a"], reasons: { a: "keep this" } });
  expect(onUpdate).toHaveBeenCalledOnce();
});

it("requires reopening if polling replaces a checked edit during review", async () => {
  let revise: () => void;
  function Room() {
    const [card, setCard] = useState(bundle);
    revise = () => setCard({ ...bundle, items: [edit("new", "soul")] });
    return <RubatoProposalCard proposal={card} companionId="roo" environmentId={"env" as never}
      threadId="room" onUpdate={vi.fn()} onRefresh={vi.fn()} />;
  }
  const host = mount(<Room />);
  const dialog = await openReview(host);
  act(() => revise());
  expect(actionsButton(dialog)!.disabled).toBe(true);
  expect(dialog.querySelector('[role="status"]')?.textContent).toBe(reviewCopy("en").reopen);
  await act(async () => headerCloseButton(dialog).click());
  expect(actionsButton(await openReview(host))!.disabled).toBe(false);
});

it("a stale answer turns the card into a gentle ask-again that drafts the request", async () => {
  const onUpdate = vi.fn();
  fake.apply.mockRejectedValue(new RubatoRequestError({ code: "stale", message: "The excerpt moved." }));
  const host = mount(
    <RubatoProposalCard proposal={proposal} companionId="segno" environmentId={"env" as never} threadId="t1" onUpdate={onUpdate} onRefresh={vi.fn()} />,
  );
  const dialog = await openReview(host);
  await act(async () => actionsButton(dialog)!.click());
  expect(onUpdate).toHaveBeenCalledWith({ ...proposal, status: "stale" });
  dispose?.();
  const stale = mount(
    <RubatoProposalCard proposal={{ ...proposal, status: "stale" }} companionId="segno" environmentId={"env" as never} threadId="t1" onUpdate={onUpdate} onRefresh={vi.fn()} />,
  );
  const staleDialog = await openReview(stale);
  expect(staleDialog.querySelector("[data-rubato-proposal-stale]")).toBeTruthy();
  await act(async () => actionsButton(staleDialog)!.click());
  expect(fake.setPrompt).toHaveBeenCalledTimes(1);
  expect(fake.focus).toHaveBeenCalled();
});

it("shows results and the saved reason without writable controls", async () => {
  const items = bundle.items.map((item, index) => index ? { ...item, status: "applied" as const } : { ...item, status: "declined" as const, reason: "keep this" });
  const decided = { ...proposal, items, status: "applied" as const };
  const host = mount(<RubatoProposalCard proposal={decided} companionId="roo" environmentId={null}
    threadId="room" onUpdate={vi.fn()} onRefresh={vi.fn()} />);
  expect(host.textContent).toContain(reviewCopy("en").summary(decided));
  const dialog = await openReview(host);
  expect(dialog.querySelectorAll("input:enabled, textarea")).toHaveLength(0);
  expect(dialog.textContent).toContain("keep this");
});

it.each(["avatar", "icon"] as const)("allows keeping a proposed %s with an optional reason", async kind => {
  const picture = { ...proposal, kind, image: { url: "data:image/png;base64,AA==" } };
  fake.decline.mockResolvedValue({ proposal: { ...picture, status: "declined" } });
  const host = mount(<RubatoProposalCard proposal={picture} companionId="segno" environmentId={"env" as never}
    threadId="room" onUpdate={vi.fn()} onRefresh={vi.fn()} />);
  input(host.querySelector("textarea")!, "  not now  ");
  await act(async () => host.querySelector<HTMLButtonElement>('[data-proposal-action="keep"]')!.click());
  expect(fake.decline).toHaveBeenCalledWith("env", "segno", "p1", "not now");
  expect(fake.apply).not.toHaveBeenCalled();
});

it("Keep as is declines, without applying the proposal", async () => {
  const onUpdate = vi.fn();
  fake.decline.mockResolvedValue({ proposal: { ...proposal, status: "declined" } });
  const dialog = await openReview(mount(
    <RubatoProposalCard proposal={proposal} companionId="segno" environmentId={"env" as never} threadId="t1" onUpdate={onUpdate} onRefresh={vi.fn()} />,
  ));
  act(() => headerToggleButton(dialog).click());
  await act(async () => actionsButton(dialog)!.click());
  expect(fake.decline).toHaveBeenCalledWith("env", "segno", "p1", undefined);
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
  await act(async () => actionsButton(dialog)!.click());
  const firstAlert = dialog.querySelector('[role="alert"]')?.textContent;
  expect(firstAlert).toBeTruthy();
  expect(actionsButton(dialog)!.disabled).toBe(false);
  await act(async () => actionsButton(dialog)!.click());
  expect(refresh).toHaveBeenCalledOnce();
  expect(dialog.querySelector('[role="alert"]')?.textContent).not.toBe(firstAlert);
  expect(actionsButton(dialog)!.disabled).toBe(true);
  expect(dialog.querySelector('[data-proposal-action="keep"]')).toBeNull();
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
  await act(async () => host.querySelector<HTMLButtonElement>('[data-proposal-action="apply"]')!.click());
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
  expect(chips[4]!.getAttribute("data-state")).toBe("deferred");
  expect(chips[4]!.querySelector("small")?.textContent?.trim()).toBeTruthy();
  expect(chips.filter((chip) => chip.hasAttribute("data-required"))).toHaveLength(4);
  dispose?.();
  expect(mount(<RubatoOnboardingChips onboarding={null} />).childElementCount).toBe(0);
});

it("renders block diff, unchanged collapse, summary, migration note, and full new text toggle for rewrites", async () => {
  const host = mount(
    <RubatoProposalCard
      proposal={{
        id: "m1",
        kind: "piece",
        createdAt: 1,
        status: "open",
        label: "Migrate work rules",
        items: [{
          id: "i1",
          piece: "work",
          status: "open",
          label: "Move personal rules",
          before: "Keep line\n\nOld rule",
          after: "Keep line\n\nNew rule\n\nAdded rule",
          mode: "rewrite",
          summary: "Kept personal formatting habit",
          resetCompanion: true,
        }],
      }}
      companionId="segno"
      environmentId={"env" as never}
      threadId="t1"
      onUpdate={vi.fn()}
      onRefresh={vi.fn()}
    />,
  );
  const dialog = await openReview(host);
  expect(dialog.querySelector("[data-rubato-proposal-migration]")).not.toBeNull();
  expect(dialog.querySelector("[data-rubato-proposal-summary]")?.textContent).toContain("Kept personal formatting habit");
  expect(dialog.querySelector("[data-rubato-proposal-unchanged]")?.textContent).toContain("1 unchanged block");
  expect(dialog.querySelector("[data-rubato-proposal-full]")).toBeNull();
  await act(async () => dialog.querySelector<HTMLButtonElement>("[data-rubato-proposal-full-toggle]")!.click());
  expect(dialog.querySelector("[data-rubato-proposal-full]")?.textContent).toContain("Added rule");
});
