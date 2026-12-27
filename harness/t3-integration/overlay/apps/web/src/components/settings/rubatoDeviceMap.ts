// A physical machine may own several environments (Windows + WSL). Only card
// placement is physical: project identity and the default stay environment-scoped.
type Ref = { readonly environmentId: string; readonly projectId: string };
type Link = { readonly key: string; readonly members: readonly Ref[]; readonly preferred: Ref };
type Machine = { readonly id: string; readonly label: string; readonly connected: boolean };
type Peer = { readonly environmentId: string; readonly label: string; readonly status: string };
type Folder = Ref & { readonly machineId: string };
const key = (ref: Ref) => JSON.stringify([ref.environmentId, ref.projectId]);

export function projectDeviceMap<M extends Machine, P extends Peer, F extends Folder>(
  machines: readonly M[], peers: readonly P[], folders: readonly F[], links: readonly Link[],
  primaryId: string | null, phoneCount: number,
) {
  const byId = new Map(machines.map(m => [m.id, m]));
  const peerById = new Map(peers.map(p => [p.environmentId, p]));
  const ids = [...new Set([...byId.keys(), ...peerById.keys()])];
  if (primaryId && ids.includes(primaryId)) ids.splice(0, 0, ...ids.splice(ids.indexOf(primaryId), 1));
  const cards = ids.map(id => {
    const machine = byId.get(id);
    const peer = peerById.get(id);
    return {
      id, machine, peer, label: machine?.label ?? peer?.label ?? id,
      peerOnly: !machine && !!peer, reachable: !!machine?.connected || peer?.status === "reachable",
      workLocationConnected: !!machine?.connected,
      rows: [] as { folder: F; group: string | null; preferred: boolean; others: string[]; bridge: boolean; showNames: boolean }[],
    };
  });
  const owners = new Map(cards.map(card => [card.id, card]));
  const available = new Map(folders.map(f => [key(f), f]));
  // Visit each explicit group once, in the same order in every column. A gap
  // or an offset row is labelled at both ends, never bridged to a bystander.
  for (const link of links) {
    const members = link.members.flatMap(ref => {
      const folder = available.get(key(ref));
      const owner = folder && owners.get(folder.machineId);
      return folder && owner ? [{ folder, owner }] : [];
    });
    for (const { folder, owner } of members) {
      available.delete(key(folder));
      owner.rows.push({ folder, group: link.key, preferred: key(link.preferred) === key(folder),
        others: [...new Set(members.filter(m => m.owner !== owner).map(m => m.owner.label))], bridge: false, showNames: false });
    }
  }
  for (const folder of available.values()) {
    owners.get(folder.machineId)?.rows.push({ folder, group: null, preferred: false, others: [], bridge: false, showNames: false });
  }
  cards.forEach((card, i) => card.rows.forEach((row, j) => {
    if (row.group === null) return;
    row.bridge = row.group === cards[i + 1]?.rows[j]?.group;
    let left = i, right = i;
    while (cards[left - 1]?.rows[j]?.group === row.group) left--;
    while (cards[right + 1]?.rows[j]?.group === row.group) right++;
    row.showNames = !row.others.length || right - left < row.others.length;
  }));
  return { cards, welcome: cards.length === 1 && cards[0]?.id === primaryId && phoneCount === 0 };
}
