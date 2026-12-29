import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { PRIMARY_LOCAL_ENVIRONMENT_ID, type DesktopBridge } from "@t3tools/contracts/ipc";
import type { ComposerFileAttachment } from "../../composerDraftStore";
import { fileContextReference } from "../../lib/composerContextRecords";
import { isVideoFile } from "../../lib/rubatoVideoUpload";
import type { ComposerSendSnapshot } from "../ChatView.logic";
import { composerDraftContentChanged } from "./composerSend.logic";
import type { FolderDropTarget } from "./folderDrop";

type Bridge = Pick<DesktopBridge, "getPathForFile" | "toLocalBackendPath">;

/** The primary can be a configured web origin when Electron has no managed backend. */
export function trustedVideoTarget(
  resolve: (trustSavedLoopback: boolean) => FolderDropTarget,
  allowed: (target: FolderDropTarget) => boolean,
  isHost: boolean,
  bridge: Pick<DesktopBridge, "getLocalEnvironmentBootstraps"> | undefined,
): FolderDropTarget {
  if (!bridge) return "remote";
  try {
    const target = resolve(false);
    if (target === "remote" || !allowed(target)) return "remote";
    if (isHost && target === "local") return target;
    const id = target === "local" ? PRIMARY_LOCAL_ENVIRONMENT_ID : target.wslBackendId;
    return bridge.getLocalEnvironmentBootstraps().some((entry) => entry.id === id) ? target : "remote";
  } catch {
    return "remote";
  }
}

export function localVideoPath(
  attachment: ComposerFileAttachment,
  target: FolderDropTarget,
  bridge: Bridge | undefined,
): string | null {
  if (target === "remote" || !bridge || !attachment.file || !isVideoFile(attachment)) return null;
  try {
    const path = bridge.getPathForFile(attachment.file);
    return path && /^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(path) ? path : null;
  } catch {
    return null;
  }
}

/** Read only container metadata. Unsupported codecs must not force a transcode or block send. */
function videoMetadata(file: File) {
  return new Promise<{ durationSeconds?: number; width?: number; height?: number }>((resolve) => {
    const video = document.createElement("video");
    const url = URL.createObjectURL(file);
    const finish = () => {
      clearTimeout(timeout);
      video.onloadedmetadata = video.onerror = null;
      resolve({
        ...(Number.isFinite(video.duration) && video.duration > 0
          ? { durationSeconds: video.duration }
          : {}),
        ...(video.videoWidth && video.videoHeight
          ? { width: video.videoWidth, height: video.videoHeight }
          : {}),
      });
      video.removeAttribute("src");
      URL.revokeObjectURL(url);
    };
    const timeout = setTimeout(finish, 3000);
    video.preload = "metadata";
    video.onloadedmetadata = video.onerror = finish;
    video.src = url;
  });
}

async function describeOriginal(
  attachment: ComposerFileAttachment,
  target: FolderDropTarget,
  bridge: Bridge,
) {
  const original = localVideoPath(attachment, target, bridge);
  const file = attachment.file;
  if (!original || !file) return null;
  try {
    const path = typeof target === "string"
      ? original
      : await bridge.toLocalBackendPath(target.wslBackendId, original);
    // A path can survive a move, delete, or permission change since the pick.
    if (!path || (await file.slice(0, 1).arrayBuffer()).byteLength !== 1) return null;
    const metadata = await videoMetadata(file).catch(() => ({}));
    return `[Attached video (metadata only): ${JSON.stringify({
      name: attachment.name, path, sizeBytes: file.size, ...metadata,
    })}]`;
  } catch {
    return null;
  }
}

/** Keep real File objects in a movable draft. Only its destination-specific send gets paths. */
export async function localVideoSnapshot(
  draft: ComposerSendSnapshot,
  target: FolderDropTarget,
  bridge: Bridge,
): Promise<ComposerSendSnapshot> {
  const descriptions = await Promise.all(
    draft.files.map((file) => describeOriginal(file, target, bridge)),
  );
  if (!descriptions.some(Boolean)) return draft;
  const local = new Map<string, string>();
  const files = draft.files.filter((file, index) => {
    const description = descriptions[index];
    if (!description) return true;
    local.set(fileContextReference(file).contextId, description);
    return false;
  });
  const unmentioned = new Map(local);
  const text = replaceComposerContextReferences(draft.messageText, (ref) => {
    unmentioned.delete(ref.contextId);
    return local.get(ref.contextId) ?? ref.source;
  });
  return {
    ...draft,
    messageText: [text.trim(), ...unmentioned.values()].filter(Boolean).join("\n"),
    // `files` and `draftText` still restore the original chips if dispatch fails.
    attachments: [...draft.images, ...files],
  };
}

/** Share the composer's preparation lock and stale-draft guard while metadata is in flight. */
export function prepareVideoSend(
  draft: ComposerSendSnapshot,
  resolve: ((environmentId: EnvironmentId) => FolderDropTarget) | undefined,
  environmentId: EnvironmentId,
  lock: { current: boolean },
  readDraft: () => Parameters<typeof composerDraftContentChanged>[0],
  permitted: () => boolean,
): Promise<ComposerSendSnapshot | null> | null {
  if (!resolve || !window.desktopBridge || !draft.files.some(isVideoFile)) {
    return null;
  }
  const target = resolve(environmentId);
  if (target === "remote") return null;
  const before = readDraft();
  lock.current = true;
  return localVideoSnapshot(draft, target, window.desktopBridge)
    .then((send) => {
      if (!permitted() || composerDraftContentChanged(before, readDraft())) return null;
      const live = resolve(environmentId);
      const sameDisk = live === target ||
        (typeof target === "object" && typeof live === "object" && live.wslBackendId === target.wslBackendId);
      return sameDisk ? send : draft;
    })
    .finally(() => { lock.current = false; });
}
