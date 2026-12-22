import { after, before } from 'node:test';

// Node's Response rejects 101. Model only the Worker-specific pair and upgrade.
class Socket extends EventTarget {
  accept() { this.accepted = true; }
  send(data) {
    this.peer.dispatchEvent(new MessageEvent('message', { data }));
  }
  close(code, reason) {
    this.code = code;
    this.peer.code = code;
    this.peer.reason = reason;
    this.peer.dispatchEvent(new CloseEvent('close', { code, reason }));
  }
}
export class Pair {
  constructor() {
    this[0] = new Socket();
    this[1] = new Socket();
    this[0].peer = this[1];
    this[1].peer = this[0];
  }
}
const NativeResponse = globalThis.Response;
before(() => {
  globalThis.WebSocketPair = Pair;
  globalThis.Response = class extends NativeResponse {
    constructor(body, init) {
      if (init?.status === 101) return init;
      super(body, init);
    }
  };
});
after(() => {
  delete globalThis.WebSocketPair;
  globalThis.Response = NativeResponse;
});
