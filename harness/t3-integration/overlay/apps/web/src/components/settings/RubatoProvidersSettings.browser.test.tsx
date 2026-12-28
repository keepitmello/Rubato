import "~/index.css";
import "~/rubatoPolish.css";
import { rubatoAuthAccountNameKey } from "@t3tools/shared/rubatoAccountPrefs";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import type { AuthStatus } from "../../state/rubatoAuth";
import { RubatoProvidersSettingsPanel } from "./RubatoProvidersSettings";

const fixture = vi.hoisted(() => ({
  environmentId: "local",
  provider: "openai",
  account: "test-account",
  command: vi.fn(async (_input: unknown) => undefined),
}));

vi.mock("../../state/environments", async (original) => ({
  ...await original<typeof import("../../state/environments")>(),
  usePrimaryEnvironmentId: () => fixture.environmentId,
  useEnvironments: () => ({
    environments: [{
      environmentId: fixture.environmentId,
      label: "This device",
      entry: { enabled: true, target: { _tag: "PrimaryConnectionTarget" } },
      connection: { phase: "connected" },
      serverConfig: null,
    }],
  }),
}));
vi.mock("../../state/session", async (original) => {
  const { some } = await import("effect/Option");
  return {
    ...await original<typeof import("../../state/session")>(),
    usePreparedConnection: () => some({}),
    useEnvironmentSessionState: () => ({ data: null, isPending: false, hasError: false }),
  };
});
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => fixture.command }));
vi.mock("../../state/rubatoAuth", async (original) => ({
  ...await original<typeof import("../../state/rubatoAuth")>(),
  rubatoAuth: {
    status: async (): Promise<AuthStatus> => ({
      setupToken: { path: "", account: "" },
      providers: [{
        id: fixture.provider, label: "OpenAI", methods: ["oauth"], state: "connected",
        accounts: [{
          name: fixture.account, source: "login", type: "oauth",
          state: "connected", pinned: false, removable: true,
        }],
      }],
    }),
    customModels: async () => ({ providers: {} }),
    effort: async () => ({ defaultLevel: null, models: {} }),
  },
}));

it("splits the provider rail only when its own container is wide enough", async () => {
  await page.viewport(1280, 900);
  await using screen = await render(<div style={{ width: 500 }}><RubatoProvidersSettingsPanel /></div>);
  const rail = screen.getByRole("navigation", { name: "Providers" });
  await expect.element(rail).toBeInTheDocument();
  const group = rail.element().parentElement!;
  const section = screen.container.querySelector("#rubato-providers")!;
  const host = screen.container.firstElementChild as HTMLElement;
  const gutters = host.clientWidth - section.clientWidth;

  host.style.width = `${699 + gutters}px`;
  expect(getComputedStyle(group).display).not.toBe("grid");
  host.style.width = `${700 + gutters}px`;
  expect(getComputedStyle(group).display).toBe("grid");
  expect(rail.element().getBoundingClientRect().width).toBe(240);
});

it("keeps both rename actions clickable even at the old 176px detail width", async () => {
  await page.viewport(800, 900);
  await using screen = await render(<div style={{ width: 500 }}><RubatoProvidersSettingsPanel /></div>);
  const rename = async () => {
    await screen.getByRole("button", { name: "Account actions" }).click();
    await page.getByRole("menuitem", { name: "Rename" }).click();
    await expect.element(screen.getByRole("textbox", { name: "Account name" })).toBeVisible();
  };
  await rename();
  const host = screen.container.firstElementChild as HTMLElement;
  const section = screen.container.querySelector("#rubato-providers")!;
  const gutters = host.clientWidth - section.clientWidth;
  host.style.width = `${176 + gutters}px`;

  const input = screen.getByRole("textbox", { name: "Account name" });
  const row = input.element().closest('[data-slot="settings-row"]')!;
  expect(input.element().closest('[data-slot="input-control"]')!.getBoundingClientRect().right)
    .toBeLessThanOrEqual(row.getBoundingClientRect().right);

  const save = screen.getByRole("button", { name: "Save name" });
  const cancel = screen.getByRole("button", { name: "Cancel rename" });
  for (const action of [save, cancel]) {
    const button = action.element();
    button.scrollIntoView({ block: "center" });
    const bounds = button.getBoundingClientRect();
    expect(button.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2))).toBe(true);
  }
  await cancel.click();
  await expect.element(cancel).not.toBeInTheDocument();
  expect(fixture.command).not.toHaveBeenCalled();

  await rename();
  await input.fill("Work account");
  await save.click();
  expect(fixture.command).toHaveBeenCalledWith({
    environmentId: fixture.environmentId,
    input: { patch: { rubatoAccountNames: { [rubatoAuthAccountNameKey(fixture.provider, fixture.account)]: "Work account" } } },
  });
});
