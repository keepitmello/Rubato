// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { ProposalCard, ProposalReview } from "./ProposalCard";
import type { ProposalDraft } from "@t3tools/shared/rubatoProposal";
import { copyFor } from "./copy";

const copy = copyFor("ko");
vi.mock("gt-react-native", () => ({ useLocale: () => "ko" }));

vi.mock("expo-image", () => ({ Image: () => <img alt="" /> }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({ AppText: ({ children }: { children: ReactNode }) => <span>{children}</span> }));
vi.mock("../../lib/useUniwindTheme", () => ({ useUniwindTheme: () => ({}) }));
vi.mock("react-native", () => ({
  StyleSheet: { hairlineWidth: 1 }, Platform: { OS: "android" }, useWindowDimensions: () => ({ width: 375 }),
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ScrollView: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Modal: ({ children, visible }: { children: ReactNode; visible: boolean }) => visible ? <section>{children}</section> : null,
  TextInput: ({ value, onChangeText, placeholder }: { value: string; onChangeText: (value: string) => void; placeholder: string }) =>
    <input value={value} onChange={event => onChangeText(event.target.value)} placeholder={placeholder} />,
  Pressable: ({ children, onPress, disabled, accessibilityLabel, accessibilityState }: {
    children: ReactNode; onPress: () => void; disabled?: boolean; accessibilityLabel?: string; accessibilityState?: { checked: boolean };
  }) => <button type="button" aria-label={accessibilityLabel} aria-checked={accessibilityState?.checked} onClick={onPress} disabled={disabled}>{children}</button>,
}));

const proposal = {
  kind: "piece", id: "1", piece: "soul", label: "Voice", createdAt: 1, status: "open",
  before: "## Heading\n\nBefore text", after: "## Heading\n\n**After** text\n\n- Extra",
} as const;
const actions = { onDraft: vi.fn(), onDecide: vi.fn(), busy: false, onApply: vi.fn(), onDecline: vi.fn(), onMore: vi.fn(), onAskAgain: vi.fn(), onClose: vi.fn() };

let dispose: () => void;
function mount(node: ReactNode) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  dispose = () => act(() => root.unmount());
  act(() => root.render(node));
  const press = (label: string) => act(() => [...host.querySelectorAll("button")].find((item) => item.textContent === label || item.getAttribute("aria-label") === label)!.click());
  return { host, press };
}
afterEach(() => { dispose(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

const edit = (id: string, piece: string) => ({ id, piece, status: "open" as const, label: `수정 ${id}`, before: `원본 ${id}`, after: `변경 ${id}` });
const bundle = { ...proposal, items: [edit("a", "identity"), edit("b", "soul"), edit("c", "identity")] };
function enter(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it.each(["open", "applied", "declined", "stale"] as const)("keeps %s text folded in the timeline", (status) => {
  const onOpen = vi.fn();
  const { host } = mount(<ProposalCard {...actions} proposal={{ ...proposal, status }} onOpen={onOpen} />);
  expect(host.textContent).toContain("페르소나 수정 제안");
  expect(host.textContent).not.toContain(proposal.before);
  expect(host.querySelectorAll("button")).toHaveLength(1);
  act(() => host.querySelector("button")!.click());
  expect(onOpen).toHaveBeenCalledOnce();
});

it("shows one grouped card, keeps choices across a modal unmount, submits only visible reasons", () => {
  let saved: ProposalDraft = {};
  const review = () => mount(<ProposalReview {...actions} name="루" proposal={bundle} initialDraft={saved} onDraft={draft => { saved = draft; }} />);
  const card = mount(<ProposalCard {...actions} proposal={bundle} onOpen={vi.fn()} />);
  expect(card.host.textContent).toContain("Identity 2건 · Soul 1건");
  dispose();
  const first = review();
  expect(first.host.textContent).toContain("3건 모두 선택됨");
  expect(first.host.textContent).toContain("−원본 a+변경 a");
  expect(first.host.textContent!.indexOf("수정 c")).toBeLessThan(first.host.textContent!.indexOf("수정 b"));
  first.press("전체 해제");
  expect(first.host.textContent).toContain("모두 원문 유지");
  expect(first.host.textContent).toContain("그대로 두기");
  enter(first.host.querySelector("input")!, "  그대로  ");
  enter(first.host.querySelectorAll("input")[1]!, "잊기");
  first.press("전체 선택");
  first.press("수정 a");
  first.press(copy.close);
  expect(actions.onDecide).not.toHaveBeenCalled();
  dispose();
  const { host, press } = review();
  expect(host.querySelector("input")?.placeholder).toBe("루에게 남길 이유 (선택)");
  expect(host.querySelector("input")?.value).toBe("  그대로  ");
  expect(host.textContent).toContain("1건은 원문 유지");
  expect(host.querySelectorAll('[aria-checked="true"]')).toHaveLength(2);
  press("2건 적용");
  expect(actions.onDecide).toHaveBeenCalledWith({ applyIds: ["b", "c"], declineIds: ["a"], reasons: { a: "그대로" } });
});

it("declines a flat text card and preserves its original ID", () => {
  const { host, press } = mount(<ProposalReview {...actions} proposal={proposal} />);
  press("Voice");
  expect(host.querySelector("input")?.placeholder).toBe("이유 남기기 (선택)");
  press(copy.keepAsIs);
  expect(actions.onDecide).toHaveBeenCalledWith({ applyIds: [], declineIds: [proposal.id], reasons: {} });
});

it("a superseded proposal has no card", () => {
  const { host } = mount(<ProposalCard {...actions} proposal={{ ...proposal, status: "superseded" }} onOpen={vi.fn()} />);
  expect(host.textContent).toBe("");
});

it("returns to the composer from a stale review without offering Apply", () => {
  const { host, press } = mount(<ProposalReview {...actions} proposal={{ ...proposal, status: "stale" }} />);
  expect(host.textContent).not.toContain(copy.apply);
  press(copy.askAgain);
  expect(actions.onClose).toHaveBeenCalledBefore(actions.onAskAgain);
  expect(host.querySelector("section")).toBeNull();
});

it("keeps picture previews inline", () => {
  const { host } = mount(<ProposalCard {...actions} proposal={{ ...proposal, kind: "icon", image: "data:image/png;base64,AA" }} onOpen={vi.fn()} />);
  expect(host.querySelector("img")).not.toBeNull();
  expect(host.textContent).toContain(copy.apply);
  enter(host.querySelector("input")!, "  keep  ");
  act(() => [...host.querySelectorAll("button")].find(item => item.textContent === copy.keepAsIs)!.click());
  expect(actions.onDecline).toHaveBeenCalledWith("keep");
});
