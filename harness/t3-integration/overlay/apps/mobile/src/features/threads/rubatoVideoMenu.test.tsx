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

it("offers only camera, library and files even when the thread supports secrets", () => {
  const pick = vi.fn(async () => {});
  const files = vi.fn(async () => {});
  const secret = vi.fn();
  function render(supportsFiles: boolean) {
    renderToStaticMarkup(
      <ComposerAttachmentButton
        supportsFiles={supportsFiles} onPickMedia={pick} onPickFiles={files} onAddSecret={secret}
      />,
    );
    return menu.mock.calls.at(-1)![0];
  }
  expect(render(false).actions.map(({ id }) => id)).toEqual(["camera", "photos"]);
  const { actions, onPressAction } = render(true);
  expect(actions.map(({ id }) => id)).toEqual(["camera", "photos", "files"]);
  for (const event of ["photos", "files", "secret"]) onPressAction({ nativeEvent: { event } });
  expect(pick.mock.calls).toEqual([["library"]]);
  expect(files).toHaveBeenCalledOnce();
  expect(secret).not.toHaveBeenCalled();
});
