// Validation, secret handling and persistence belong to the running T3 version.
function settings(name, description, operations) {
  const path = `/rubato/desktop/${name}`;
  return {
    description,
    operations,
    async show(ctx) { return ctx.request(path); },
    async change(ctx, operation, input) {
      if (!Object.hasOwn(operations, operation)) throw new Error('Unknown desktop settings operation');
      if (!input || typeof input !== 'object' || Array.isArray(input) || !Object.keys(input).length) {
        throw new Error('Expected a non-empty settings object');
      }
      return ctx.request(path, { method: 'POST', body: { operation, input } });
    },
  };
}

export const domains = {
  desktop: settings('client', 'Desktop windows: language, sidebar, display, sounds, notifications and dictation.', {
    patch: 'Pass changed fields directly, e.g. {"language":"ko"}. Each supplied field replaces its previous value. See choices for the live client schema.',
  }),
  server: settings('server', 'T3 server settings, including providers, projects, speech and MCP. Secrets are redacted.', {
    patch: 'Pass a T3 server settings patch directly. Use choices for writable fields and nested patch shapes; omit unchanged fields.',
  }),
  keybindings: settings('keybindings', 'Desktop keyboard shortcuts and conditions. Shows resolved bindings, custom rules and validation issues.', {
    upsert: 'Save {command,key,when?,replace?:{command,key,when?}}. Example: {"command":"sidebar.toggle","key":"mod+b"}.',
    remove: 'Remove an exact custom rule {command,key,when?}; inherited defaults may become active again.',
  }),
};
