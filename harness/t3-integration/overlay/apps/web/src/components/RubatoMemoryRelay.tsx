import { useEffect } from "react";
import { memoryPost, useWorkMemoryLinks } from "../state/rubatoWorkMemory";

interface Packet { readonly grant: string; readonly id: string; readonly box: string }

function MemoryLink({ projects, host, client }: { projects: string; host: string; client: string }) {
  useEffect(() => {
    let stopped = false;
    const pair = { hostId: host, clientId: client, projects: JSON.parse(projects) };
    const active = new Set<Promise<void>>();
    async function forward(request: Packet) {
      const grant = request.grant;
      const renew = window.setInterval(() => {
        if (!stopped) void memoryPost(client, "pending", { grant, request: request.id }).catch(() => {});
      }, 4_000);
      try {
        const result = await memoryPost<{ packet: Packet }>(host, "execute", { packet: request }).catch(() => null);
        await memoryPost(client, "reply", { grant, request: request.id, packet: result?.packet ?? null }).catch(() => {});
      } finally {
        window.clearInterval(renew);
      }
    }
    async function listen() {
      while (!stopped) {
        try {
          if (active.size >= 8) await Promise.race(active);
          if (stopped) break;
          const { packet } = await memoryPost<{ packet: Packet | null }>(client, "poll", pair);
          if (packet && !stopped) {
            const work = forward(packet);
            active.add(work);
            void work.finally(() => active.delete(work));
          }
        } catch {
          await new Promise(resolve => window.setTimeout(resolve, 1500));
        }
      }
    }
    void listen();
    return () => { stopped = true; };
  }, [projects, host, client]);
  return null;
}

/** Keep the route alive outside Settings, including for background companions. */
export function RubatoMemoryRelay() {
  const links = useWorkMemoryLinks();
  return <>{links.map(({ id, host, client, projects, connected }) =>
    connected && <MemoryLink key={id} host={host} client={client} projects={projects} />
  )}</>;
}
