import { describe, expect, it } from "vite-plus/test";

import { listedProjectScopes } from "./projectListModel";

const project = (id: string, workspaceRoot: string) =>
  ({ id, environmentId: "mac", title: id, workspaceRoot }) as never;
const scope = (key: string, roots: string[], flags: { pinned?: boolean; archived?: boolean } = {}) => ({
  key,
  title: key,
  pinned: flags.pinned === true,
  archived: flags.archived === true,
  projects: roots.map((root) => project(key, root)),
});

describe("the phone's project list", () => {
  it("lists open projects, pinned first, without the No project home", () => {
    const scratch = "/Users/wy/.rubato/t3-home/scratch";
    const listed = listedProjectScopes(
      [
        scope("hash-game", ["/repos/hash-game"]),
        scope("no-project", [scratch]),
        scope("old", ["/repos/old"], { archived: true }),
        scope("rubato-lab", ["/repos/rubato-lab"], { pinned: true }),
      ],
      () => scratch,
    );
    expect(listed.map((entry) => entry.key)).toEqual(["rubato-lab", "hash-game"]);
  });
});
