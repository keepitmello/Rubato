import { expect, it, vi } from "vite-plus/test";
import "~/index.css";
import { render } from "../../../test/render";
import { RubatoBrowserAgentSettingsSection } from "./RubatoBrowserAgentSettings";

const service = vi.hoisted(() => ({ status: vi.fn(), update: vi.fn() }));
vi.mock("../../state/rubatoBrowserAgentSettings", () => ({ rubatoBrowserAgentSettings: service }));
vi.mock("./RubatoMemorySettings", () => ({ useReadyEnvironmentId: () => "primary" }));
vi.mock("./RubatoAgentAllocation", () => ({
  RubatoBrowserModelAssignments: ({ environmentId }: { environmentId: string }) => (
    <div data-editor={environmentId} />
  ),
}));

it("keeps the selection and editors together until the host saves a new backend", async () => {
  const aside = {
    backend: "aside", effectiveBackend: "ego", asideSupported: true,
    installed: { aside: false, ego: true },
  };
  service.status.mockResolvedValue(aside);
  service.update.mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce({ ...aside, backend: "ego" }).mockResolvedValueOnce(aside);
  await using screen = await render(<RubatoBrowserAgentSettingsSection />);
  const asideButton = screen.getByRole("button", { name: /Aside/ });
  const egoButton = screen.getByRole("button", { name: /ego/ });
  const editor = () => screen.container.querySelector('[data-editor="primary"]');
  await expect.element(asideButton).toHaveAttribute("aria-pressed", "true");
  expect(asideButton.element().textContent).toContain("Not installed");
  expect(egoButton.element().textContent).toContain("Installed");
  expect(editor()).toBeNull();
  using _error = vi.spyOn(console, "error").mockImplementation(() => {});
  await egoButton.click();
  expect(service.update).toHaveBeenCalledWith("primary", { backend: "ego" });
  await expect.element(asideButton).toHaveAttribute("aria-pressed", "true");
  expect(editor()).toBeNull();
  await egoButton.click();
  await expect.element(egoButton).toHaveAttribute("aria-pressed", "true");
  expect(editor()).not.toBeNull();
  await asideButton.click();
  await expect.element(asideButton).toHaveAttribute("aria-pressed", "true");
  expect(editor()).toBeNull();
});
