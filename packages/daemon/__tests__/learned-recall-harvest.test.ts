/**
 * Tests for src/learned-recall/harvest.ts — reading the event log, reconstructing
 * reaches and naming who wrote a logged query.
 *
 * Run: npx tsx --test packages/daemon/__tests__/learned-recall-harvest.test.ts
 */
import { test } from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strict as assert } from "node:assert";

import { readEventLog, reconstructReaches, queryOrigin, type TelemetryEvent } from "../src/learned-recall/harvest.js";

function ev(kind: string, fields: Record<string, unknown>): TelemetryEvent {
  return { kind, ts: "2026-06-14T00:00:00.000Z", ...fields };
}

test("reconstructReaches joins query (hook_recall/recall) to acted-on memory by recall_id", () => {
  const events = [
    ev("hook_recall", { recall_id: "r1", query: "warum schließt sich das Panel", tool_name: "UserPromptSubmit" }),
    ev("recall", { recall_id: "r2", query: "wie speichere ich das Feld" }),
    ev("recall_episode", { recall_id: "r1", memory_id: "nspanel-lesson", acted_on: true }),
    ev("recall_episode", { recall_id: "r2", memory_id: "save-lesson", acted_on: false }), // not acted on
    ev("recall_episode", { recall_id: "rX", memory_id: "orphan", acted_on: true }), // no matching query
  ];
  const reaches = reconstructReaches(events);
  assert.equal(reaches.length, 1, "only the acted_on episode with a known query counts");
  // The episode's ts and the occasion (no session on the row → the day) ride along.
  assert.deepEqual(reaches[0], {
    query: "warum schließt sich das Panel",
    memoryId: "nspanel-lesson",
    ts: events[2].ts,
    occasion: "day:2026-06-14",
  });
});

const TASK_NOTIFICATION =
  "<task-notification><task-id>b1</task-id><tool-use-id>toolu_0135deYEhUmCu82AjaPJPT9c</tool-use-id>" +
  "<output-file>/home/user/.claude/tasks/b1.output</output-file><status>completed</status></task-notification>";

test("#704 queryOrigin: explicit field, system-turn text, lane, legacy tool_name", () => {
  assert.equal(
    queryOrigin(ev("hook_recall", { query: "x y", origin: "system", dimensions: { hook_source: "prompt" } })),
    "system"
  );
  assert.equal(queryOrigin(ev("hook_recall", { query: TASK_NOTIFICATION, tool_name: "UserPromptSubmit" })), "system");
  assert.equal(
    queryOrigin(ev("hook_recall", { query: "  [Subagent hand-back] done", dimensions: { hook_source: "prompt" } })),
    "system"
  );
  assert.equal(
    queryOrigin(
      ev("hook_recall", { query: "Another Claude session sent a message: hi", tool_name: "UserPromptSubmit" })
    ),
    "system"
  );
  assert.equal(
    queryOrigin(
      ev("hook_recall", { query: "why does the panel close", origin: "owner", dimensions: { hook_source: "prompt" } })
    ),
    "owner"
  );
  // A prompt-lane row from before the origin field is never the owner.
  assert.equal(
    queryOrigin(ev("hook_recall", { query: "why does the panel close", dimensions: { hook_source: "prompt" } })),
    "unknown"
  );
  assert.equal(
    queryOrigin(ev("hook_recall", { query: "why does the panel close", tool_name: "UserPromptSubmit" })),
    "unknown"
  );
  assert.equal(queryOrigin(ev("hook_recall", { query: "panel dismiss", dimensions: { hook_source: "mcp" } })), "agent");
  assert.equal(queryOrigin(ev("recall", { query: "panel dismiss" })), "agent");
  assert.equal(
    queryOrigin(
      ev("hook_recall", { query: "src/panel.swift", dimensions: { hook_source: "pre-tool" }, tool_name: "Edit" })
    ),
    "tool"
  );
  assert.equal(queryOrigin(ev("hook_recall", { query: "npm test", tool_name: "Bash" })), "tool");
  assert.equal(queryOrigin(ev("hook_recall", { query: "no lane at all" })), "unknown");
});

test("strict event-log reads treat a missing fresh-install directory as empty", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "bastra-harvest-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  assert.deepEqual(await readEventLog(join(dir, "missing", "logs"), null, { strict: true }), []);
  const file = join(dir, "not-a-directory");
  await writeFile(file, "");
  await assert.rejects(readEventLog(file, null, { strict: true }), { code: "ENOTDIR" });
  assert.deepEqual(await readEventLog(file), [], "non-strict callers retain their fallback");
});
