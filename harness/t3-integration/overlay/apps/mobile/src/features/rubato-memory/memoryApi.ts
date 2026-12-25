import type { EnvironmentId } from "@t3tools/contracts";

import { awaitPrepared, isRubatoRequestError, rubatoFetch, RubatoRequestError } from "../companions/rubatoHttp";
import {
  parseFileDetailResponse,
  parseFilesResponse,
  parseSearchResponse,
  parseStoresResponse,
  parseUserViewResponse,
} from "./memoryLogic";
import type {
  MemoryDeleteResult,
  MemoryFileDetail,
  MemoryFileEntry,
  MemorySaveResult,
  MemorySearchHit,
  MemoryStoreSummary,
  UserMemoryView,
} from "./memoryTypes";

export const MEMORY_ROUTE = "/rubato/memory";
const DEFAULT_TIMEOUT_MS = 15_000;
const SEARCH_TIMEOUT_MS = 30_000;
const CONNECT_WAIT_MS = 5_000;

export interface MemoryCallOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly waitForConnectionMs?: number;
}

export async function callMemoryAction<T = unknown>(
  environmentId: EnvironmentId,
  action: string,
  body: Record<string, unknown> = {},
  options: MemoryCallOptions = {},
): Promise<T> {
  const prepared = await awaitPrepared(
    environmentId,
    options.waitForConnectionMs ?? CONNECT_WAIT_MS,
    options.signal,
  );
  if (!prepared) {
    throw new RubatoRequestError({
      code: "unavailable",
      message: "This Mac is not connected.",
      status: 0,
    });
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const abort = () => controller.abort();
  if (options.signal?.aborted) abort();
  else options.signal?.addEventListener("abort", abort);

  let response: Response;
  try {
    const baseUrl = prepared.httpBaseUrl.replace(/\/+$/, "");
    response = await rubatoFetch(prepared, `${baseUrl}${MEMORY_ROUTE}/${action}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (cause) {
    if (isRubatoRequestError(cause)) throw cause;
    throw new RubatoRequestError({
      code: "network",
      message:
        cause instanceof Error && cause.name === "AbortError"
          ? "The Mac did not answer in time."
          : "Could not reach the Mac.",
      status: 0,
    });
  } finally {
    options.signal?.removeEventListener("abort", abort);
    clearTimeout(timer);
  }

  const payload = (await response.json().catch(() => null)) as
    | (Record<string, unknown> & { error?: { code?: string; message?: string } | string })
    | null;

  if (!response.ok) {
    const error = payload?.error;
    const code =
      typeof error === "object" && typeof error?.code === "string"
        ? error.code
        : response.status === 401 || response.status === 403
          ? "unauthorized"
          : `http-${response.status}`;
    const message =
      typeof error === "object" && typeof error?.message === "string"
        ? error.message
        : typeof error === "string"
          ? error
          : response.status === 401 || response.status === 403
            ? "This connection is not allowed to manage memory settings."
            : `The Mac returned an error (HTTP ${response.status}).`;
    throw new RubatoRequestError({ code, message, status: response.status });
  }

  return payload as T;
}

export const memoryApi = {
  async stores(
    environmentId: EnvironmentId,
    options?: MemoryCallOptions,
  ): Promise<{ readonly stores: readonly MemoryStoreSummary[] }> {
    return parseStoresResponse(await callMemoryAction(environmentId, "stores", {}, options));
  },

  async files(
    environmentId: EnvironmentId,
    store: string,
    options?: MemoryCallOptions,
  ): Promise<{ readonly store: string; readonly files: readonly MemoryFileEntry[]; readonly truncated: boolean }> {
    return parseFilesResponse(await callMemoryAction(environmentId, "files", { store }, options));
  },

  async file(
    environmentId: EnvironmentId,
    store: string,
    filePath: string,
    options?: MemoryCallOptions,
  ): Promise<MemoryFileDetail> {
    return parseFileDetailResponse(await callMemoryAction(environmentId, "file", { store, path: filePath }, options));
  },

  async saveFile(
    environmentId: EnvironmentId,
    params: {
      readonly store: string;
      readonly path: string;
      readonly content: string;
      readonly message?: string;
      readonly revision?: string;
    },
  ): Promise<MemorySaveResult> {
    const body: Record<string, unknown> = {
      store: params.store,
      path: params.path,
      content: params.content,
      ...(params.revision ? { revision: params.revision } : {}),
      ...(params.message?.trim() ? { message: params.message.trim() } : {}),
    };
    const raw = await callMemoryAction<Record<string, unknown>>(environmentId, "save-file", body);
    return {
      store: typeof raw?.store === "string" ? raw.store : params.store,
      path: typeof raw?.path === "string" ? raw.path : params.path,
      content: typeof raw?.content === "string" ? raw.content : params.content,
      commit: typeof raw?.commit === "string" ? raw.commit : null,
      ...(typeof raw?.revision === "string" ? { revision: raw.revision } : {}),
    };
  },

  async deleteFile(
    environmentId: EnvironmentId,
    params: { readonly store: string; readonly path: string; readonly revision?: string },
  ): Promise<MemoryDeleteResult> {
    const raw = await callMemoryAction<Record<string, unknown>>(environmentId, "delete-file", {
      store: params.store,
      path: params.path,
      ...(params.revision ? { revision: params.revision } : {}),
    });
    return {
      store: typeof raw?.store === "string" ? raw.store : params.store,
      path: typeof raw?.path === "string" ? raw.path : params.path,
      commit: typeof raw?.commit === "string" ? raw.commit : null,
    };
  },

  async search(
    environmentId: EnvironmentId,
    query: string,
    options?: MemoryCallOptions,
  ): Promise<{ readonly engine: "msearch" | "plain"; readonly results: readonly MemorySearchHit[] }> {
    return parseSearchResponse(
      await callMemoryAction(environmentId, "search", { query }, {
        ...options,
        timeoutMs: options?.timeoutMs ?? SEARCH_TIMEOUT_MS,
      }),
    );
  },

  async userView(environmentId: EnvironmentId, options?: MemoryCallOptions): Promise<UserMemoryView> {
    return parseUserViewResponse(
      await callMemoryAction(environmentId, "user-view", {}, {
        ...options,
        timeoutMs: options?.timeoutMs ?? 60_000,
      }),
    );
  },
};
