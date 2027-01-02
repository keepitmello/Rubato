// @vitest-environment jsdom
import { act, type ReactNode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { RoomPicturesScreen } from "./RoomPicturesScreen";

const state = vi.hoisted(() => ({ dispatch: vi.fn(), alert: vi.fn(), fetch: vi.fn(), focused: true }));
const params = { companionId: "segno", environmentId: "mac", threadId: "room" };
vi.mock("@react-navigation/native", () => ({
  useNavigation: () => ({ dispatch: state.dispatch }), useRoute: () => ({ params }),
  CommonActions: { navigate: (name: string, params: unknown) => ({ name, params }) },
  useFocusEffect: (effect: () => () => void) =>
    useEffect(() => state.focused ? effect() : undefined, [effect, state.focused]),
}));
vi.mock("./copy", () => ({ copy: { roomPictures: "Photos", pictureFailed: "Could not open photo", retryHint: "Try again" } }));
vi.mock("./avatarPicture", () => ({ fetchRoomPicture: state.fetch }));
vi.mock("./roomThread", () => ({ useRoomTurnItems: () => [] }));
vi.mock("@t3tools/client-runtime/work-log/thread-feed", () => ({ createThreadFeedCache: () => ({}), buildThreadFeed: () => [] }));
vi.mock("./pictureModel", () => ({ roomPictures: () => [{ key: "photo", resource: { path: "/photo.jpg" } }] }));
vi.mock("../../state/assets", () => ({ useAssetUrl: () => null }));
vi.mock("../../lib/rubatoResponsive", () => ({ columnStyle: () => ({}), pictureGrid: () => ({ size: 100, columns: 3 }) }));
vi.mock("expo-image", () => ({ Image: () => null }));
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock("../../components/ui/AppText", () => ({ AppText: ({ children }: { children: ReactNode }) => <span>{children}</span> }));
vi.mock("react-native", () => ({
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Pressable: ({ children, onPress }: { children: ReactNode; onPress: () => void }) => <button onClick={onPress}>{children}</button>,
  FlatList: ({ data, renderItem }: { data: unknown[]; renderItem: (row: { item: unknown }) => ReactNode }) => renderItem({ item: data[0] }),
  ActivityIndicator: () => <progress />, Alert: { alert: state.alert },
}));

function mount() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  state.focused = true;
  const host = document.createElement("div");
  const root = createRoot(host);
  const render = () => act(() => root.render(<RoomPicturesScreen route={{ params }} />));
  render();
  return { host, focus: (focused: boolean) => { state.focused = focused; render(); },
    pick: () => act(() => host.querySelector("button")!.click()), unmount: () => act(() => root.unmount()) };
}
function download() {
  let finish!: (result: { uri: string; width: number; height: number }) => void;
  let fail!: (error: Error) => void;
  state.fetch.mockReturnValueOnce(new Promise((resolve, reject) => { finish = resolve; fail = reject; }));
  return { saved: (uri: string) => act(async () => finish({ uri, width: 12, height: 10 })),
    failed: () => act(async () => fail(new Error("Disconnected"))) };
}
afterEach(() => { vi.clearAllMocks(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("discards an old download without losing the next selection when the picker regains focus", async () => {
  const screen = mount();
  try {
    const first = download(); screen.pick();
    screen.focus(false); screen.focus(true);
    const second = download(); screen.pick();
    await first.saved("old.jpg");
    expect(state.dispatch).not.toHaveBeenCalled();
    expect(screen.host.querySelector("progress")).not.toBeNull();
    await second.saved("new.jpg");
    expect(state.dispatch).toHaveBeenCalledTimes(1);
    expect(state.dispatch).toHaveBeenCalledWith({ name: "CompanionAvatarCrop",
      params: { companionId: "segno", environmentId: "mac", uri: "new.jpg", width: "12", height: "10", depth: "2" } });
  } finally { screen.unmount(); }
});

it("ignores a download error after dismissing the picker but reports it while still open", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const screen = mount();
  const first = download(); screen.pick();
  await first.failed();
  expect(state.alert).toHaveBeenCalledTimes(1);
  expect(screen.host.querySelector("progress")).toBeNull();
  const retry = download(); screen.pick(); screen.unmount();
  await retry.failed();
  expect(state.alert).toHaveBeenCalledTimes(1);
});
