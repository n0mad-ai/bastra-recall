import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, appendFile, rename } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { ClaudeLiveSource, publishNative, cmuxWorking } from "../../packages/statusline/src/panel/claude-data.ts";
import { renderNeural } from "../../packages/statusline/src/panel/neural.ts";
import { dropCallerGitEnv } from "../../scripts/caller-git-env.mjs";

// #1669: started without test-env.mjs, this file's git must still not reach a caller's GIT_DIR/GIT_WORK_TREE.
dropCallerGitEnv();

test("Claude terminal hooks override stale running status and prompt depth", () => {
  for (const hookEventName of ["Stop", "SessionEnd", "SessionStart", "Notification"]) {
    assert.equal(
      cmuxWorking({ hookEventName, agentLifecycle: "running", runtimeStatus: "running", activePromptDepth: 1 }),
      false,
      hookEventName
    );
  }
  assert.equal(
    cmuxWorking({ hookEventName: "UserPromptSubmit", agentLifecycle: "running", activePromptDepth: 1 }),
    true
  );
});

test("Claude stops all themes at Stop despite pending transcript tools and a fresh feed, then resumes on the next prompt", async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "claude-panel-idle-"));
  t.mock.method(os, "homedir", () => dir);
  await mkdir(path.join(dir, ".cmuxterm"));
  const registry = path.join(dir, ".cmuxterm", "claude-hook-sessions.json");
  const setHook = (hookEventName) =>
    writeFile(
      registry,
      JSON.stringify({
        sessions: {
          ours: {
            sessionId: "ours",
            hookEventName,
            agentLifecycle: "running",
            runtimeStatus: "running",
            activePromptDepth: 1,
          },
        },
      })
    );
  const file = path.join(dir, "claude.jsonl"),
    now = Date.now();
  t.mock.method(Date, "now", () => now);
  const row = (type, content, at, extra = {}) => ({
    type,
    sessionId: "ours",
    timestamp: new Date(at).toISOString(),
    message: { content },
    ...extra,
  });
  await writeFile(
    file,
    [
      row("user", "Hi", now - 1000, { promptId: "p1" }),
      row("assistant", [{ type: "tool_use", id: "done", name: "mcp__bastra-recall__recall" }], now - 500),
      row("user", [{ type: "tool_result", tool_use_id: "done", content: '{"hits":[{}]}' }], now - 100),
      row(
        "assistant",
        [
          { type: "tool_use", id: "pending-recall", name: "mcp__bastra-recall__recall" },
          { type: "tool_use", id: "pending-bash", name: "Bash" },
        ],
        now - 50
      ),
    ]
      .map(JSON.stringify)
      .join("\n") + "\n"
  );
  await publishNative({ session_id: "ours", transcript_path: file, prompt_id: "p1", cwd: dir }, dir);
  await writeFile(
    path.join(dir, "1.json"),
    JSON.stringify({ cc_session_id: "ours", ts: now - 10, current_stage: "vector" })
  );
  await setHook("UserPromptSubmit");
  const source = new ClaudeLiveSource("ours", dir, dir);
  const busy = await source.poll(now);
  assert.equal(busy.active, true);
  assert.equal(busy.agentActive, true);
  assert.equal(busy.recent, true);
  await setHook("Stop");
  const idle = await source.poll(now + 20);
  assert.equal(idle.active, false);
  assert.equal(idle.agentActive, false);
  assert.equal(idle.recent, false);
  assert.equal(idle.stage, "Recall bereit");
  assert.equal(idle.searches, 1);
  assert.equal(idle.hits, 1);
  for (const design of ["classic", "orbital", "ember"]) {
    for (const compact of [false, true]) {
      for (const light of [false, true]) {
        assert.notDeepEqual(
          renderNeural(busy, 145, 1, true, design, { compact, light }),
          renderNeural(busy, 145, 12, true, design, { compact, light }),
          design + " running"
        );
        assert.deepEqual(
          renderNeural(idle, 145, 1, true, design, { compact, light }),
          renderNeural(idle, 145, 12, true, design, { compact, light }),
          design + " idle"
        );
      }
    }
  }
  await appendFile(file, JSON.stringify(row("user", "Next", now + 50, { promptId: "p2" })) + "\n");
  await setHook("UserPromptSubmit");
  const next = await source.poll(now + 60);
  assert.equal(next.agentActive, true);
  assert.equal(next.active, false);
  assert.equal(next.recent, false);
  assert.equal(next.searches, 0);
});

test("an API error ends the Claude turn like Stop: StopFailure fires instead of Stop", () => {
  assert.equal(
    cmuxWorking({
      hookEventName: "StopFailure",
      agentLifecycle: "running",
      runtimeStatus: "running",
      activePromptDepth: 1,
    }),
    false
  );
});

/**
 * Esc fires no hook, so cmux keeps the last in-turn hook. Claude Code 2.1.3xx writes no `turn_duration` row after
 * Esc either; its only turn end is a user row with one text block holding a fixed interrupt marker, under the
 * interrupted prompt's promptId, followed by queue-operation rows. Shapes from real transcripts, synthetic content.
 */
async function escFixture(t, hookEventName = "PreToolUse") {
  const dir = await mkdtemp(path.join(os.tmpdir(), "claude-panel-esc-"));
  t.mock.method(os, "homedir", () => dir);
  await mkdir(path.join(dir, ".cmuxterm"));
  const registry = path.join(dir, ".cmuxterm", "claude-hook-sessions.json");
  const setHook = (name) =>
    writeFile(
      registry,
      JSON.stringify({ sessions: { ours: { sessionId: "ours", hookEventName: name, agentLifecycle: "running" } } })
    );
  await setHook(hookEventName);
  const file = path.join(dir, "claude.jsonl"),
    now = Date.now();
  t.mock.method(Date, "now", () => now);
  const row = (type, content, at, extra = {}) => ({
    type,
    sessionId: "ours",
    isSidechain: false,
    timestamp: new Date(at).toISOString(),
    message: { content },
    ...extra,
  });
  const marker = (text, at, extra = {}) => row("user", [{ type: "text", text }], at, { promptId: "p1", ...extra });
  const queued = (at) => [
    {
      type: "queue-operation",
      operation: "enqueue",
      content: "x",
      sessionId: "ours",
      timestamp: new Date(at).toISOString(),
    },
    { type: "queue-operation", operation: "dequeue", sessionId: "ours", timestamp: new Date(at).toISOString() },
  ];
  const write = (rows) => appendFile(file, rows.map(JSON.stringify).join("\n") + "\n");
  await write([row("user", "Hi", now - 3000, { promptId: "p1" })]);
  await publishNative({ session_id: "ours", transcript_path: file, prompt_id: "p1", cwd: dir }, dir);
  const source = new ClaudeLiveSource("ours", dir, dir);
  return { dir, file, now, row, marker, queued, write, setHook, source };
}

test("Esc while Claude streams ends the turn by Claude Code's interrupt row alone, until the next prompt", async (t) => {
  const { now, row, marker, queued, write, setHook, source } = await escFixture(t, "UserPromptSubmit");
  await write([
    row("assistant", [{ type: "thinking", thinking: "" }], now - 2000, {
      message: { content: [{ type: "thinking", thinking: "" }], stop_reason: null },
    }),
  ]);
  assert.equal((await source.poll(now)).agentActive, true);
  await write([marker("[Request interrupted by user]", now - 1000), ...queued(now - 990)]);
  const idle = await source.poll(now);
  assert.equal(idle.agentActive, false);
  assert.equal(idle.stage, "Recall bereit");
  // The next real prompt right after the interrupt is followed again.
  await write([row("user", "Weiter", now - 500, { promptId: "p2" })]);
  await setHook("UserPromptSubmit");
  assert.equal((await source.poll(now)).agentActive, true);
});

test("Esc during a running tool ends the turn: the failed tool_result continues it, the marker row ends it", async (t) => {
  const { now, row, marker, queued, write, source } = await escFixture(t);
  await write([
    row("assistant", [{ type: "tool_use", id: "done", name: "mcp__bastra-recall__recall" }], now - 2900),
    row("user", [{ type: "tool_result", tool_use_id: "done", content: '{"hits":[{}]}' }], now - 2800, {
      promptId: "p1",
    }),
    row("assistant", [{ type: "tool_use", id: "b", name: "Bash" }], now - 2000),
  ]);
  assert.equal((await source.poll(now)).agentActive, true);
  await write([
    row("user", [{ type: "tool_result", tool_use_id: "b", content: "Error: stopped", is_error: true }], now - 1100, {
      promptId: "p1",
      toolUseResult: "Error: stopped",
    }),
  ]);
  // A tool result is a user-role row that continues the turn.
  assert.equal((await source.poll(now)).agentActive, true);
  await write([marker("[Request interrupted by user]", now - 1000), ...queued(now - 990)]);
  const idle = await source.poll(now);
  assert.equal(idle.agentActive, false);
  // The marker shares the interrupted prompt's promptId: the turn's counters stay.
  assert.equal(idle.searches, 1);
  assert.equal(idle.hits, 1);
  // A turn that starts without a prompt (teammate message, task notification) is followed again.
  await write([row("assistant", [{ type: "tool_use", id: "c", name: "Bash" }], now - 500)]);
  assert.equal((await source.poll(now)).agentActive, true);
});

test("Esc at a permission prompt ends the turn by the 'for tool use' marker after the rejected tool_result", async (t) => {
  const { now, row, marker, queued, write, source } = await escFixture(t, "PermissionRequest");
  await write([
    row("assistant", [{ type: "tool_use", id: "b", name: "Bash" }], now - 2000, {
      message: { content: [{ type: "tool_use", id: "b", name: "Bash" }], stop_reason: "tool_use" },
    }),
  ]);
  assert.equal((await source.poll(now)).agentActive, true);
  await write([
    row(
      "user",
      [{ type: "tool_result", tool_use_id: "b", content: "The user doesn't want to proceed.", is_error: true }],
      now - 1100,
      {
        promptId: "p1",
        toolUseResult: "User rejected tool use",
      }
    ),
    marker("[Request interrupted by user for tool use]", now - 1000),
    ...queued(now - 990),
  ]);
  const idle = await source.poll(now);
  assert.equal(idle.agentActive, false);
  assert.equal(idle.stage, "Recall bereit");
});

test("only Claude Code's exact interrupt row ends a turn: typed or subagent text does not stop the main turn", async (t) => {
  const { now, row, marker, write, source } = await escFixture(t);
  await write([row("assistant", [{ type: "tool_use", id: "b", name: "Bash" }], now - 2000)]);
  // A typed string prompt, a marker with more text, two blocks, or a subagent's interrupt are not the client's row.
  await write([
    row("user", "[Request interrupted by user]", now - 1500, { promptId: "p2" }),
    marker("[Request interrupted by user] and more", now - 1400),
    row(
      "user",
      [
        { type: "text", text: "[Request interrupted by user]" },
        { type: "text", text: "x" },
      ],
      now - 1300
    ),
    marker("[Request interrupted by user]", now - 1200, { isSidechain: true }),
  ]);
  assert.equal((await source.poll(now)).agentActive, true);
  // Typed as one exact text block it ends the turn only until the next assistant row resumes it: harmless.
  await write([marker("[Request interrupted by user]", now - 1000)]);
  assert.equal((await source.poll(now)).agentActive, false);
  await write([row("assistant", [{ type: "text", text: "ok" }], now - 500)]);
  assert.equal((await source.poll(now)).agentActive, true);
});

test("an interrupted turn stays ended when the transcript is re-read after truncation or replacement", async (t) => {
  const { file, now, row, marker, write, source } = await escFixture(t);
  await write([row("assistant", [{ type: "tool_use", id: "b", name: "Bash" }], now - 2000)]);
  assert.equal((await source.poll(now)).agentActive, true);
  // Shorter content (same inode) forces a fresh read from offset 0.
  await writeFile(file, JSON.stringify(marker("[Request interrupted by user]", now - 1000)) + "\n");
  assert.equal((await source.poll(now)).agentActive, false);
  // A replaced file (new inode) with a turn in progress is followed again.
  const next = file + ".new";
  await writeFile(
    next,
    [
      row("user", "Neu", now - 800, { promptId: "p3" }),
      row("assistant", [{ type: "tool_use", id: "c", name: "Bash" }], now - 700),
    ]
      .map(JSON.stringify)
      .join("\n") + "\n"
  );
  await rename(next, file);
  assert.equal((await source.poll(now)).agentActive, true);
});

test("a turn_duration row still ends the turn, and StopFailure still wins over a running transcript", async (t) => {
  const { now, row, write, setHook, source } = await escFixture(t);
  await write([row("assistant", [{ type: "tool_use", id: "b", name: "Bash" }], now - 2000)]);
  assert.equal((await source.poll(now)).agentActive, true);
  await setHook("StopFailure");
  assert.equal((await source.poll(now)).agentActive, false);
  await setHook("PostToolUse");
  assert.equal((await source.poll(now)).agentActive, true);
  await write([
    {
      type: "system",
      subtype: "turn_duration",
      durationMs: 2000,
      sessionId: "ours",
      timestamp: new Date(now - 900).toISOString(),
    },
  ]);
  assert.equal((await source.poll(now)).agentActive, false);
});
