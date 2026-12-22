// Both providers stream binary frames. Don't expose upstream close reasons.
export function bridgeSockets(upstream, setup) {
  const [client, server] = Object.values(new WebSocketPair());
  let closed = false;
  const timer = setTimeout(() => close(1000), 65 * 60_000);
  timer.unref?.();
  function close(code) {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    for (const socket of [server, upstream]) {
      try { socket.close(code); } catch { /* already disconnected */ }
    }
  }
  for (const socket of [server, upstream]) {
    socket.binaryType = 'arraybuffer';
    socket.addEventListener('close', ({ code }) => close(code === 1000 ? 1000 : 1011));
    socket.addEventListener('error', () => close(1011));
  }
  setup({ server, upstream, close, isClosed: () => closed });
  server.accept();
  upstream.accept();
  return new Response(null, { status: 101, webSocket: client });
}
