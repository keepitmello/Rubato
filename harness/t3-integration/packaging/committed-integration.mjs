import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";

// Mobile builds and the previous-release comparison must see the same relative
// imports as desktop. Export one committed tree, not just the overlay directory:
// pi-adapter-edits.mjs also loads the engine's request budget from a sibling.
export function committedIntegration(repo, revision, scratch) {
  const root = path.resolve(scratch, "source");
  const archive = path.resolve(scratch, "source.tar");
  mkdirSync(root);
  try {
    execFileSync("git", ["-C", repo, "archive", "--format=tar", `--output=${archive}`, revision]);
    execFileSync("tar", ["-xf", "source.tar", "-C", "source"], { cwd: scratch });
  } finally {
    rmSync(archive, { force: true });
  }
  return path.join(root, "harness", "t3-integration");
}

if (import.meta.main) {
  const repo = path.resolve(import.meta.dirname, "../../..");
  process.stdout.write(committedIntegration(repo, "HEAD", process.argv[2]).split(path.sep).join("/"));
}
