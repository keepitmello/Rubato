import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vite-plus/test";
import { ComposerAttachmentButton } from "./ComposerAttachmentButton";

type Menu = {
  actions: { id: string; title: string }[];
  onPressAction: (event: { nativeEvent: { event: string } }) => void;
};

const { menu } = vi.hoisted(() => ({ menu: vi.fn<(_: Menu) => null>(() => null) }));
vi.mock("react-native", () => ({ Pressable: () => null }));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/Menu", () => ({ Menu: menu }));
vi.mock("../../components/ui/useAndroidControlSizing", () => ({ useAndroidControlSizing: () => ({ scale: 1 }) }));
vi.mock("./ComposerCamera", () => ({ useComposerCamera: () => ({ camera: null }) }));

it("keeps Photo Library original and exposes a separate compression action only with video support", () => {
  const pick = vi.fn(async () => {});
  function render(supportsFiles: boolean) {
    renderToStaticMarkup(<ComposerAttachmentButton supportsFiles={supportsFiles} onPickMedia={pick} />);
    return menu.mock.calls.at(-1)![0];
  }
  expect(render(false).actions.some((action) => action.id === "compressed-video")).toBe(false);
  const { actions, onPressAction } = render(true);
  expect(actions.find((action) => action.id === "compressed-video")?.title).toBe("Attach Compressed Video");
  onPressAction({ nativeEvent: { event: "photos" } });
  onPressAction({ nativeEvent: { event: "compressed-video" } });
  expect(pick.mock.calls).toEqual([["library"], ["compressed-video"]]);
});
