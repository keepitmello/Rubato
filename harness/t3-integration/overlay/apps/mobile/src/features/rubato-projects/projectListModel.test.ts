import { describe, expect, it } from "vite-plus/test";

import { listedProjectScopes, removalConfirmation } from "./projectListModel";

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
        scope("demo-site", ["/repos/demo-site"]),
        scope("no-project", [scratch]),
        scope("old", ["/repos/old"], { archived: true }),
        scope("rubato-lab", ["/repos/rubato-lab"], { pinned: true }),
      ],
      () => scratch,
    );
    expect(listed.map((entry) => entry.key)).toEqual(["rubato-lab", "demo-site"]);
  });
});

it("confirms the scoped name, listed and unloaded thread count, and untouched disk files", () => {
  const members = [project("p", "/p"), project("q", "/q")];
  const thread = (projectId: string, sideChat = false) =>
    ({ projectId, environmentId: "mac", lineage: { sideChat } }) as never;
  const confirmation = removalConfirmation("Demo", members, [thread("p"), thread("q"), thread("q", true), thread("other")], 3, true);
  expect(confirmation.title).toContain("Demo");
  expect(confirmation.message).toMatch(/스레드 5개.*\n디스크의 파일.*그대로.*\n\n작업 공간 2개/);
  expect(removalConfirmation("Demo", members, [], 0, false).message).toMatch(/0 threads.*\nFiles on disk/);
});
