/**
 * #1746 — the app database cannot be opened: the web UI stays locked as before,
 * and the sign-in page learns the reason. Own file: the sign-in stores are
 * cached per process once they opened.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { defaultAppDatabasePath } from "../src/app-database.js";
import { JSON_TYPE, PASSWORD, USER, call, local, withServer } from "./ui-auth-harness.js";

test("an unreadable app database keeps the UI locked and is named to the sign-in page", async () => {
  // The runner's isolated file; the harness keeps its settings beside its own temp HOME.
  const path = defaultAppDatabasePath();
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, "this is not a database ".repeat(100));
  await withServer(async (port) => {
    const page = await call(port, "GET", "/ui/", local(port, { accept: "text/html" }));
    assert.equal(page.status, 302);
    assert.match(String(page.headers.location), /^\/ui\/login\?/);
    assert.equal((await call(port, "GET", "/ui/login", local(port))).status, 200);
    assert.equal((await call(port, "GET", "/ui/graph", local(port))).status, 401, "locked, not open");

    const state = await call(port, "GET", "/ui/auth/state", local(port));
    assert.deepEqual(state.json(), {
      account: "damaged",
      database: "unavailable",
      authenticated: false,
      access: "local",
      setupAllowed: false,
    });
    const body = JSON.stringify({ username: USER, password: PASSWORD });
    for (const path of ["/ui/auth/login", "/ui/auth/setup"]) {
      const refused = await call(port, "POST", path, local(port, JSON_TYPE), body);
      assert.equal(refused.status, 503, path);
      assert.deepEqual(refused.json(), { error: "database-unavailable" });
    }
  });
});
