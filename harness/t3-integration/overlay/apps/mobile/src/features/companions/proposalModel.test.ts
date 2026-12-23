import { describe, expect, it } from "vite-plus/test";

import { decodeProposals } from "./proposalModel";

describe("the Mac's proposals", () => {
  it("reads piece and picture proposals and drops what is not one", () => {
    const proposals = decodeProposals({
      proposals: [
        { id: "p1", kind: "piece", createdAt: 10, status: "open", label: "세뇨는 이런 애야 › 말투", piece: "soul", before: "a", after: "b" },
        { id: "p2", kind: "avatar", createdAt: 20, status: "applied", label: "새 프사", image: { url: "data:image/png;base64,AA" } },
        { id: "p3", kind: "piece", createdAt: 30, status: "open", label: "x" },
        { id: "p4", kind: "avatar", createdAt: 40, status: "open", label: "x", image: null },
        { kind: "piece", createdAt: 50, before: "a", after: "b" },
        { id: "p6", kind: "piece", createdAt: "2026-11-21T00:00:00Z", status: "weird", label: "y", before: "", after: "c" },
      ],
    });
    expect(proposals.map((item) => [item.id, item.kind, item.status])).toEqual([
      ["p1", "piece", "open"],
      ["p2", "avatar", "applied"],
    ]);
    expect(decodeProposals(null)).toEqual([]);
  });

  it("keeps a stale one, reads a time as ISO, and drops a status it does not know", () => {
    const proposals = decodeProposals({
      proposals: [
        { id: "s", kind: "piece", createdAt: "2026-11-21T00:00:00Z", status: "stale", label: "말투", before: "a", after: "b" },
        { id: "n", kind: "piece", createdAt: 5, label: "말투", before: "a", after: "b" },
        { id: "w", kind: "piece", createdAt: 6, status: "weird", label: "말투", before: "a", after: "b" },
      ],
    });
    expect(proposals.map((item) => [item.id, item.status, item.createdAt])).toEqual([
      ["s", "stale", Date.parse("2026-11-21T00:00:00Z")],
      ["n", "open", 5],
    ]);
  });
});

it("decodes a whole mixed review or none, never dropping individual choices", () => {
  const a = { id: "a", piece: "soul", status: "applied", label: "A", before: "a", after: "b" };
  const b = { ...a, id: "b", status: "declined", reason: "keep" };
  const card = { id: "p", kind: "piece", label: "P", createdAt: 10, status: "applied", items: [a, b] };
  expect(decodeProposals({ proposals: [card, { ...card, items: [a, a] }, { ...card, items: [a, null] },
    { ...card, status: "open" }, { ...card, items: [] }] })).toEqual([card]);
});
