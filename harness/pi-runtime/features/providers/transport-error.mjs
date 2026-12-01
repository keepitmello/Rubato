// Fetch collapses socket, timeout, HTTP parser and decompression failures into
// "terminated". Keep their machine-readable causes before the SDK catch block
// discards the Error object. Never serialize requests, headers or socket objects.
export function transportErrorMessage(error) {
  const message = error instanceof Error ? error.message : String(error);
  if (!(error instanceof Error) || !/^(terminated|fetch failed|connection error\.?)$/i.test(message)) return message;
  const codes = new Set();
  const seen = new Set([error]);
  let cause = error.cause;
  for (let depth = 0; cause && typeof cause === "object" && depth < 4 && !seen.has(cause); depth++) {
    seen.add(cause);
    if (typeof cause.code === "string"
      && /^(?:(?:UND_ERR_|HPE_|Z_)[A-Z_]+|ECONNRESET|ECONNREFUSED|EPIPE|ETIMEDOUT|ENOTFOUND|EAI_AGAIN)$/.test(cause.code)) {
      codes.add(cause.code);
    }
    cause = cause.cause;
  }
  return codes.size ? `${message} [cause: ${[...codes].join(" -> ")}]` : message;
}
