import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as ServerConfig from "../config.ts";
import { makeGitVcsDriverCore } from "./GitVcsDriverCore.ts";
import {
  RUBATO_NUMSTAT_MAX_TRACKED_CHANGES,
  countPorcelainV2TrackedChanges,
  shouldSkipDiffIndexNumstat,
} from "./RubatoGitNumstat.ts";

it("counts only tracked porcelain v2 records and skips rename original paths", () => {
  const stdout = [
    "# branch.oid 0123456789abcdef0123456789abcdef01234567",
    "# branch.head main",
    "1 .D N... 100644 000000 000000 abc def deleted.txt",
    "2 R. N... 100644 100644 100644 abc def R100 new.txt",
    "1 old-name-looks-like-record.txt",
    "u UU N... 100644 100644 100644 100644 a b c conflict.txt",
    "? untracked.txt",
    "! ignored.txt",
    "",
  ].join("\0");
  assert.strictEqual(countPorcelainV2TrackedChanges(stdout), 3);
  assert.isFalse(shouldSkipDiffIndexNumstat(RUBATO_NUMSTAT_MAX_TRACKED_CHANGES));
  assert.isTrue(shouldSkipDiffIndexNumstat(RUBATO_NUMSTAT_MAX_TRACKED_CHANGES + 1));
});

it.live("skips git diff-index --numstat above threshold while keeping all changed paths", () => {
  const cwd = mkdtempSync(join(tmpdir(), "rubato-git-numstat-"));
  const git = (...args: ReadonlyArray<string>) =>
    execFileSync("git", [...args], { cwd, encoding: "utf8" });
  const totalFiles = RUBATO_NUMSTAT_MAX_TRACKED_CHANGES + 1;
  git("init", "-b", "main");
  git("config", "user.email", "test@rubato.local");
  git("config", "user.name", "Rubato Test");
  for (let i = 0; i < totalFiles; i++) {
    writeFileSync(join(cwd, `f-${String(i).padStart(4, "0")}.txt`), `line-${i}\n`);
  }
  git("add", ".");
  git("commit", "-m", "seed");
  for (let i = 0; i < totalFiles; i++) {
    rmSync(join(cwd, `f-${String(i).padStart(4, "0")}.txt`));
  }

  const spawnedArgs: Array<ReadonlyArray<string>> = [];
  return Effect.gen(function* () {
    const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
    const spawner = ChildProcessSpawner.make((command) => {
      if (ChildProcess.isStandardCommand(command)) {
        spawnedArgs.push(command.args.map(String));
      }
      return delegate.spawn(command);
    });
    const driver = yield* makeGitVcsDriverCore().pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    );
    const status = yield* driver.statusDetailsLocal(cwd, { includeBranchChanges: true });
    assert.isTrue(status.hasWorkingTreeChanges);
    assert.strictEqual(status.workingTree.files.length, totalFiles);
    assert.deepStrictEqual(
      spawnedArgs.filter((args) => args.includes("--numstat")),
      [],
      "must not spawn diff-index --numstat above RUBATO_NUMSTAT_MAX_TRACKED_CHANGES",
    );
    assert.deepStrictEqual(status.branchChanges, {
      baseRef: null,
      insertions: 0,
      deletions: 0,
    });
  }).pipe(
    Effect.scoped,
    Effect.provide(
      ServerConfig.layerTest(cwd, { prefix: "rubato-git-numstat-cfg-" }).pipe(
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      ),
    ),
    Effect.ensuring(Effect.sync(() => rmSync(cwd, { recursive: true, force: true }))),
  );
});
