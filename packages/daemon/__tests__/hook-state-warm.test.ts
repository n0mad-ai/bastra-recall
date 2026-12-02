/**
 * The first hook after a daemon start is checked like every later one.
 *
 * Opening, migrating and reading the hook state is a once-per-process setup:
 * 17-20 ms on a fresh database here, more on a loaded CI runner, ~0.1 ms for
 * every later read. Started by the first prompt, gate or stop call, it ran
 * inside that call's 150 ms rulebook catalog budget (`catalogFor`), and the
 * rulebook check failed open for it ("parity de" in rulebook-phase4 on CI).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Vault, SearchIndex } from "@bastra-recall/core";
import { catalogFor } from "../src/rulebook-check.js";
import { warmSessionState } from "../src/session-state.js";
import { Telemetry } from "../src/telemetry.js";
import { startHttpServer } from "../src/http.js";

const kernel = async () => ({ entries: [], omitted: 0 });

/** Runs `fn` with BASTRA_HOOK_STATE_DIR on a fresh directory. */
async function inStateDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const previous = process.env.BASTRA_HOOK_STATE_DIR;
  const dir = await mkdtemp(join(tmpdir(), "hook-state-warm-"));
  process.env.BASTRA_HOOK_STATE_DIR = dir;
  try {
    return await fn(dir);
  } finally {
    if (previous === undefined) delete process.env.BASTRA_HOOK_STATE_DIR;
    else process.env.BASTRA_HOOK_STATE_DIR = previous;
    await rm(dir, { recursive: true, force: true });
  }
}

test("a warmed hook state is not charged to the first call's 150 ms catalog budget", async () => {
  // The next database open of this process takes 200 ms, as a slow first
  // hydration does on a loaded runner; every later statement is untouched.
  const exec = DatabaseSync.prototype.exec;
  let slowOpen = false;
  DatabaseSync.prototype.exec = function (this: DatabaseSync, sql: string) {
    if (slowOpen) {
      slowOpen = false;
      const until = Date.now() + 200;
      while (Date.now() < until);
    }
    return exec.call(this, sql);
  };
  try {
    // Control: the setup inside the budget is what makes the first call fail open.
    await inStateDir(async () => {
      slowOpen = true;
      await assert.rejects(catalogFor({ session_id: "cold", cwd: "/tmp" }, kernel), /rulebook_catalog_timeout/);
    });
    await inStateDir(async () => {
      slowOpen = true;
      await warmSessionState();
      assert.equal(slowOpen, false, "precondition: the warm-up performed the slow open");
      assert.deepEqual(await catalogFor({ session_id: "warm", cwd: "/tmp" }, kernel), await kernel());
    });
  } finally {
    DatabaseSync.prototype.exec = exec;
  }
});

test("starting the hook server sets up the hook state before any hook arrives", async () => {
  await inStateDir(async (dir) => {
    const vaultDir = await mkdtemp(join(tmpdir(), "hook-state-warm-vault-"));
    const vault = new Vault(vaultDir);
    await vault.init();
    const search = new SearchIndex(vault);
    const telemetry = new Telemetry({ logDir: vaultDir });
    const handle = await startHttpServer({
      port: 0,
      vault,
      search,
      telemetry,
      version: "test",
      toolDeps: { vault, search, telemetry, vaultPath: vaultDir },
      documentWriteEnabled: false,
      embedding: { on: false, providerId: "test", source: "none" },
    });
    try {
      // No request was sent: only the server start can have opened it.
      assert.ok((await stat(join(dir, "recall.db"))).isFile());
    } finally {
      await vault.stop?.();
      await handle.close();
      await rm(vaultDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });
});
