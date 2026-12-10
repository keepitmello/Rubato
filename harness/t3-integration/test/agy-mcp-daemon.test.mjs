import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import {
  DAEMON_STRIPPED_ENV_KEYS,
  computeAgyDaemonCodeStamp,
  createAgyDaemonClient,
  isSupportedPiNodeVersion,
  pidIsAlive,
  resolveDaemonNode,
  sanitizeDaemonEnv,
} from "../agy-mcp-client.mjs";
import { startAgyMcpDaemon } from "../agy-mcp-daemon.mjs";
import { withScopedProcessEnvSync } from "../agy-native-tools.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MCP_SERVER_FILE = path.resolve(HERE, "../agy-mcp-server.mjs");

test("sanitizeDaemonEnv strips every session/thread/member/child-wake variable", () => {
  const polluted = {
    HOME: "/Users/test",
    PATH: "/usr/bin:/bin",
    RUBATO_PI_CODING_AGENT_DIR: "/Users/test/.rubato-pi/agent",
    T3CODE_THREAD_ID: "thread-123",
    T3CODE_PROJECT_ID: "proj-1",
    RUBATO_AGY_WORKSPACE: "/tmp/ws-a",
    RUBATO_AGY_APPROVAL_URL: "http://127.0.0.1:4444/form",
    RUBATO_AGY_APPROVAL_TOKEN: "Bearer secret",
    RUBATO_AGY_CHILD_WAKE_URL: "http://127.0.0.1:5555/wake",
    RUBATO_AGY_CHILD_WAKE_TOKEN: "Bearer child-secret",
    RUBATO_AGY_CHILD_AWAITING_URL: "http://127.0.0.1:5555/awaiting",
    RUBATO_TASK_MEMBER: "team-1::owner",
    SENPI_TASK_MEMBER: "team-1::owner",
    RUBATO_TASK_MEMBER_TASK_ID: "st_12345678",
    RUBATO_TASK_TEAM_CONFIG: "{}",
    RUBATO_MEMBER_TOOLS_ONLY: "1",
    RUBATO_PI_ROLE: "owner",
    RUBATO_COMPANION_ID: "segno",
  };
  const clean = sanitizeDaemonEnv(polluted);
  assert.equal(clean.HOME, "/Users/test");
  assert.equal(clean.RUBATO_PI_CODING_AGENT_DIR, "/Users/test/.rubato-pi/agent");
  assert.equal(clean.RUBATO_EXTERNAL_WAKE, "1");
  assert.equal(clean.PI_OFFLINE, "1");
  for (const key of DAEMON_STRIPPED_ENV_KEYS) {
    assert.equal(clean[key], undefined, `expected ${key} to be stripped`);
  }
});

test("withScopedProcessEnvSync isolates process.env synchronously and restores on return or throw", () => {
  const prevMember = process.env.RUBATO_TASK_MEMBER;
  const prevOnly = process.env.RUBATO_MEMBER_TOOLS_ONLY;
  delete process.env.RUBATO_TASK_MEMBER;
  delete process.env.RUBATO_MEMBER_TOOLS_ONLY;

  try {
    let seenInside = null;
    const ret = withScopedProcessEnvSync(
      { RUBATO_MEMBER_TOOLS_ONLY: "1", RUBATO_TASK_MEMBER: "run-1::alice" },
      () => {
        seenInside = {
          only: process.env.RUBATO_MEMBER_TOOLS_ONLY,
          member: process.env.RUBATO_TASK_MEMBER,
        };
        return "ok";
      },
    );
    assert.equal(ret, "ok");
    assert.deepEqual(seenInside, { only: "1", member: "run-1::alice" });
    assert.equal(process.env.RUBATO_MEMBER_TOOLS_ONLY, undefined);
    assert.equal(process.env.RUBATO_TASK_MEMBER, undefined);

    assert.throws(() => {
      withScopedProcessEnvSync(
        { RUBATO_MEMBER_TOOLS_ONLY: "1", RUBATO_TASK_MEMBER: "run-2::bob" },
        () => { throw new Error("boom"); },
      );
    }, /boom/);
    assert.equal(process.env.RUBATO_MEMBER_TOOLS_ONLY, undefined);
    assert.equal(process.env.RUBATO_TASK_MEMBER, undefined);
  } finally {
    if (prevMember === undefined) delete process.env.RUBATO_TASK_MEMBER;
    else process.env.RUBATO_TASK_MEMBER = prevMember;
    if (prevOnly === undefined) delete process.env.RUBATO_MEMBER_TOOLS_ONLY;
    else process.env.RUBATO_MEMBER_TOOLS_ONLY = prevOnly;
  }
});

test("shared daemon isolates concurrent lead, team-member, child-wake, and plain MCP sessions", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "rb-agy-daemon-iso-"));
  const descriptorPath = path.join(dir, "agy-mcp-daemon-test.json");
  const codeStamp = "test-stamp-v1";

  // Two distinct loopback approval servers for Lead A and Lead B.
  const approvalsA = [];
  const approvalsB = [];
  const makeApprovalServer = async (bucket, expectedToken, answerValue) => {
    const server = createServer(async (req, res) => {
      if (req.url !== "/form" || req.headers.authorization !== expectedToken) {
        res.writeHead(403);
        res.end();
        return;
      }
      let body = "";
      for await (const chunk of req) body += chunk.toString("utf8");
      bucket.push(JSON.parse(body));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ action: "accept", content: { answer: answerValue } }));
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    t.after(() => server.close());
    return `http://127.0.0.1:${server.address().port}/form`;
  };
  const approvalUrlA = await makeApprovalServer(approvalsA, "Bearer tok-a", "yes-from-a");
  const approvalUrlB = await makeApprovalServer(approvalsB, "Bearer tok-b", "yes-from-b");

  const openedSessions = [];
  const closedThreads = [];
  const controlEndpoints = new Map();

  const daemon = await startAgyMcpDaemon({
    agentDir: dir,
    runtimeRoot: "/fake/runtime",
    daemonDir: dir,
    descriptorPath,
    codeStamp,
    idleTimeoutMs: 60_000,
    openSession: async ({ cwd, env, elicit, registerControlEndpoint }) => {
      const isMember = Boolean(env.RUBATO_TASK_MEMBER);
      const threadId = env.T3CODE_THREAD_ID || (isMember ? env.RUBATO_TASK_MEMBER : "plain");
      let pendingWork = { items: [], active: 0, undelivered: 0 };
      const fakeSession = { extensionRunner: { extensions: [] } };
      const ctrl = !isMember && !env.RUBATO_AGY_CHILD_WAKE_URL
        ? registerControlEndpoint(fakeSession, { getPendingWork: async () => pendingWork })
        : null;
      if (ctrl) controlEndpoints.set(threadId, ctrl);
      openedSessions.push({ cwd, threadId, isMember });
      return {
        list: () => (isMember
          ? [{ name: "read" }, { name: "team_send" }, { name: "team_task_list" }]
          : [{ name: "Agent" }, { name: "read" }, { name: "team_create" }]),
        call: async (name, args, { signal } = {}) => {
          if (name === "whoami") {
            return {
              content: [{
                type: "text",
                text: JSON.stringify({
                  cwd,
                  threadId,
                  workspace: env.RUBATO_AGY_WORKSPACE ?? null,
                  member: env.RUBATO_TASK_MEMBER ?? null,
                  childWake: env.RUBATO_AGY_CHILD_WAKE_URL ?? null,
                  daemonProcMember: process.env.RUBATO_TASK_MEMBER ?? null,
                }),
              }],
            };
          }
          if (name === "ask_approval") {
            const answer = await elicit?.(args.prompt, { type: "object" }, signal);
            return { content: [{ type: "text", text: JSON.stringify(answer ?? null) }] };
          }
          if (name === "set_pending") {
            pendingWork = { items: [{ id: "bg-1", description: "running" }], active: args.active, undelivered: 0 };
            return { content: [{ type: "text", text: "ok" }] };
          }
          if (name === "slow_cancel") {
            return await new Promise((resolve, reject) => {
              const onAbort = () => reject(new Error("cancelled_in_daemon"));
              signal?.addEventListener("abort", onAbort, { once: true });
              setTimeout(() => {
                signal?.removeEventListener("abort", onAbort);
                resolve({ content: [{ type: "text", text: "finished" }] });
              }, 5_000).unref?.();
            });
          }
          return { content: [{ type: "text", text: "unknown" }], isError: true };
        },
        close: async () => {
          ctrl?.close();
          closedThreads.push(threadId);
        },
      };
    },
  });
  t.after(async () => {
    await daemon.close();
    await rm(dir, { recursive: true, force: true });
  });

  const resolveTarget = async () => ({ agentDir: dir, runtimeRoot: "/fake/runtime", daemonDir: dir, codeStamp, descriptorPath });

  const plainElicits = [];
  const leadA = createAgyDaemonClient({
    cwd: "/ws/alpha",
    env: { T3CODE_THREAD_ID: "thread-a", RUBATO_AGY_WORKSPACE: "/ws/alpha", RUBATO_AGY_APPROVAL_URL: approvalUrlA, RUBATO_AGY_APPROVAL_TOKEN: "Bearer tok-a" },
    hasClientElicit: false,
    resolveTarget,
  });
  const leadB = createAgyDaemonClient({
    cwd: "/ws/beta",
    env: { T3CODE_THREAD_ID: "thread-b", RUBATO_AGY_WORKSPACE: "/ws/beta", RUBATO_AGY_APPROVAL_URL: approvalUrlB, RUBATO_AGY_APPROVAL_TOKEN: "Bearer tok-b" },
    hasClientElicit: false,
    resolveTarget,
  });
  const memberC = createAgyDaemonClient({
    cwd: "/ws/gamma",
    env: {
      RUBATO_AGY_WORKSPACE: "/ws/gamma",
      RUBATO_TASK_MEMBER: "team-9::owner",
      RUBATO_AGY_CHILD_WAKE_URL: "http://127.0.0.1:60123/wake",
      RUBATO_AGY_CHILD_WAKE_TOKEN: "Bearer wake-c",
    },
    hasClientElicit: false,
    resolveTarget,
  });
  const plainD = createAgyDaemonClient({
    cwd: "/ws/delta",
    env: { RUBATO_AGY_WORKSPACE: "/ws/delta" },
    elicit: async (message, schema) => {
      plainElicits.push({ message, schema });
      return { action: "accept", content: { answer: "plain-approved" } };
    },
    resolveTarget,
  });
  t.after(async () => {
    await Promise.allSettled([leadA.close(), leadB.close(), memberC.close(), plainD.close()]);
  });

  // Open all 4 concurrently and verify they share the exact same daemon PID.
  const [listA, listB, listC, listD] = await Promise.all([leadA.list(), leadB.list(), memberC.list(), plainD.list()]);
  assert.equal(leadA.daemonPid, daemon.pid);
  assert.equal(leadB.daemonPid, daemon.pid);
  assert.equal(memberC.daemonPid, daemon.pid);
  assert.equal(plainD.daemonPid, daemon.pid);
  assert.equal(daemon.sessionCount, 4);

  // Lead vs team-member tool surfaces stay strictly isolated.
  assert.deepEqual(listA.map((x) => x.name), ["Agent", "read", "team_create"]);
  assert.deepEqual(listB.map((x) => x.name), ["Agent", "read", "team_create"]);
  assert.deepEqual(listC.map((x) => x.name), ["read", "team_send", "team_task_list"]);
  assert.deepEqual(listD.map((x) => x.name), ["Agent", "read", "team_create"]);

  // Per-session identity, workspace, and zero daemon process.env bleed.
  const [idA, idB, idC, idD] = await Promise.all([
    leadA.call("whoami", {}).then((r) => JSON.parse(r.content[0].text)),
    leadB.call("whoami", {}).then((r) => JSON.parse(r.content[0].text)),
    memberC.call("whoami", {}).then((r) => JSON.parse(r.content[0].text)),
    plainD.call("whoami", {}).then((r) => JSON.parse(r.content[0].text)),
  ]);
  assert.equal(idA.cwd, "/ws/alpha");
  assert.equal(idA.threadId, "thread-a");
  assert.equal(idA.member, null);
  assert.equal(idB.cwd, "/ws/beta");
  assert.equal(idB.threadId, "thread-b");
  assert.equal(idB.member, null);
  assert.equal(idC.cwd, "/ws/gamma");
  assert.equal(idC.member, "team-9::owner");
  assert.equal(idC.childWake, "http://127.0.0.1:60123/wake");
  assert.equal(idD.cwd, "/ws/delta");
  assert.equal(idD.member, null);

  // Per-session approval routing: A -> approvalUrlA, B -> approvalUrlB, D -> stdio elicit callback.
  const [elA, elB, elD] = await Promise.all([
    leadA.call("ask_approval", { prompt: "approve-a" }).then((r) => JSON.parse(r.content[0].text)),
    leadB.call("ask_approval", { prompt: "approve-b" }).then((r) => JSON.parse(r.content[0].text)),
    plainD.call("ask_approval", { prompt: "approve-d" }).then((r) => JSON.parse(r.content[0].text)),
  ]);
  assert.equal(elA.content.answer, "yes-from-a");
  assert.equal(elB.content.answer, "yes-from-b");
  assert.equal(elD.content.answer, "plain-approved");
  assert.equal(approvalsA.length, 1);
  assert.equal(approvalsA[0].message, "approve-a");
  assert.equal(approvalsB.length, 1);
  assert.equal(approvalsB[0].message, "approve-b");
  assert.equal(plainElicits.length, 1);
  assert.equal(plainElicits[0].message, "approve-d");

  // Shared daemon control HTTP server routes /pending-work per session token & rejects wrong token/Origin.
  await leadA.call("set_pending", { active: 2 });
  const ctrlA = controlEndpoints.get("thread-a");
  const ctrlB = controlEndpoints.get("thread-b");
  assert.equal(ctrlA.url, ctrlB.url);
  assert.notEqual(ctrlA.token, ctrlB.token);
  const resA = await fetch(`${ctrlA.url}/pending-work`, { headers: { authorization: ctrlA.token } });
  assert.equal(resA.status, 200);
  assert.equal((await resA.json()).pending, true);
  const resB = await fetch(`${ctrlB.url}/pending-work`, { headers: { authorization: ctrlB.token } });
  assert.equal(resB.status, 200);
  assert.equal((await resB.json()).pending, false);
  const resBadOrigin = await fetch(`${ctrlA.url}/pending-work`, { headers: { authorization: ctrlA.token, origin: "https://evil.example" } });
  assert.equal(resBadOrigin.status, 403);
  const resBadTok = await fetch(`${ctrlA.url}/pending-work`, { headers: { authorization: "Bearer wrong" } });
  assert.equal(resBadTok.status, 403);

  // AbortSignal cancellation cancels only the aborted call on that session.
  const ac = new AbortController();
  const slowPromise = leadA.call("slow_cancel", {}, { signal: ac.signal });
  setTimeout(() => ac.abort(new Error("user_aborted")), 40);
  await assert.rejects(slowPromise, /user_aborted/);
  // Lead A remains healthy after cancelling one tool call.
  const afterCancel = await leadA.call("whoami", {});
  assert.equal(JSON.parse(afterCancel.content[0].text).threadId, "thread-a");

  // Closing clients cleans up their sessions inside the daemon.
  await leadA.close();
  await leadB.close();
  await memberC.close();
  await plainD.close();
  await sleep(50);
  assert.equal(daemon.sessionCount, 0);
  assert.equal(closedThreads.length, 4);
});

test("shared daemon rejects invalid auth token and mismatched code stamp", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "rb-agy-daemon-auth-"));
  const daemon = await startAgyMcpDaemon({
    agentDir: dir,
    runtimeRoot: "/fake/runtime",
    daemonDir: dir,
    descriptorPath: path.join(dir, "desc.json"),
    codeStamp: "stamp-good",
    idleTimeoutMs: 60_000,
    openSession: async () => ({ list: () => [], call: async () => ({ content: [] }), close: async () => {} }),
  });
  t.after(async () => {
    await daemon.close();
    await rm(dir, { recursive: true, force: true });
  });

  const probeAuth = (frame) => new Promise((resolve) => {
    const sock = net.createConnection({ host: "127.0.0.1", port: daemon.port });
    let buf = "";
    sock.on("connect", () => sock.write(`${JSON.stringify(frame)}\n`));
    sock.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      if (buf.includes("\n")) {
        resolve(JSON.parse(buf.split("\n")[0]));
        sock.destroy();
      }
    });
  });

  const badTok = await probeAuth({ type: "auth", token: "wrong-token", codeStamp: "stamp-good" });
  assert.equal(badTok.type, "auth.error");
  assert.equal(badTok.code, "unauthorized");

  const badStamp = await probeAuth({ type: "auth", token: daemon.token, codeStamp: "stamp-stale" });
  assert.equal(badStamp.type, "auth.error");
  assert.equal(badStamp.code, "stamp_mismatch");
});

test("daemon auto-spawn deduplicates concurrent clients, auto-recovers after SIGKILL, and exits cleanly when idle", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "rb-agy-daemon-life-"));
  const descriptorPath = path.join(dir, "agy-mcp-daemon-life.json");
  const codeStamp = "life-stamp-1";

  // Lightweight mock daemon entrypoint using startAgyMcpDaemon with an in-memory session factory.
  const mockDaemonFile = path.join(dir, "mock-daemon.mjs");
  const daemonModuleUrl = new URL("../agy-mcp-daemon.mjs", import.meta.url).href;
  await writeFile(mockDaemonFile, `
    import { startAgyMcpDaemon } from ${JSON.stringify(daemonModuleUrl)};
    const args = process.argv.slice(2);
    const get = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
    const daemon = await startAgyMcpDaemon({
      agentDir: get("--agent-dir"),
      runtimeRoot: get("--runtime-root") || "",
      daemonDir: get("--daemon-dir"),
      descriptorPath: get("--descriptor"),
      codeStamp: get("--code-stamp"),
      openSession: async ({ cwd, env }) => ({
        list: () => [{ name: "ping_tool", inputSchema: { type: "object", properties: {} } }],
        call: async (name) => ({ content: [{ type: "text", text: JSON.stringify({ name, cwd, thread: env.T3CODE_THREAD_ID, daemonPid: process.pid }) }] }),
        close: async () => {},
      }),
      onIdleShutdown: () => process.exit(0),
    });
    process.once("SIGTERM", () => void daemon.close().finally(() => process.exit(0)));
  `);

  const resolveTarget = async () => ({
    agentDir: dir,
    runtimeRoot: "/fake/runtime",
    daemonDir: dir,
    codeStamp,
    descriptorPath,
  });

  const spawnedPids = new Set();
  t.after(async () => {
    for (const pid of spawnedPids) {
      if (pidIsAlive(pid)) {
        try { process.kill(pid, "SIGTERM"); } catch {}
      }
    }
    await rm(dir, { recursive: true, force: true });
  });

  const makeClient = (id) => createAgyDaemonClient({
    cwd: `/ws/${id}`,
    env: { T3CODE_THREAD_ID: id, RUBATO_AGY_DAEMON_IDLE_MS: "300" },
    hasClientElicit: false,
    daemonEntry: mockDaemonFile,
    resolveTarget,
  });

  // 1. Thundering herd: 4 concurrent clients spawn ONE shared daemon.
  const clients = [makeClient("t1"), makeClient("t2"), makeClient("t3"), makeClient("t4")];
  t.after(async () => {
    await Promise.allSettled(clients.map((c) => c.close()));
  });
  const lists = await Promise.all(clients.map((c) => c.list()));
  for (const list of lists) assert.equal(list[0].name, "ping_tool");
  const pids = new Set(clients.map((c) => c.daemonPid));
  assert.equal(pids.size, 1, "all 4 concurrent clients must share a single daemon PID");
  const firstPid = [...pids][0];
  spawnedPids.add(firstPid);
  assert.ok(pidIsAlive(firstPid));

  // 2. Crash recovery: SIGKILL the shared daemon and verify client auto-respawns and recovers.
  process.kill(firstPid, "SIGKILL");
  const waitDead = Date.now() + 3_000;
  while (pidIsAlive(firstPid) && Date.now() < waitDead) await sleep(20);
  assert.equal(pidIsAlive(firstPid), false);

  const recoveredList = await clients[0].list();
  assert.equal(recoveredList[0].name, "ping_tool");
  const secondPid = clients[0].daemonPid;
  spawnedPids.add(secondPid);
  assert.notEqual(secondPid, firstPid);
  assert.ok(pidIsAlive(secondPid));

  const callRes = await clients[0].call("ping_tool", {});
  const payload = JSON.parse(callRes.content[0].text);
  assert.equal(payload.thread, "t1");
  assert.equal(payload.daemonPid, secondPid);

  // 3. Clean idle shutdown when all sessions close.
  await Promise.all(clients.map((c) => c.close()));
  const waitExit = Date.now() + 4_000;
  while (pidIsAlive(secondPid) && Date.now() < waitExit) await sleep(30);
  assert.equal(pidIsAlive(secondPid), false, "daemon should exit cleanly after idle timeout");
  assert.equal(existsSync(descriptorPath), false, "daemon should clean up its descriptor on exit");
});

test("isSupportedPiNodeVersion and resolveDaemonNode skip incompatible PATH nodes (e.g. v22)", async (t) => {
  assert.equal(isSupportedPiNodeVersion("v22.13.1"), false);
  assert.equal(isSupportedPiNodeVersion("v24.14.9"), false);
  assert.equal(isSupportedPiNodeVersion("v24.15.0"), true);
  assert.equal(isSupportedPiNodeVersion("v25.0.0"), false);
  assert.equal(isSupportedPiNodeVersion("v26.13.0"), true);
  assert.equal(isSupportedPiNodeVersion(""), false);

  if (process.platform === "win32") return;
  const root = await mkdtemp(path.join(tmpdir(), "rb-daemon-node-ver-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const oldDir = path.join(root, "old");
  const goodDir = path.join(root, "good");
  await Promise.all([mkdir(oldDir), mkdir(goodDir)]);
  const oldNode = path.join(oldDir, "node");
  const goodNode = path.join(goodDir, "node");
  await writeFile(oldNode, "#!/bin/sh\necho v22.13.1\n", { mode: 0o755 });
  await writeFile(goodNode, "#!/bin/sh\necho v24.22.1\n", { mode: 0o755 });

  const picked = resolveDaemonNode(
    { PATH: `${oldDir}:${goodDir}` },
    process.platform,
    { execPath: "/Applications/Rubato.app/Contents/MacOS/Rubato", isElectron: true },
  );
  assert.equal(picked, goodNode);

  const fallback = resolveDaemonNode(
    { PATH: oldDir },
    process.platform,
    { execPath: "/Applications/Rubato.app/Contents/MacOS/Rubato", isElectron: true },
  );
  assert.equal(fallback, "/Applications/Rubato.app/Contents/MacOS/Rubato");
});

test("spawned daemon runs with cwd=agentDir, fails fast on early exit with stderr log, and enforces exit guard", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "rb-agy-daemon-hardening-"));
  const agentDir = path.join(dir, "agent-dir");
  const daemonDir = path.join(dir, "daemon-dir");
  const clientWs = path.join(dir, "ephemeral-worktree");
  await Promise.all([mkdir(agentDir), mkdir(daemonDir), mkdir(clientWs)]);
  t.after(() => rm(dir, { recursive: true, force: true }));

  // 1. Crashing daemon fails immediately (< 3s, not 20s timeout) and logs stderr to agy-mcp-daemon.log.
  const crashEntry = path.join(dir, "crash-daemon.mjs");
  await writeFile(crashEntry, 'process.stderr.write("fatal_boot_marker\\n"); process.exit(42);\n');
  const crashClient = createAgyDaemonClient({
    cwd: clientWs,
    env: { HOME: dir },
    hasClientElicit: false,
    daemonEntry: crashEntry,
    spawnTimeoutMs: 15_000,
    resolveTarget: async () => ({
      agentDir,
      runtimeRoot: "/fake/runtime",
      daemonDir,
      codeStamp: "crash-stamp",
      descriptorPath: path.join(daemonDir, "crash.json"),
    }),
  });
  const t0 = performance.now();
  await assert.rejects(crashClient.connect(), /exited early \(code=42/);
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 4_000, `expected fast failure on early daemon exit, got ${elapsed}ms`);
  const logText = await readFile(path.join(daemonDir, "agy-mcp-daemon.log"), "utf8");
  assert.match(logText, /fatal_boot_marker/);

  // 2. Daemon cwd is pinned to agentDir (never inherits clientWs) and installExitGuard blocks process.exit().
  const guardEntry = path.join(dir, "guard-daemon.mjs");
  const daemonMod = new URL("../agy-mcp-daemon.mjs", import.meta.url).href;
  const guardMod = new URL("../../pi-server/src/exit-guard.mjs", import.meta.url).href;
  await writeFile(guardEntry, `
    import { startAgyMcpDaemon } from ${JSON.stringify(daemonMod)};
    import { exitEngine, installExitGuard } from ${JSON.stringify(guardMod)};
    installExitGuard({ report: () => {} });
    const args = process.argv.slice(2);
    const get = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };
    const daemon = await startAgyMcpDaemon({
      agentDir: get("--agent-dir"),
      runtimeRoot: get("--runtime-root") || "",
      daemonDir: get("--daemon-dir"),
      descriptorPath: get("--descriptor"),
      codeStamp: get("--code-stamp"),
      idleTimeoutMs: 300,
      openSession: async () => ({
        list: () => [{ name: "probe" }],
        call: async (name) => {
          if (name === "try_exit") {
            let refused = false;
            try { process.exit(1); } catch (err) { refused = /refused/i.test(err.message); }
            return { content: [{ type: "text", text: JSON.stringify({ cwd: process.cwd(), refused }) }] };
          }
          return { content: [{ type: "text", text: "ok" }] };
        },
        close: async () => {},
      }),
      onIdleShutdown: () => exitEngine(0),
    });
    process.once("SIGTERM", () => void daemon.close().finally(() => exitEngine(0)));
  `);

  const guardDesc = path.join(daemonDir, "guard.json");
  const guardClient = createAgyDaemonClient({
    cwd: clientWs,
    env: { HOME: dir },
    hasClientElicit: false,
    daemonEntry: guardEntry,
    resolveTarget: async () => ({
      agentDir,
      runtimeRoot: "/fake/runtime",
      daemonDir,
      codeStamp: "guard-stamp",
      descriptorPath: guardDesc,
    }),
  });
  t.after(async () => {
    const pid = guardClient.daemonPid;
    await guardClient.close().catch(() => {});
    if (pid && pidIsAlive(pid)) {
      try { process.kill(pid, "SIGTERM"); } catch {}
    }
  });

  const res = await guardClient.call("try_exit", {});
  const info = JSON.parse(res.content[0].text);
  assert.equal(info.refused, true, "installExitGuard must refuse process.exit inside daemon");
  const { realpath } = await import("node:fs/promises");
  assert.equal(await realpath(info.cwd), await realpath(agentDir), "daemon cwd must be pinned to agentDir");
  const daemonPid = guardClient.daemonPid;
  await guardClient.close();
  const deadline = Date.now() + 4_000;
  while (pidIsAlive(daemonPid) && Date.now() < deadline) await sleep(30);
  assert.equal(pidIsAlive(daemonPid), false, "exitEngine(0) must allow clean idle shutdown");
});

const INSTALLED_RUNTIME = "/Applications/Rubato.app/Contents/Resources/rubato/engine/pi";
const REAL_RUNTIME = process.env.RUBATO_TEST_CANDIDATE
  || (existsSync(path.join(INSTALLED_RUNTIME, "rubato-pi-stage.json")) ? INSTALLED_RUNTIME : null);

test("end-to-end thin stdio proxies share one real Pi daemon across lead and team-member sessions", {
  skip: !REAL_RUNTIME,
  timeout: 45_000,
}, async (t) => {
  const { serveProfile } = await import("../../pi-server/src/profile-server.mjs");
  const root = await mkdtemp(path.join(tmpdir(), "rb-agy-real-daemon-"));
  const agentDir = path.join(root, "agent");
  const daemonDir = path.join(root, "daemon");
  const wsA = path.join(root, "ws-a");
  const wsB = path.join(root, "ws-b");
  const wsMember = path.join(root, "ws-member");
  await Promise.all([mkdir(agentDir, { recursive: true }), mkdir(daemonDir, { recursive: true }), mkdir(wsA), mkdir(wsB), mkdir(wsMember)]);
  const socketPath = path.join(root, "engine.sock");
  const engine = await serveProfile({ agentDir, socketPath, runtimeRoot: REAL_RUNTIME });
  const spawnedChildren = [];
  t.after(async () => {
    for (const child of spawnedChildren) {
      try { child.kill("SIGTERM"); } catch {}
    }
    await sleep(200);
    // Clean up daemon if still alive.
    try {
      const files = (await import("node:fs")).readdirSync(daemonDir).filter((f) => f.endsWith(".json"));
      for (const f of files) {
        const d = JSON.parse(await readFile(path.join(daemonDir, f), "utf8"));
        if (pidIsAlive(d.pid)) process.kill(d.pid, "SIGTERM");
      }
    } catch {}
    await engine.close();
    await rm(root, { recursive: true, force: true });
  });

  const spawnProxy = (cwd, extraEnv = {}) => {
    const cleanBase = sanitizeDaemonEnv(process.env);
    const child = spawn(process.execPath, [MCP_SERVER_FILE], {
      cwd,
      env: {
        ...cleanBase,
        RUBATO_PI_CODING_AGENT_DIR: agentDir,
        RUBATO_AGY_DAEMON_DIR: daemonDir,
        RUBATO_AGY_DAEMON_IDLE_MS: "800",
        RUBATO_AGY_WORKSPACE: cwd,
        PI_OFFLINE: "1",
        ...extraEnv,
      },
      stdio: ["pipe", "pipe", "pipe"],
    });
    spawnedChildren.push(child);
    let buf = "";
    const pending = new Map();
    child.stdout.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      let nl;
      while ((nl = buf.indexOf("\n")) !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        if (msg.id !== undefined && pending.has(msg.id)) {
          pending.get(msg.id)(msg);
          pending.delete(msg.id);
        }
      }
    });
    let nextId = 1;
    const req = (method, params = {}) => new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => reject(new Error(`MCP timeout: ${method}`)), 25_000);
      pending.set(id, (msg) => { clearTimeout(timer); resolve(msg); });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
    return { child, req, close: () => new Promise((resolve) => { child.once("exit", resolve); child.stdin.end(); }) };
  };

  const pA = spawnProxy(wsA, { T3CODE_THREAD_ID: "real-lead-a" });
  const pB = spawnProxy(wsB, { T3CODE_THREAD_ID: "real-lead-b" });
  const teamRunId = "11111111-1111-4111-8111-111111111111";
  const teamConfig = JSON.stringify({
    enabled: true,
    base_dir: path.join(wsMember, ".rubato-team"),
    stateDir: path.join(wsMember, ".rubato-state"),
    members: ["owner"],
  });
  const pMember = spawnProxy(wsMember, {
    RUBATO_TASK_MEMBER: `${teamRunId}::owner`,
    RUBATO_TASK_MEMBER_TASK_ID: "st_12345678",
    RUBATO_TASK_TEAM_CONFIG: teamConfig,
    RUBATO_PI_ROLE: "owner",
  });

  await Promise.all([
    pA.req("initialize", { protocolVersion: "2024-11-05", capabilities: {} }),
    pB.req("initialize", { protocolVersion: "2024-11-05", capabilities: {} }),
    pMember.req("initialize", { protocolVersion: "2024-11-05", capabilities: {} }),
  ]);

  await writeFile(path.join(wsA, "marker.txt"), "workspace-alpha-marker\n");
  await writeFile(path.join(wsB, "marker.txt"), "workspace-beta-marker\n");

  const [listA, listB, listMember] = await Promise.all([
    pA.req("tools/list"),
    pB.req("tools/list"),
    pMember.req("tools/list"),
  ]);

  const namesA = listA.result.tools.map((tool) => tool.name);
  const namesB = listB.result.tools.map((tool) => tool.name);
  const namesM = listMember.result.tools.map((tool) => tool.name);
  const alwaysA = listA.result.tools.filter((tool) => tool._meta?.["antigravity/alwaysLoad"]).map((tool) => tool.name);
  const alwaysB = listB.result.tools.filter((tool) => tool._meta?.["antigravity/alwaysLoad"]).map((tool) => tool.name);
  const alwaysM = listMember.result.tools.filter((tool) => tool._meta?.["antigravity/alwaysLoad"]).map((tool) => tool.name);

  // Deterministic sorted prefix order matches across lead sessions.
  assert.deepEqual(namesA, namesB);
  assert.deepEqual(alwaysA, alwaysB);
  assert.ok(namesA.includes("tool_search"));
  assert.ok(namesA.includes("read"));
  assert.ok(namesA.includes("team_create"));
  assert.ok(alwaysA.includes("team_create"));
  assert.ok(!alwaysA.includes("team_send"), "lead must not promote member-only team_send to alwaysLoad");

  // Team member receives member board/send tools without leaking into lead sessions.
  assert.ok(namesM.includes("team_send"));
  assert.ok(namesM.includes("team_task_list"));
  assert.ok(namesM.includes("team_task_update"));
  assert.ok(alwaysM.includes("team_send"));
  assert.ok(alwaysM.includes("team_task_list"));
  assert.ok(!namesM.includes("team_create"), "team member must not receive lead-only team_create");

  // Per-thread workspace isolation on real Pi tools inside the same shared daemon.
  const [readA, readB] = await Promise.all([
    pA.req("tools/call", { name: "read", arguments: { path: "marker.txt" } }),
    pB.req("tools/call", { name: "read", arguments: { path: "marker.txt" } }),
  ]);
  assert.match(readA.result.content[0].text, /workspace-alpha-marker/);
  assert.match(readB.result.content[0].text, /workspace-beta-marker/);

  // Exactly one shared daemon descriptor exists in daemonDir.
  const descFiles = (await import("node:fs")).readdirSync(daemonDir).filter((f) => f.startsWith("agy-mcp-daemon-") && f.endsWith(".json"));
  assert.equal(descFiles.length, 1);
  const desc = JSON.parse(await readFile(path.join(daemonDir, descFiles[0]), "utf8"));
  assert.ok(pidIsAlive(desc.pid));

  await Promise.all([pA.close(), pB.close(), pMember.close()]);

  // Daemon shuts down cleanly after idle timeout once all 3 proxies disconnect.
  const deadline = Date.now() + 5_000;
  while (pidIsAlive(desc.pid) && Date.now() < deadline) await sleep(50);
  assert.equal(pidIsAlive(desc.pid), false, "real daemon should exit cleanly after all proxies disconnect");
});

test("a client closed while it is still finding the daemon leaves no connection behind", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "agy-close-race-"));
  const descriptorPath = path.join(dir, "daemon.json");
  const daemon = await startAgyMcpDaemon({ descriptorPath, codeStamp: "test", idleTimeoutMs: Infinity,
    openSession: async () => ({ list: () => [], call: () => ({}), close() {} }) });
  try {
    let found;
    const target = new Promise((resolve) => { found = resolve; });
    const client = createAgyDaemonClient({ resolveTarget: () => target });
    const connecting = client.connect().catch(() => {});
    await client.close();
    found({ descriptorPath, codeStamp: "test", daemonDir: dir, agentDir: dir, runtimeRoot: "" });
    await connecting;
    await sleep(50);
    assert.equal(client.isConnected(), false);
    assert.equal(daemon.sessionCount, 0);
  } finally {
    await daemon.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("shared daemon parks and reattaches a lead session across an approval-bridge rewind without closing it", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "rb-agy-daemon-handoff-"));
  const descriptorPath = path.join(dir, "agy-mcp-daemon-handoff.json");
  const codeStamp = "handoff-stamp-1";

  let rewinding = false;
  const approvalServer = createServer((req, res) => {
    if (req.headers.authorization !== "Bearer tok-handoff") {
      res.writeHead(403);
      res.end();
      return;
    }
    if (req.url === "/rewinding" && req.method === "GET") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ rewinding }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => approvalServer.listen(0, "127.0.0.1", resolve));
  t.after(() => approvalServer.close());
  const approvalUrl = `http://127.0.0.1:${approvalServer.address().port}/form`;

  let openCount = 0;
  let closeCount = 0;
  let runningSubagents = 0;
  const daemon = await startAgyMcpDaemon({
    agentDir: dir,
    runtimeRoot: "/fake/runtime",
    daemonDir: dir,
    descriptorPath,
    codeStamp,
    idleTimeoutMs: 60_000,
    handoffGraceMs: 2_000,
    openSession: async () => {
      openCount += 1;
      const instance = openCount;
      return {
        list: () => [{ name: "Agent" }, { name: "status" }],
        call: async (name) => {
          if (name === "Agent") runningSubagents += 1;
          return { content: [{ type: "text", text: JSON.stringify({ instance, runningSubagents }) }] };
        },
        close: async () => {
          closeCount += 1;
          runningSubagents = 0;
        },
      };
    },
  });
  t.after(async () => {
    await daemon.close();
    await rm(dir, { recursive: true, force: true });
  });

  const resolveTarget = async () => ({ agentDir: dir, runtimeRoot: "/fake/runtime", daemonDir: dir, codeStamp, descriptorPath });
  const env = {
    T3CODE_THREAD_ID: "thread-rewind-1",
    RUBATO_AGY_WORKSPACE: "/ws/rewind",
    RUBATO_AGY_APPROVAL_URL: approvalUrl,
    RUBATO_AGY_APPROVAL_TOKEN: "Bearer tok-handoff",
  };

  const first = createAgyDaemonClient({ cwd: "/ws/rewind", env, hasClientElicit: false, resolveTarget });
  await first.call("Agent", {});
  assert.equal(openCount, 1);
  assert.equal(closeCount, 0);
  assert.equal(runningSubagents, 1);

  // Simulate agy-native landing a cut (session/close kills old proxy, session/resume spawns a new one).
  rewinding = true;
  await first.close();
  await sleep(40);
  assert.equal(closeCount, 0, "rewinding disconnect must keep the live session parked instead of disposing it");
  assert.equal(daemon.sessionCount, 1, "parked session stays accounted for");

  const second = createAgyDaemonClient({ cwd: "/ws/rewind", env, hasClientElicit: false, resolveTarget });
  const status = JSON.parse((await second.call("status", {})).content[0].text);
  assert.equal(status.instance, 1, "replacement proxy must reattach to the original live session");
  assert.equal(status.runningSubagents, 1, "running subagents must survive the rewind handoff");
  assert.equal(openCount, 1);
  assert.equal(closeCount, 0);

  // Once rewinding ends, a real close disposes the session normally.
  rewinding = false;
  await second.close();
  await sleep(40);
  assert.equal(closeCount, 1);
  assert.equal(daemon.sessionCount, 0);
});

test("shared daemon closes a parked rewind session once its grace window expires without reconnect", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "rb-agy-daemon-expire-"));
  const descriptorPath = path.join(dir, "agy-mcp-daemon-expire.json");
  const codeStamp = "expire-stamp-1";
  let closed = 0;
  const daemon = await startAgyMcpDaemon({
    agentDir: dir,
    runtimeRoot: "/fake/runtime",
    daemonDir: dir,
    descriptorPath,
    codeStamp,
    idleTimeoutMs: 60_000,
    handoffGraceMs: 80,
    checkRewinding: async () => true,
    openSession: async () => ({
      list: () => [],
      call: async () => ({ content: [] }),
      close: async () => { closed += 1; },
    }),
  });
  t.after(async () => {
    await daemon.close();
    await rm(dir, { recursive: true, force: true });
  });

  const resolveTarget = async () => ({ agentDir: dir, runtimeRoot: "/fake/runtime", daemonDir: dir, codeStamp, descriptorPath });
  const client = createAgyDaemonClient({
    cwd: "/ws/expire",
    env: {
      T3CODE_THREAD_ID: "thread-expire",
      RUBATO_AGY_APPROVAL_URL: "http://127.0.0.1:41111/form",
      RUBATO_AGY_APPROVAL_TOKEN: "Bearer tok-expire",
    },
    hasClientElicit: false,
    resolveTarget,
  });
  await client.list();
  await client.close();
  await sleep(20);
  assert.equal(closed, 0, "still within grace window");
  await sleep(120);
  assert.equal(closed, 1, "parked session must close once grace window expires");
  assert.equal(daemon.sessionCount, 0);
});
