import "~/index.css";
import "./RubatoComposer.css";
import { createMemoryHistory } from "@tanstack/react-router";
import { ProviderInstanceId, WS_METHODS } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily, and its first transform (React Compiler over ~4k lines)
// takes 6-11s; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  answerRpc,
  dispatchedCommands,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";

import * as Effect from "effect/Effect";

const PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  ),
  (char) => char.charCodeAt(0),
);

/** Accepts every attachment upload without sending its bytes, until disposed. */
function acceptAttachmentUploads(): Disposable {
  const mint = answerRpc(WS_METHODS.attachmentsCreateUploadUrl, () =>
    Effect.succeed({ attachmentId: "upload-1", relativeUrl: "/upload", expiresAt: 0 }),
  );
  // Sending verifies each ready upload still exists on the server.
  const verify = answerRpc(WS_METHODS.assetsCreateUrl, () =>
    Effect.succeed({ relativeUrl: "/upload-1", expiresAt: 0 }),
  );
  const status = vi.spyOn(XMLHttpRequest.prototype, "status", "get").mockReturnValue(200);
  const send = vi.spyOn(XMLHttpRequest.prototype, "send").mockImplementation(function (
    this: XMLHttpRequest,
  ) {
    queueMicrotask(() => this.dispatchEvent(new ProgressEvent("load")));
  });
  return {
    [Symbol.dispose]: () => {
      send.mockRestore();
      status.mockRestore();
      mint[Symbol.dispose]();
      verify[Symbol.dispose]();
    },
  };
}
vi.mock("../../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock("~/env", () => ({ isElectron: true }));
// Feed a transcript at the microphone boundary, leaving the editor adapter and controls live.
vi.mock("./useRubatoVoiceInput", async (original) => {
  const actual = await original<typeof import("./useRubatoVoiceInput")>();
  return {
    ...actual,
    useRubatoVoiceInput(input: Parameters<typeof actual.useRubatoVoiceInput>[0]) {
      const voice = actual.useRubatoVoiceInput(input);
      return {
        ...voice,
        start: () => {
          heardContext(input.readContext());
          const draft = input.readDraft()!;
          input.commitDraft(`${draft.text} aloud`, draft.text.length + 6);
        },
      };
    },
  };
});
const { dial, heardContext } = vi.hoisted(() => ({ dial: vi.fn(), heardContext: vi.fn() }));
vi.mock("~/state/rubatoCompanion", async (original) => {
  const actual = await original<typeof import("~/state/rubatoCompanion")>();
  return {
    ...actual,
    useRubatoCompanion: () => ({
      ...actual.useRubatoCompanion(),
      companions: [{ id: "friend", threadId: "thread-model-pick", title: "Friend", settings: { enabled: true } }],
    }),
  };
});
vi.mock("~/state/rubatoCall", async (original) => {
  const actual = await original<typeof import("~/state/rubatoCall")>();
  return {
    ...actual,
    useCallableCompanion: () => ({ ready: true }),
    rubatoCallActions: { ...actual.rubatoCallActions, dial },
  };
});

it("keeps desktop controls ordered and sends the focused draft with its attachment after resizing", async () => {
  await page.viewport(1280, 850);
  const stored = {
    instanceId: ProviderInstanceId.make("codex"),
    model: "gpt-5.4",
    options: [{ id: "reasoningEffort", value: "high" }],
  };
  const thread = { ...threadWithHistory("thread-model-pick", 1), modelSelection: stored };
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText("Answer 0 for thread-model-pick.")).toBeVisible();

  using _uploads = acceptAttachmentUploads();
  const editor = page.getByTestId("composer-editor");
  await editor.click();
  const mic = page.getByRole("button", { name: "Dictate", exact: true });
  const call = page.getByRole("button", { name: "Start a call", exact: true });
  await expect.element(mic).toBeVisible();
  await call.click();
  expect(dial).toHaveBeenCalledWith(ENVIRONMENT_ID, "friend");
  await expect.element(editor).toHaveFocus();
  const clipboardData = new DataTransfer();
  clipboardData.items.add(new File([PNG], "shot.png", { type: "image/png" }));
  editor.element().dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  await expect.element(page.getByRole("img", { name: "shot.png" })).toBeVisible();
  await userEvent.keyboard("Describe this");
  await mic.click();
  const context = heardContext.mock.lastCall?.[0];
  expect(context).toBe(`${thread.title}. ${thread.id}: question 0. Answer 0 for ${thread.id}.`);
  expect(context).not.toContain("Describe this");
  expect(context).not.toContain("shot.png");
  await expect.element(editor).toHaveTextContent("Describe this aloud");
  await expect.element(editor).toHaveFocus();
  const attach = page.getByRole("button", { name: /^Attach files/ });
  const send = page.getByRole("button", { name: "Submit message", exact: true });
  await expect.element(send).toBeEnabled();
  for (const width of [1280, 620, 400, 1280]) {
    await page.viewport(width, 850);
    await vi.waitFor(() => {
      const footer = document.querySelector('[data-chat-composer-footer="true"]')!;
      const model = footer.querySelector('[data-chat-provider-model-picker="true"]')!;
      const row = [model, mic.element(), call.element(), attach.element(), send.element()];
      let previous: DOMRect | undefined;
      for (const control of row) {
        const rect = control.getBoundingClientRect();
        expect(rect.width).toBeGreaterThan(0);
        expect(rect.left).toBeGreaterThanOrEqual(0);
        expect(rect.right).toBeLessThanOrEqual(width);
        if (previous) {
          const wrapped = rect.top >= previous.bottom - 1;
          if (width === 1280) expect(wrapped).toBe(false);
          if (!wrapped) expect(rect.left, `control order at ${width}px`).toBeGreaterThanOrEqual(previous.right - 1);
        }
        previous = rect;
      }
      expect(footer.textContent).not.toContain("Full access");
    });
  }
  await expect.element(editor).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(dispatchedCommands()).toContainEqual(expect.objectContaining({
    type: "message.dispatch",
    threadId: thread.id,
    attachments: [expect.objectContaining({ type: "image", id: "upload-1" })],
  })));
}, 20000);
