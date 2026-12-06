import type { EnvironmentId } from "@t3tools/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

const configs = {
  providerInstances: {},
  get: () => ({ providers: [{ instanceId: "rubato", driver: "rubato-pi" }] }),
};
const MEMO = { id: "file:/Users/me/prompts/memo.md", label: "비망록-v1.3", source: "/Users/me/prompts/memo.md" };
const GONE = { id: "file:/Users/me/prompts/gone.md", label: "사라진 것", source: "/Users/me/prompts/gone.md", missing: true };
const HELENA = { id: "file:/Users/me/agents/helena.md", label: "헬레나", source: "/Users/me/agents/helena.md" };

vi.mock("@effect/atom-react", async (original) => ({ ...(await original()), useAtomValue: () => configs }));
vi.mock("~/rpc/atomRegistry", () => ({ appAtomRegistry: { get: () => configs } }));
vi.mock("~/state/server", () => ({ environmentServerConfigsAtom: {}, serverEnvironment: { settingsValueAtom: () => ({}) } }));
vi.mock("~/state/rubatoHttp", () => ({
  postRubato: async (_environmentId: string, _route: string, action: string) =>
    action === "list" ? { prompts: [MEMO, GONE, HELENA] } : {},
}));
vi.mock("~/state/session", async () => {
  const Option = await import("effect/Option");
  return { usePreparedConnection: () => Option.some({}) };
});

import { render } from "../../../test/render";
import { RubatoSessionPromptFooter, sessionPromptChoice } from "./RubatoSessionPrompt";

const ENV = "env-1" as EnvironmentId;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the model picker's bottom row", () => {
  it("lists Rubato's own and the registered files that still exist, and chooses one", async () => {
    await using screen = await render(<RubatoSessionPromptFooter environmentId={ENV} draftKey="draft-menu" instanceId="rubato" />);
    await expect.element(screen.getByText("Rubato 기본")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: /시스템 프롬프트/ }));

    await expect.element(page.getByRole("menuitemradio", { name: /Rubato 기본/ })).toBeVisible();
    await expect.element(page.getByRole("menuitemradio", { name: /비망록-v1.3/ })).toBeVisible();
    expect(page.getByRole("menuitemradio", { name: /사라진 것/ }).elements()).toHaveLength(0);
    await expect.element(page.getByRole("menuitem", { name: /관리/ })).toBeVisible();
    // A browser page cannot say where a picked file lives, so it offers no registering.
    expect(page.getByRole("menuitem", { name: /파일에서 등록/ }).elements()).toHaveLength(0);

    await userEvent.click(page.getByRole("menuitemradio", { name: /헬레나/ }));
    await expect.element(screen.getByRole("button", { name: "시스템 프롬프트: 헬레나" })).toBeVisible();
    expect(sessionPromptChoice("draft-menu")).toMatchObject({ kind: "file", id: HELENA.id });
  });

  it("offers registering a file in the desktop app", async () => {
    vi.stubGlobal("desktopBridge", { getPathForFile: () => "/Users/me/new.md" });
    await using screen = await render(<RubatoSessionPromptFooter environmentId={ENV} draftKey="draft-desktop" instanceId="rubato" />);
    await userEvent.click(screen.getByRole("button", { name: /시스템 프롬프트/ }));
    await expect.element(page.getByRole("menuitem", { name: /파일에서 등록/ })).toBeVisible();
  });
});
