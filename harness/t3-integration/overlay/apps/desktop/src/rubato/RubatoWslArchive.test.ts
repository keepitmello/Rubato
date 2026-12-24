import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import { ensureWslRuntimeArchive, WSL_ARCHIVE_FILENAME, wslArchiveDownloadUrl } from "./RubatoWslArchive.ts";

const sha256 = (data: Buffer | string) => NodeCrypto.createHash("sha256").update(data).digest("hex");

describe("RubatoWslArchive", () => {
  it("uses the bundled archive without network when present", async () => {
    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "rubato-wsl-arc-"));
    try {
      const payload = Buffer.from("bundled-wsl-runtime");
      const bundled = NodePath.join(dir, WSL_ARCHIVE_FILENAME);
      await NodeFSP.writeFile(bundled, payload);
      let fetched = 0;
      const res = await ensureWslRuntimeArchive({
        resourcesPath: dir,
        expectedSha256: sha256(payload),
        version: "0.2.7",
        env: { LOCALAPPDATA: dir },
        fetchImpl: (async () => { fetched += 1; throw new Error("unexpected fetch"); }) as typeof fetch,
      });
      expect(res).toEqual({ path: bundled, source: "bundled" });
      expect(fetched).toBe(0);
      await NodeFSP.writeFile(bundled, "corrupt");
      await expect(ensureWslRuntimeArchive({ resourcesPath: dir, version: "0.2.7", expectedSha256: sha256(payload) }))
        .rejects.toThrow(/SHA-256 mismatch/);
    } finally {
      await NodeFSP.rm(dir, { recursive: true, force: true });
    }
  });

  it("removes the partial archive before rejecting a broken download", async () => {
    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "rubato-wsl-broken-"));
    try {
      const fetchImpl = (async () => new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(8192));
          setImmediate(() => controller.error(new Error("connection interrupted")));
        },
      }))) as typeof fetch;
      await expect(ensureWslRuntimeArchive({
        resourcesPath: dir, expectedSha256: sha256("broken"), version: "0.2.7",
        env: { LOCALAPPDATA: dir }, fetchImpl,
      })).rejects.toThrow(/connection interrupted/);
      expect((await NodeFSP.readdir(dir, { recursive: true })).filter((name) => name.includes(".tmp-"))).toEqual([]);
    } finally {
      await NodeFSP.rm(dir, { recursive: true, force: true });
    }
  });

  it("downloads once, verifies SHA-256, caches on disk, and reuses cache on subsequent calls", async () => {
    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "rubato-wsl-dl-"));
    try {
      const resources = NodePath.join(dir, "resources");
      const localAppData = NodePath.join(dir, "local");
      await NodeFSP.mkdir(resources, { recursive: true });
      const payload = Buffer.from("downloaded-wsl-runtime-bytes");
      const expected = sha256(payload);
      let calls = 0;
      let seenUrl = "";
      const fetchImpl = (async (url: string | URL | Request) => {
        calls += 1;
        seenUrl = String(url);
        return new Response(payload, { status: 200 });
      }) as typeof fetch;

      const first = await ensureWslRuntimeArchive({
        resourcesPath: resources,
        expectedSha256: expected,
        version: "0.2.7",
        env: { LOCALAPPDATA: localAppData },
        fetchImpl,
        log: () => {},
      });
      expect(first.source).toBe("downloaded");
      expect(seenUrl).toBe(wslArchiveDownloadUrl("0.2.7", {}));
      expect(NodeFS.existsSync(first.path)).toBe(true);
      expect(calls).toBe(1);

      const second = await ensureWslRuntimeArchive({
        resourcesPath: resources,
        expectedSha256: expected,
        version: "0.2.7",
        env: { LOCALAPPDATA: localAppData },
        fetchImpl,
        log: () => {},
      });
      expect(second).toEqual({ path: first.path, source: "cache" });
      expect(calls).toBe(1);
    } finally {
      await NodeFSP.rm(dir, { recursive: true, force: true });
    }
  });

  it("rejects mismatched SHA-256 and leaves no corrupted file in cache", async () => {
    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "rubato-wsl-bad-"));
    try {
      const resources = NodePath.join(dir, "resources");
      const localAppData = NodePath.join(dir, "local");
      await NodeFSP.mkdir(resources, { recursive: true });
      const expected = sha256("expected");
      await expect(
        ensureWslRuntimeArchive({
          resourcesPath: resources,
          expectedSha256: expected,
          version: "0.2.7",
          env: { LOCALAPPDATA: localAppData },
          fetchImpl: (async () => new Response("tampered", { status: 200 })) as typeof fetch,
          log: () => {},
        }),
      ).rejects.toThrow(/SHA-256 mismatch/);
      const cacheDir = NodePath.join(localAppData, "Rubato", "wsl-runtime");
      const leftover = NodeFS.existsSync(cacheDir) ? await NodeFSP.readdir(cacheDir) : [];
      expect(leftover).toEqual([]);
    } finally {
      await NodeFSP.rm(dir, { recursive: true, force: true });
    }
  });
});
