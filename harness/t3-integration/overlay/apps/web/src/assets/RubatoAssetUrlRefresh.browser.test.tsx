import { useEffect, useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { AssetResource, EnvironmentId, ThreadId } from "@t3tools/contracts";
import { Option } from "effect";
import { render, stubGlobal } from "../../test/render";

const state = vi.hoisted(() => ({ baseUrl: "http://localhost:3773", calls: 0 }));
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  usePreparedConnection: () => Option.some({ httpBaseUrl: state.baseUrl }),
}));
vi.mock(import("~/state/filesystem"), async (original) => ({ ...(await original()), useFilesystemReadAccess: () => null }));
vi.mock(import("~/state/assets"), async (original) => ({ ...(await original()), assetEnvironment: { createUrl: vi.fn() } }));
// The real query runner returns a new closure each render too.
vi.mock(import("~/state/use-atom-query-runner"), () => ({
  useAtomQueryRunner: () => async () => {
    state.calls++;
    return { _tag: "Success", value: { relativeUrl: "/assets/document" } };
  },
}));

import { useAssetUrlRefresh } from "./assetUrls";
import { AttachmentFilePreview } from "../components/files/AttachmentFilePreview";

describe("attachment URL refresh identity", () => {
  it("is stable for equivalent resources but changes for a new document or connection", async () => {
    const callbacks: Array<() => Promise<string | null>> = [];
    function Probe({ resource }: { resource: AssetResource }) {
      const refresh = useAssetUrlRefresh(EnvironmentId.make("local"), resource);
      useEffect(() => { callbacks.push(refresh); });
      return null;
    }
    const resource = (path: string): AssetResource => ({ _tag: "media-file", threadId: ThreadId.make("thread"), path });
    await using screen = await render(<Probe resource={resource("/tmp/report.md")} />, { router: false });
    await screen.rerender(<Probe resource={resource("/tmp/report.md")} />);
    expect(callbacks[1]).toBe(callbacks[0]);
    await screen.rerender(<Probe resource={resource("/tmp/other.md")} />);
    expect(callbacks[2]).not.toBe(callbacks[1]);
    state.baseUrl = "http://localhost:4000";
    await screen.rerender(<Probe resource={resource("/tmp/other.md")} />);
    expect(callbacks[3]).not.toBe(callbacks[2]);
    state.baseUrl = "http://localhost:3773";
  });

  it("authorizes once when a preview publishes its loaded document URL", async () => {
    state.calls = 0;
    function Preview() {
      const refresh = useAssetUrlRefresh(EnvironmentId.make("local"), {
        _tag: "media-file", threadId: ThreadId.make("thread"), path: "/tmp/report.md",
      });
      const [url, setUrl] = useState<string | null>(null);
      useEffect(() => { void refresh().then(setUrl); }, [refresh]);
      return <output>{url}</output>;
    }
    await using screen = await render(<Preview />, { router: false });
    await expect.element(screen.getByRole("status")).toHaveTextContent("http://localhost:3773/assets/document");
    await screen.rerender(<Preview />);
    expect(state.calls).toBe(1);
  });

  it("keeps the actual markdown attachment visible without refetching on rerender", async () => {
    state.calls = 0;
    const fetchDocument = vi.fn(async () => new Response("# Attachment recovery\n\nDocument contents stay visible."));
    using _fetch = stubGlobal("fetch", fetchDocument);
    const preview = () => <AttachmentFilePreview
      name="report.md" mimeType="text/markdown" sizeBytes={64}
      asset={{ environmentId: EnvironmentId.make("local"), resource: {
        _tag: "media-file", threadId: ThreadId.make("thread"), path: "/tmp/report.md",
      } }}
    />;
    await using screen = await render(preview(), { router: false });
    await expect.element(screen.getByText("Document contents stay visible.")).toBeVisible();
    await screen.rerender(preview());
    await expect.element(screen.getByText("Document contents stay visible.")).toBeVisible();
    expect(state.calls).toBe(1);
    expect(fetchDocument).toHaveBeenCalledTimes(1);
  });
});
