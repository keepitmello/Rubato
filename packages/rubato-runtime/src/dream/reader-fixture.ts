import { DatabaseSync } from "node:sqlite"

// ProjectionStore keeps the initial prompt by userMessageId even if its own run_id is null.
// provider is an instance id; the driver belongs to the provider thread of this specific run.
export function appProjection(path: string, cwd: string, now: number) {
  const time = (offset: number) => new Date(now + offset).toISOString()
  const db = new DatabaseSync(path)
  db.exec(`CREATE TABLE projection_projects (project_id TEXT, workspace_root TEXT, deleted_at TEXT);
    CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT, project_id TEXT, title TEXT, active_provider_thread_id TEXT, created_at TEXT, deleted_at TEXT, payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_provider_threads (thread_id TEXT, provider_thread_id TEXT, driver TEXT, provider_instance_id TEXT);
    CREATE TABLE orchestration_v2_projection_runs (thread_id TEXT, run_id TEXT, ordinal INTEGER, provider TEXT, provider_thread_id TEXT, provider_instance_id TEXT, status TEXT, completed_at TEXT, payload_json TEXT);
    CREATE TABLE orchestration_v2_projection_messages (thread_id TEXT, message_id TEXT, run_id TEXT, role TEXT, streaming INTEGER, created_at TEXT, updated_at TEXT, payload_json TEXT);
    CREATE TABLE rubato_companion_rooms (thread_id TEXT);
    INSERT INTO rubato_companion_rooms VALUES ('room');
    INSERT INTO projection_projects VALUES ('project', 'not-the-worktree', NULL);`)
  const insertMessage = db.prepare("INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
  let ordinal = 0
  const run = (thread: string, id: string, status = "completed", extra = {}, driver = "antigravity", streaming = 0) => {
    const offset = ++ordinal * 10
    db.prepare("INSERT INTO orchestration_v2_projection_runs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(thread, id, ordinal, driver + "-lead", thread + driver, driver + "-lead", status, status === "completed" ? time(offset) : null,
        JSON.stringify({ userMessageId: id + "-user" }))
    insertMessage.run(thread, id + "-user", null, "user", 0, time(-100), time(-100), JSON.stringify({ text: id, ...extra }))
    insertMessage.run(thread, id + "-answer", id, "assistant", streaming, time(1), time(offset - 1), JSON.stringify({ text: `독립 검증자 PASS 판정 완료 ${id}` }))
  }
  for (const id of ["app", "room", "cron", "deleted", "side", "import:pi"]) {
    db.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?, 'project', 'Title', ?, ?, ?, ?)")
      .run(id, id + "rubato-pi", time(-1000), id === "deleted" ? time(1) : null, JSON.stringify({ worktreePath: cwd, lineage: { sideChat: id === "side" } }))
    for (const driver of ["rubato-pi", "antigravity"]) db.prepare("INSERT INTO orchestration_v2_projection_provider_threads VALUES (?, ?, ?, ?)")
      .run(id, id + driver, driver, driver + "-lead")
    if (id !== "app") run(id, "hidden-" + id)
  }
  run("app", "hidden-pi", "completed", {}, "rubato-pi")
  run("app", "hidden-scheduled", "completed", { scheduledTaskId: "task" })
  run("app", "hidden-review", "completed", { context: { records: [{ kind: "rubato-session", payload: { kind: "wake", what: "persona-review" } }] } })
  run("app", "hidden-summary", "completed", { createdBy: "agent", creationSource: "server" })
  run("app", "hidden-old", "rolled_back")
  run("app", "hidden-stream", "completed", {}, "antigravity", 1)
  run("app", "late", "running")
  run("app", "original")
  db.close()
  return time(ordinal * 10)
}
