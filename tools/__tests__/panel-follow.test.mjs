import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { sessionForSurface } from "../../packages/statusline/src/panel/follow.ts";

const record = (sessionId, updatedAt, fields = {}) => ({
  sessionId,
  surfaceId: "surface",
  updatedAt,
  ...fields,
});

const codexStore = (fields) => ({
  activeSessionsBySurface: { surface: { sessionId: "codex", updatedAt: 20 } },
  sessions: { codex: record("codex", 20, fields) },
});

const claudeStore = (sessionId, updatedAt) => ({ sessions: { [sessionId]: record(sessionId, updatedAt) } });

const target = (client, sessionId) => ({ client, sessionId, transcript: null });

test("an explicit Codex session end releases the followed surface, even with a retained active marker", async () => {
  const codex = codexStore({ pid: process.pid, hookEventName: "SessionEnd" });
  const claude = claudeStore("older-claude", 10);
  assert.equal(await sessionForSurface({ codex, claude }, "surface"), null);
});

test("a vanished Codex process releases the surface even without an end hook", async () => {
  const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  await once(child, "exit");
  const codex = codexStore({ pid: child.pid, hookEventName: "PermissionRequest" });
  const claude = claudeStore("older-claude", 10);
  assert.equal(await sessionForSurface({ codex, claude }, "surface"), null);
});

test("a surviving Codex process stays bound after Stop, and a newer session can take over", async () => {
  const codex = codexStore({ pid: process.pid, hookEventName: "Stop" });
  assert.deepEqual(await sessionForSurface({ codex }, "surface"), target("codex", "codex"));
  codex.sessions.codex.hookEventName = "SessionEnd";
  const claude = claudeStore("new-claude", 30);
  assert.deepEqual(await sessionForSurface({ codex, claude }, "surface"), target("claude", "new-claude"));
  codex.activeSessionsBySurface.surface = { sessionId: "new-codex", updatedAt: 40 };
  codex.sessions["new-codex"] = record("new-codex", 40, { pid: process.pid, hookEventName: "SessionStart" });
  assert.deepEqual(await sessionForSurface({ codex, claude }, "surface"), target("codex", "new-codex"));
});

test(
  "a reused PID cannot revive an earlier Codex process generation",
  { skip: process.platform === "win32" },
  async () => {
    const codex = codexStore({ pid: process.pid, pidStartSeconds: 1, hookEventName: "Stop" });
    assert.equal(await sessionForSurface({ codex }, "surface"), null);
  }
);
