// Canonical prompt piece definitions, shared without dependencies so both the engine
// (companion.mjs) and staged pi-runtime hooks (prompt-piece-reminder.mjs) read one list.
export const PIECES = Object.freeze([
  Object.freeze({ id: 'preamble', editable: true }),
  Object.freeze({ id: 'soul', editable: true }),
  Object.freeze({ id: 'identity', editable: true }),
  Object.freeze({ id: 'user', editable: true }),
  Object.freeze({ id: 'companion', editable: true }),
  Object.freeze({ id: 'work', editable: true, optional: true }),
  Object.freeze({ id: 'tools', editable: false }),
  // Shared across companion personas, not with leads: chat has its own delivery channels.
  Object.freeze({ id: 'delivery', editable: false, shared: true }),
  Object.freeze({ id: 'memory', editable: true }),
  Object.freeze({ id: 'coda', editable: true }),
]);
