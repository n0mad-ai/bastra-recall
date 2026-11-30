import { execFileSync, spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openAppDatabase } from "../src/app-database.js";
import { appRecordDatabasePath, readAppRecord } from "../src/app-record-store.js";
import { writePendingSuggestion, takePendingRelay } from "../src/pending-suggestions.js";

test("a busy SQLite relay neither blocks a reader nor loses the retried write", async () => {
  const root = await mkdtemp(join(tmpdir(), "pending-db-contention-")),
    path = join(root, "pending.json");
  const previous = process.env.BASTRA_PENDING_SUGGESTIONS_PATH;
  process.env.BASTRA_PENDING_SUGGESTIONS_PATH = path;
  let persisted = 0;
  try {
    await writePendingSuggestion("existing relay row");
    const holder = openAppDatabase({ path: appRecordDatabasePath(path) });
    holder.sqlite.exec("BEGIN IMMEDIATE");
    let write: Promise<void>;
    try {
      const started = performance.now();
      assert.deepEqual(await takePendingRelay(), { recency: [], trends: [] });
      assert.ok(performance.now() - started < 200, "a reader must not wait for the normal 10s SQLite timeout");
      write = writePendingSuggestion("retried relay row", {
        onPersisted: () => {
          persisted++;
        },
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal(persisted, 0, "busy is not a durable write acknowledgement");
      assert.equal(JSON.parse(readAppRecord("pending-suggestions", path)).length, 1);
    } finally {
      holder.sqlite.exec("ROLLBACK");
      holder.close();
    }
    await write;
    assert.equal(persisted, 1);
    const relay = await takePendingRelay();
    assert.deepEqual(
      relay.recency.map((row) => row.blocks),
      ["existing relay row", "retried relay row"]
    );
  } finally {
    if (previous === undefined) delete process.env.BASTRA_PENDING_SUGGESTIONS_PATH;
    else process.env.BASTRA_PENDING_SUGGESTIONS_PATH = previous;
  }
});

test(
  "legacy FIFO override is rejected without blocking its process",
  { skip: process.platform === "win32" },
  async () => {
    const root = await mkdtemp(join(tmpdir(), "app-state-fifo-")),
      path = join(root, "state.json");
    execFileSync("mkfifo", [path]);
    const module = new URL("../src/app-record-store.ts", import.meta.url).href;
    const code = `import {readAppRecord} from ${JSON.stringify(module)};try{readAppRecord('fixture',${JSON.stringify(path)});process.exit(3);}catch(error){if(error.code!=='EINVAL')throw error;}`;
    const child = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code], {
      timeout: 2000,
      encoding: "utf8",
    });
    assert.equal(child.error, undefined);
    assert.equal(child.status, 0, child.stderr);
  }
);
