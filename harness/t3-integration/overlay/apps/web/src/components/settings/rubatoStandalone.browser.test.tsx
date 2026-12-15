import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { useState } from "react";

import { render } from "../../../test/render";
import { RubatoStandalonePage } from "../RubatoStandalonePage";
import { SidebarProvider } from "../ui/sidebar";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";

function PageWithDialog() {
  const [open, setOpen] = useState(true);
  return (
    <SidebarProvider defaultOpen>
      <RubatoStandalonePage title="Memory">
        <p>Memory page</p>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogPopup>
            <DialogTitle>Forget this memory?</DialogTitle>
            <button type="button" onClick={() => setOpen(false)}>
              Keep
            </button>
          </DialogPopup>
        </Dialog>
      </RubatoStandalonePage>
    </SidebarProvider>
  );
}

it("keeps a standalone page open when Escape closes a dialog inside it, then goes back on the next Escape", async () => {
  await using screen = await render(<PageWithDialog />, { router: "/memory" });
  expect(screen.container.querySelector("h1")?.textContent).toBe("Memory");
  const dialog = page.getByRole("dialog");
  await expect.element(dialog).toBeVisible();

  await userEvent.keyboard("{Escape}");
  await expect.element(dialog).not.toBeInTheDocument();
  expect(screen.container.textContent).toContain("Memory page");
  expect(screen.router?.state.location.pathname).toBe("/memory");

  await userEvent.keyboard("{Escape}");
  await vi.waitFor(() => expect(screen.router?.state.location.pathname).toBe("/"));
});
