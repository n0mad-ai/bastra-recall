/**
 * #1198 S5 — the Tasks browser session is bound to the web UI session: it works
 * through the tunnel with a valid UI session, ends with that session, and the
 * sign-in never grants Owner authority (the principal stays the local agent).
 */
import "./tasks-opt-in.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensureLocalTaskAgent } from "../src/task-auto-setup.js";
import { reportMediaDir } from "../src/task-report-media.js";
import { uiAuthStores } from "../src/ui-auth-stores.js";
import {
  JSON_TYPE,
  PUBLIC_ORIGIN,
  call,
  cookieOf,
  createAccount,
  local,
  resetAuth,
  signIn,
  tunnel,
  withServer,
} from "./ui-auth-harness.js";

/** Runs `fn` with an account, the tasks on and their store in a temp folder. */
async function withTasks(fn: (port: number, tasksPath: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "ui-auth-tasks-"));
  const previous = { path: process.env.BASTRA_TASKS_PATH, token: process.env.BASTRA_TASK_TOKEN };
  process.env.BASTRA_TASKS_PATH = join(root, "tasks.json");
  delete process.env.BASTRA_TASK_TOKEN;
  try {
    resetAuth();
    await createAccount();
    await ensureLocalTaskAgent();
    await withServer((port) => fn(port, join(root, "tasks.json")));
  } finally {
    if (previous.path === undefined) delete process.env.BASTRA_TASKS_PATH;
    else process.env.BASTRA_TASKS_PATH = previous.path;
    if (previous.token !== undefined) process.env.BASTRA_TASK_TOKEN = previous.token;
  }
}

test("#1804: the page's own polls do not extend the UI session, a user's request on the same route does", async () => {
  await withTasks(async (port) => {
    const db = uiAuthStores()!.db.sqlite;
    const ui = await signIn(port, "local");
    const idleSince = Date.now() - 30 * 60_000;
    const lastSeen = () => Number(db.prepare("SELECT last_seen_at FROM ui_sessions").get()!.last_seen_at);
    const rewind = () => db.prepare("UPDATE ui_sessions SET last_seen_at=?").run(idleSince);
    const post = (path: string, cookie: string, extra: Record<string, string> = {}) =>
      call(port, "POST", path, local(port, { ...JSON_TYPE, cookie, "x-bastra-csrf": ui.csrf, ...extra }), "{}");

    rewind();
    const opened = await post("/ui/tasks/session", ui.cookie);
    assert.equal(opened.status, 200, opened.body);
    assert.equal(lastSeen(), idleSince, "opening the task session is part of whichever request follows");

    const cookie = `${ui.cookie}; ${cookieOf(opened)}`;
    const task = { "x-bastra-task-csrf": String(opened.json().csrf) };
    for (const op of ["task_list", "task_report_list", "task_status"]) {
      rewind();
      const poll = await post(`/ui/tasks/api/${op}`, cookie, { ...task, "x-bastra-background": "1" });
      assert.equal(poll.status, 200, poll.body);
      assert.equal(lastSeen(), idleSince, `${op} poll`);
      assert.equal((await post(`/ui/tasks/api/${op}`, cookie, task)).status, 200);
      assert.ok(lastSeen() > idleSince, `${op} by the user`);
    }
    // The mark only withholds: it opens nothing, and nothing but "1" is a mark.
    assert.equal((await post("/ui/tasks/api/task_list", "", { ...task, "x-bastra-background": "1" })).status, 401);
    rewind();
    await post("/ui/tasks/api/task_list", cookie, { ...task, "x-bastra-background": "0" });
    assert.ok(lastSeen() > idleSince);
  });
});

test("#1808: a report's media need the UI session, on the Mac and through the tunnel", async () => {
  await withTasks(async (port, tasksPath) => {
    const id = "rm-0123456789abcdef.png";
    await mkdir(reportMediaDir(tasksPath), { recursive: true });
    await writeFile(join(reportMediaDir(tasksPath), id), "private picture");
    const url = `/ui/report-media/${id}`;
    const inside = await signIn(port, "local");
    const outside = await signIn(port, "public");
    for (const [where, headers] of [
      ["Mac", local(port)],
      ["tunnel", tunnel()],
      ["tunnel with the Mac's session", tunnel({ cookie: inside.cookie })],
    ] as const) {
      const refused = await call(port, "GET", url, headers);
      assert.equal(refused.status, 401, where);
      assert.doesNotMatch(refused.body, /private picture/, where);
    }
    assert.equal((await call(port, "GET", url, local(port, { cookie: inside.cookie }))).body, "private picture");
    assert.equal((await call(port, "GET", url, tunnel({ cookie: outside.cookie }))).body, "private picture");
  });
});

test("Tasks session through the tunnel follows the UI session", async () => {
  await withTasks(async (port) => {
    const ui = await signIn(port, "public");
    const write = (cookie: string, extra: Record<string, string> = {}) =>
      tunnel({ ...JSON_TYPE, origin: PUBLIC_ORIGIN, cookie, "x-bastra-csrf": ui.csrf, ...extra });
    const opened = await call(port, "POST", "/ui/tasks/session", write(ui.cookie), "{}");
    assert.equal(opened.status, 200, opened.body);
    assert.equal(opened.json().role, "agent", "never the Owner");
    assert.match(
      opened.headers["set-cookie"]![0]!,
      /^bastra_task_session=[^;]+; Secure; HttpOnly; SameSite=Strict; Path=\/ui\/tasks\/$/
    );
    const both = `${ui.cookie}; ${cookieOf(opened)}`;
    const taskCsrf = String(opened.json().csrf);
    const status = await call(
      port,
      "POST",
      "/ui/tasks/api/task_status",
      write(both, { "x-bastra-task-csrf": taskCsrf }),
      "{}"
    );
    assert.equal(status.status, 200, status.body);

    // A new UI session (another sign-in) does not inherit the old Tasks grant.
    const again = await signIn(port, "public");
    const mixed = `${again.cookie}; ${cookieOf(opened)}`;
    const stale = await call(
      port,
      "POST",
      "/ui/tasks/api/task_status",
      tunnel({
        ...JSON_TYPE,
        origin: PUBLIC_ORIGIN,
        cookie: mixed,
        "x-bastra-csrf": again.csrf,
        "x-bastra-task-csrf": taskCsrf,
      }),
      "{}"
    );
    assert.equal(stale.status, 401);

    // Logging out ends the UI session and with it the Tasks grant.
    assert.equal((await call(port, "POST", "/ui/auth/logout", write(ui.cookie), "{}")).status, 200);
    const after = await call(
      port,
      "POST",
      "/ui/tasks/api/task_status",
      write(both, { "x-bastra-task-csrf": taskCsrf }),
      "{}"
    );
    assert.equal(after.status, 401);
  });
});
