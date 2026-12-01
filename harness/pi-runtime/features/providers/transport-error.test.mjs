import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import test from "node:test";
import { transportErrorMessage } from "./transport-error.mjs";

test("socket, idle timeout and decompression causes remain distinguishable without leaking request data", () => {
  for (const code of ["UND_ERR_SOCKET", "UND_ERR_BODY_TIMEOUT", "Z_DATA_ERROR", "ECONNRESET"]) {
    const cause = Object.assign(new Error("sensitive request detail"), { code, headers: { authorization: "secret" } });
    const error = new TypeError("terminated", { cause });
    assert.equal(transportErrorMessage(error), `terminated [cause: ${code}]`);
    assert.equal(error.message, "terminated", "diagnostics do not mutate the transport error");
  }
});

test("nested causes are bounded, unknown details and non-transport errors stay untouched", () => {
  const cause = Object.assign(new Error("secret"), { code: "ECONNRESET" });
  cause.cause = cause;
  assert.equal(transportErrorMessage(new TypeError("terminated", { cause })), "terminated [cause: ECONNRESET]");
  assert.equal(transportErrorMessage(new TypeError("terminated", { cause: { code: "token-secret", key: "secret" } })), "terminated");
  assert.equal(transportErrorMessage(new Error("Request was aborted", { cause })), "Request was aborted");
  assert.equal(transportErrorMessage(new Error("401 Unauthorized", { cause })), "401 Unauthorized");
});

test("a real mid-body socket close retains its cause instead of only terminated", async t => {
  let closeSocket;
  const server = createServer((_request, response) => {
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write("data: partial\n\n");
    closeSocket = () => response.socket.destroy();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const response = await fetch(`http://127.0.0.1:${server.address().port}/`);
  const reader = response.body.getReader();
  assert.equal((await reader.read()).done, false);
  closeSocket();
  await assert.rejects(reader.read(), error => {
    assert.equal(error.message, "terminated");
    assert.equal(transportErrorMessage(error), "terminated [cause: UND_ERR_SOCKET]");
    return true;
  });
});
