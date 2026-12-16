import { randomBytes, timingSafeEqual } from "node:crypto"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"

export type AgentControlHandler = (request: unknown) => Promise<unknown>
type Route = { readonly key: Buffer; readonly handle: AgentControlHandler }
const sharedKey = Symbol.for("rubato.task.agent-control-server.v1")
type Shared = { readonly routes: Set<Route>; readonly url: Promise<string> }
const host = globalThis as typeof globalThis & { [sharedKey]?: Shared }

async function serve(routes: Set<Route>, req: IncomingMessage, res: ServerResponse) {
  const finish = (status: number, body?: unknown) => {
    const json = JSON.stringify(body)
    res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" })
    res.end(json)
  }
  if (req.headers.origin !== undefined) return finish(403)
  if (req.method !== "POST" || req.url !== "/control") return finish(404)
  const candidate = Buffer.from(req.headers.authorization ?? "")
  let matched: Route | undefined
  for (const route of routes) {
    if (candidate.length === route.key.length && timingSafeEqual(candidate, route.key)) matched = route
  }
  if (!matched) return finish(401)
  const chunks: Buffer[] = []
  let size = 0
  let input: unknown
  try {
    for await (const chunk of req) {
      size += chunk.length
      if (size > 256 * 1024) return finish(413)
      chunks.push(chunk)
    }
    input = JSON.parse(Buffer.concat(chunks).toString("utf8"))
  } catch { return finish(400) }
  // A session switch can revoke the route while the body is arriving.
  if (!routes.has(matched)) return finish(401)
  try {
    finish(200, await matched.handle(input))
  } catch {
    finish(200, { kind: "unavailable", reason: "Child control failed." })
  }
}

function listen(): Shared {
  const routes = new Set<Route>()
  const server = createServer((req, res) => { void serve(routes, req, res) })
  const url = new Promise<string>((resolve, reject) => {
    server.once("error", reject)
    server.listen(0, "127.0.0.1", () => {
      server.unref()
      const address = server.address()
      if (!address || typeof address === "string") return reject(new Error("Child control listener is unavailable."))
      resolve(`http://127.0.0.1:${address.port}`)
    })
  })
  return { routes, url }
}

export function registerAgentControl(handle: AgentControlHandler) {
  const shared = host[sharedKey] ??= listen()
  const token = randomBytes(32).toString("hex")
  const route = { key: Buffer.from(token), handle }
  shared.routes.add(route)
  return {
    token,
    url: shared.url,
    unregister() { shared.routes.delete(route) },
  }
}
