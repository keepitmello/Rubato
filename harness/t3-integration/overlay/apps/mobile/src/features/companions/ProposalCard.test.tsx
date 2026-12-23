// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { ProposalCard, ProposalReview } from "./ProposalCard";
import { copyFor } from "./copy";

const copy = copyFor("ko");
vi.mock("gt-react-native", () => ({ useLocale: () => "ko" }));

vi.mock("expo-image", () => ({ Image: () => <img alt="" /> }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/AppText", () => ({ AppText: ({ children }: { children: ReactNode }) => <span>{children}</span> }));
vi.mock("./BubbleMarkdown", () => ({ BubbleMarkdown: ({ markdown }: { markdown: string }) => <article>{markdown}</article> }));
vi.mock("react-native", () => ({
  StyleSheet: { hairlineWidth: 1 }, Platform: { OS: "android" }, useWindowDimensions: () => ({ width: 375 }),
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ScrollView: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Modal: ({ children, visible }: { children: ReactNode; visible: boolean }) => visible ? <section>{children}</section> : null,
  Pressable: ({ children, onPress, disabled }: { children: ReactNode; onPress: () => void; disabled?: boolean }) =>
    <button type="button" onClick={onPress} disabled={disabled}>{children}</button>,
}));

const proposal = {
  kind: "piece", id: "1", piece: "soul", label: "Voice", createdAt: 1, status: "open",
  before: "## Heading\n\nBefore text", after: "## Heading\n\n**After** text\n\n- Extra",
} as const;
const actions = { busy: false, onApply: vi.fn(), onDecline: vi.fn(), onMore: vi.fn(), onAskAgain: vi.fn(), onClose: vi.fn() };
const body = { fontSize: 17, lineHeight: 24 };
let dispose: () => void;
function mount(node: ReactNode) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  dispose = () => act(() => root.unmount());
  act(() => root.render(node));
  const press = (label: string) => act(() => [...host.querySelectorAll("button")].find((item) => item.textContent === label)!.click());
  const markdown = () => [...host.querySelectorAll("article")].map((item) => item.textContent);
  return { host, press, markdown };
}
afterEach(() => { dispose(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

it.each(["open", "applied", "declined", "superseded", "stale"] as const)("keeps %s text folded in the timeline", (status) => {
  const onOpen = vi.fn();
  const { host, markdown } = mount(<ProposalCard {...actions} proposal={{ ...proposal, status }} onOpen={onOpen} />);
  expect(host.textContent).toContain(`${copy.modified} 1 · ${copy.added} 1`);
  expect(markdown()).toEqual([]);
  expect(host.querySelectorAll("button")).toHaveLength(1);
  act(() => host.querySelector("button")!.click());
  expect(onOpen).toHaveBeenCalledOnce();
});

it("passes separate intact blocks to the native Markdown reader, then previews only the new text", () => {
  const { host, press, markdown } = mount(<ProposalReview {...actions} proposal={proposal} body={body} />);
  expect(host.textContent).toContain("바뀐 곳만");
  expect(host.textContent).not.toContain("Changes");
  expect(markdown()).toEqual(["Before text", "**After** text", "- Extra"]);
  press(copy.showOne);
  expect(markdown()[0]).toBe("## Heading");
  press(copy.fullPreview);
  expect(markdown()).toEqual(["## Heading", "**After** text", "- Extra"]);
  press(copy.keepAsIs);
  expect(actions.onDecline).toHaveBeenCalledOnce();
  press(copy.apply);
  expect(actions.onApply).toHaveBeenCalledOnce();
  press(copy.more);
  expect(actions.onClose).toHaveBeenCalledBefore(actions.onMore);
});

it("returns to the composer from a stale review without offering Apply", () => {
  const { host, press } = mount(<ProposalReview {...actions} proposal={{ ...proposal, status: "stale" }} body={body} />);
  expect(host.textContent).not.toContain(copy.apply);
  press(copy.askAgain);
  expect(actions.onClose).toHaveBeenCalledBefore(actions.onAskAgain);
  expect(host.querySelector("section")).toBeNull();
});

it("keeps picture previews inline", () => {
  const { host } = mount(<ProposalCard {...actions} proposal={{ ...proposal, kind: "icon", image: "data:image/png;base64,AA" }} onOpen={vi.fn()} />);
  expect(host.querySelector("img")).not.toBeNull();
  expect(host.textContent).toContain(copy.apply);
});
