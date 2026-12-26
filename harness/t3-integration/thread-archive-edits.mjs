// The archive cutover script and agents use the same authenticated MCP session as `t3 thread list`.
export const threadArchiveOverlays = [];

const organizeCommands = `const organizeThreads = (
  name: string,
  action: "archive" | "watch_later" | "unwatch_later",
  description: string,
  confirmation: string,
) => Command.make(name, {
  ...projectLocationFlags,
  threads: Argument.String("thread").pipe(
    Argument.withDescription("Thread ids."),
    Argument.atLeast(1),
  ),
}).pipe(
  Command.withDescription(description),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const threadIds = yield* Effect.forEach(flags.threads, decodeThreadId);
      yield* withThreadTools(
        { ...flags, json: false },
        Effect.fn(\`cli.thread.\${name}\`)(function* (tools) {
          for (const threadId of threadIds) {
            yield* tools.call("t3_thread_organize", { threadId, action }, Schema.Unknown);
            yield* Console.log(\`\${confirmation} \${threadId}\`);
          }
        }),
      );
    }).pipe(reportThreadErrors),
  ),
);

const threadArchiveCommand = organizeThreads(
  "archive", "archive", "Archive threads; they come back from Settings > Archive.", "Archived",
);
const threadWatchLaterCommand = organizeThreads(
  "watch-later", "watch_later", "Add threads to Watch Later.", "Added to Watch Later:",
);
const threadUnwatchLaterCommand = organizeThreads(
  "unwatch-later", "unwatch_later", "Remove threads from Watch Later.", "Removed from Watch Later:",
);

`;

export const threadArchiveEdits = {
  'apps/server/src/cli/thread.ts': [
    ['export const threadCommand = Command.make("thread").pipe(\n', organizeCommands],
    ['    makeSettlementCommand("unsettle"),\n  ]),\n', `    makeSettlementCommand("unsettle"),
    threadArchiveCommand,
    threadWatchLaterCommand,
    threadUnwatchLaterCommand,
  ]),
`, 'replace'],
    ['${status.padEnd(11)}  ${thread.title}',
      '${status.padEnd(11)}  ${thread.watchLater ? "[Watch Later] " : ""}${thread.title}', 'replace'],
    ['          yield* Console.log(thread.title);\n',
      '          yield* Console.log(thread.title);\n          if (thread.watchLater) yield* Console.log("Watch Later");\n', 'replace'],
  ],
  'apps/server/src/mcp/toolkits/thread/tools.ts': [
    ['Pin, snooze, settle, archive, or mark a thread unread.',
      'Add to Watch Later (`watch_later`), remove from it (`unwatch_later`), pin, snooze, settle, archive, or mark a thread unread.', 'replace'],
    ['      "pin",\n      "unpin",', '      "watch_later",\n      "unwatch_later",\n'],
  ],
  'apps/server/src/mcp/toolkits/thread/handlers.ts': [
    ['        case "snooze":\n', `        case "watch_later":
        case "unwatch_later":
          command = {
            ...common,
            type: "thread.metadata.update",
            watchLater: input.action === "watch_later",
          };
          break;
`],
  ],
  'apps/server/src/mcp/OrchestratorMcpService.ts': [
    ['    ...threadSettlement(shell),\n', '    watchLater: shell.watchLater === true,\n'],
    ['    ...threadSettlement(projection.thread),\n', '    watchLater: projection.thread.watchLater === true,\n'],
  ],
  'apps/server/src/mcp/toolkits/core.test.ts': [
    ['    const otherThreadId = ThreadId.make("other-project-thread");\n    return Effect.gen(function* () {', `    const otherThreadId = ThreadId.make("other-project-thread");
    const writes: Array<unknown> = [];
    return Effect.gen(function* () {`, 'replace'],
    ['      const aboveCeiling = yield* call(\n        "t3_thread_organize",', `      for (const action of ["watch_later", "unwatch_later"]) {
        const result = yield* call(
          "t3_thread_organize", { action, threadId: otherThreadId }, clientScope("auto"),
        );
        expect(result.isError).toBe(false);
        expect(writes.at(-1)).toMatchObject({
          type: "thread.metadata.update", threadId: otherThreadId, watchLater: action === "watch_later",
        });
      }

`],
    ['              projectId: ProjectId.make("other-project"),\n            },\n          ],\n        }),', `              projectId: ProjectId.make("other-project"),
            },
          ],
          wrapThreads: (real) => ({
            dispatch: (command) =>
              Effect.sync(() => {
                writes.push(command);
              }).pipe(Effect.andThen(real.dispatch(command))),
          }),
        }),`, 'replace'],
  ],
  'apps/server/src/cli/thread.test.ts': [
    ['list includes delegated threads across pages and still leaves out subagents',
      'list includes delegated threads, excludes subagents and preserves Watch Later across CLI commands', 'replace'],
    ['    const root = item("root");', `    const writes: Array<unknown> = [];
    const root = { ...item("root"), watchLater: true };`, 'replace'],
    ['      ["root", "delegated"],\n    );\n', `      ["root", "delegated"],
    );
    const withWatchLaterSession = provideToolSession((tool, args) => {
      if (tool === "t3_thread_organize") {
        writes.push(args);
        if (args.threadId === root.threadId) root.watchLater = args.action === "watch_later";
        return Effect.succeed({ structuredContent: { sequence: writes.length } });
      }
      if (tool === "t3_thread_read") {
        return Effect.succeed({
          structuredContent: {
            thread: {
              ...root, activeRunId: null, titleRegeneration: null, branch: null,
              worktreePath: null, runCount: 0, pendingRequestCount: 0, archived: false,
            },
            recentRuns: [], items: [], nextPosition: null, hasMore: false,
          },
        });
      }
      return Effect.die(\`unexpected \${tool} call\`);
    });
    for (const action of ["watch-later", "unwatch-later"]) {
      yield* Command.runWith(threadCommand, { version: "0.0.0" })([
        action, "root", "delegated", "--base-dir", baseDir,
      ]).pipe(withWatchLaterSession);
      yield* Command.runWith(threadCommand, { version: "0.0.0" })([
        "show", "root", "--messages", "0", "--json", "--base-dir", baseDir,
      ]).pipe(withWatchLaterSession);
      const shown = JSON.parse(String((yield* TestConsole.logLines).at(-1)));
      assert.strictEqual(shown.thread.watchLater, action === "watch-later");
    }
    assert.deepStrictEqual(listed.map((entry) => entry.watchLater), [true, undefined]);
    assert.deepStrictEqual(writes, [
      { threadId: "root", action: "watch_later" },
      { threadId: "delegated", action: "watch_later" },
      { threadId: "root", action: "unwatch_later" },
      { threadId: "delegated", action: "unwatch_later" },
    ]);
`, 'replace'],
    ['      threadId: string;\n    }>;\n    assert.deepStrictEqual(\n      listed.map', '      watchLater?: boolean;\n'],
  ],
};
