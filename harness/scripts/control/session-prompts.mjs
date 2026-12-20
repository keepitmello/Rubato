import { dirname, resolve } from "node:path";
import {
  listSessionPrompts, registerSessionPrompt, renameSessionPrompt, resolveSessionPrompt,
  sessionPromptPlaces, unregisterSessionPrompt,
} from "../../t3-integration/src/session-prompts.mjs";

const readOnly = { initialize: false };
const places = ctx => sessionPromptPlaces({ home: dirname(ctx.home) });

export const sessionPrompts = {
  description: "Choose a registered prompt file before starting a thread. Show {id} to read one. The selected file is read again at new context windows and compactions.",
  operations: {
    register: "Add a Markdown or text file {path} to the session prompt picker.",
    rename: "Set the displayed name with {id,label}.",
    unregister: "Remove {id} from the picker without deleting the source file.",
    prepare: "Set a registered prompt for an unstarted thread with {id,instanceId,threadId}.",
  },
  async show(ctx, { id, threadId }) {
    const registry = places(ctx);
    const entries = await listSessionPrompts(registry, readOnly);
    const values = threadId
      ? await ctx.request("/rubato/session-prompts/thread", { method: "POST", body: { threadId } })
      : id === undefined ? entries : await resolveSessionPrompt({ id }, registry, readOnly);
    return { values, choices: { id: entries.map(item => item.id) } };
  },
  async change(ctx, operation, { path, id, label, instanceId, threadId }) {
    const registry = places(ctx);
    if (operation === "prepare") return ctx.request("/rubato/session-prompts/prepare", { method: "POST", body: { id, instanceId, threadId } });
    if (operation === "register") return registerSessionPrompt(resolve(ctx.cwd, path), registry);
    if (operation === "rename") return renameSessionPrompt(id, label, registry);
    return unregisterSessionPrompt(id, registry);
  },
};
