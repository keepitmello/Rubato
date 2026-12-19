import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { PiCommandRejected } from './contracts.mjs';

// Both ends can call while a prompt is in flight: a session tool in the child
// can ask the router to deliver mail, including to a session awaiting our reply.
export function sessionPort(channel, methods, notify, fail) {
  let sequence = 0;
  const pending = new Map();
  const serving = new Map();
  const send = frame => {
    if (!channel.connected) return fail(new Error('Session process disconnected'));
    try { channel.send(frame, error => { if (error) fail(error); }); }
    catch (error) { fail(error); }
  };
  channel.on('message', async frame => {
    const { id, method, value, error } = frame;
    if (frame.cancel) return serving.get(id)?.abort();
    if (!id) {
      try { notify(frame); } catch (error) { fail(error); }
      return;
    }
    if (!method) {
      const call = pending.get(id);
      if (!call) return;
      pending.delete(id);
      if (error) {
        const Type = error.rejected ? PiCommandRejected : Error;
        call.reject(Object.assign(new Type(error.message), { code: error.code }));
      } else call.resolve(value);
      return;
    }
    const controller = new AbortController();
    serving.set(id, controller);
    try {
      if (!Object.hasOwn(methods, method)) throw new Error(`Unknown session operation: ${method}`);
      send({ id, value: await methods[method](value, controller.signal) });
    } catch (cause) {
      send({ id, error: { message: cause?.message ?? String(cause), code: cause?.code, rejected: cause instanceof PiCommandRejected } });
    } finally { serving.delete(id); }
  });
  return {
    send,
    async call(method, value, signal) {
      signal?.throwIfAborted();
      const id = ++sequence;
      const cancel = () => send({ id, cancel: true });
      signal?.addEventListener('abort', cancel, { once: true });
      try {
        return await new Promise((resolve, reject) => {
          pending.set(id, { resolve, reject });
          send({ id, method, value });
        });
      } finally { signal?.removeEventListener('abort', cancel); }
    },
    close(error) {
      for (const controller of serving.values()) controller.abort();
      for (const call of pending.values()) call.reject(error);
      pending.clear();
    },
  };
}

// One writer per app conversation. Only its bounded presentation records
// leave the child. The parent keeps the router lease until physical exit.
export class SessionProcess extends EventEmitter {
  constructor(metadata, { runtimeRoot, agentDir, link, entry = new URL('./session-child.mjs', import.meta.url) }) {
    super();
    this.id = randomUUID();
    this.metadata = metadata;
    this.options = { runtimeRoot, agentDir, link, entry };
    this.eventSequence = 0;
    this.terminated = new Promise(resolve => { this.finish = resolve; });
  }
  async start() {
    if (this.child || this.closed) throw new Error('Session already started or closed');
    const { runtimeRoot, agentDir, link, entry } = this.options;
    const child = this.child = fork(entry, [], {
      execArgv: [], serialization: 'advanced', stdio: ['ignore', 'inherit', 'inherit', 'ipc'], windowsHide: true,
    });
    const fail = error => {
      this.failure ??= error;
      if (!this.closed) child.kill('SIGKILL');
    };
    this.port = sessionPort(child, {
      link: ({ name, args }, signal) => {
        if (!Object.hasOwn(link, name)) throw new Error('Unknown session link method');
        return link[name](name === 'wait' ? { ...args, signal } : args);
      },
    }, frame => {
      if (frame.event) {
        this.eventSequence++;
        this.emit('event', frame.event.value, frame.event);
      } else if (frame.failure) this.failure = new Error(frame.failure);
      else if ('quiet' in frame) this.quiet = frame.quiet;
    }, fail);
    child.on('error', fail);
    child.once('close', (code, signal) => {
      this.closed = true;
      clearTimeout(this.timer);
      const error = this.failure ?? (this.stopping && code === 0 ? undefined :
        new Error(`Session process exited (${signal ?? code})`));
      this.port.close(error ?? new Error('Session stopped'));
      this.finish(error);
    });
    return this.port.call('start', { runtimeRoot, agentDir, metadata: this.metadata, methods: Object.keys(link) });
  }
  request(command, options) {
    if (this.closed || this.stopping) return Promise.reject(new Error('Session stopped'));
    return this.port.call('request', { command, options });
  }
  reply(response) {
    if (this.closed || this.stopping) throw new Error('Session stopped');
    this.port.send({ reply: response });
  }
  beginDrain() {
    if (this.closed || this.stopping || this.draining) return;
    this.draining = true;
    this.quiet = false;
    this.port.send({ drain: true });
  }
  stop() {
    if (!this.closed && !this.stopping) {
      this.stopping = true;
      if (!this.child) { this.closed = true; this.finish(); }
      else {
        this.timer = setTimeout(() => this.child.kill('SIGKILL'), 10_000);
        this.port.send({ stop: true });
      }
    }
    return this.terminated;
  }
}
