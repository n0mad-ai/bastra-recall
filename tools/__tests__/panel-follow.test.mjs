import test from "node:test";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { PaneFollower, sessionForSurface } from "../../packages/statusline/src/panel/follow.ts";
import { t as text } from "../../packages/statusline/src/panel/i18n.ts";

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

/** A `cmux` on PATH that answers from panes.json, and a home with cmux session stores. */
async function fakeCmux(t) {
  const dir = await mkdtemp(join(tmpdir(), "bastra-panel-follow-"));
  await mkdir(join(dir, ".cmuxterm"));
  await writeFile(join(dir, "cmux"), `#!/bin/sh\necho >> "${dir}/calls"\nexec cat "${dir}/panes.json"\n`, {
    mode: 0o755,
  });
  const previousPath = process.env.PATH;
  process.env.PATH = dir + delimiter + previousPath;
  t.after(async () => {
    process.env.PATH = previousPath;
    await rm(dir, { recursive: true, force: true });
  });
  return {
    dir,
    panes: (...panes) => writeFile(join(dir, "panes.json"), JSON.stringify({ panes })),
    unanswered: () => writeFile(join(dir, "panes.json"), ""),
    claude: (store) => writeFile(join(dir, ".cmuxterm", "claude-hook-sessions.json"), JSON.stringify(store)),
    calls: async () => (await readFile(join(dir, "calls"), "utf8")).length,
  };
}

const PANE = { id: "PANE", selected_surface_id: "surface" };
const posix = { skip: process.platform === "win32" };

test("the pane follower asks cmux once a second and answers from its cache in between", posix, async (t) => {
  const cmux = await fakeCmux(t);
  await cmux.panes(PANE);
  await cmux.claude(claudeStore("first", 10));
  const follower = new PaneFollower("workspace", "pane", cmux.dir);
  assert.deepEqual(await follower.poll(10_000), target("claude", "first"));

  await cmux.claude(claudeStore("successor", 20));
  assert.deepEqual(await follower.poll(10_999), target("claude", "first"), "cached within the second");
  assert.equal(await cmux.calls(), 1);
  assert.deepEqual(await follower.poll(11_000), target("claude", "successor"), "the successor takes over");
  assert.equal(await cmux.calls(), 2);
});

test("a vanished pane releases its session, an unanswered cmux call does not", posix, async (t) => {
  const cmux = await fakeCmux(t);
  await cmux.panes(PANE);
  await cmux.claude(claudeStore("first", 10));
  const follower = new PaneFollower("workspace", "pane", cmux.dir);
  assert.deepEqual(await follower.poll(10_000), target("claude", "first"));

  await cmux.unanswered();
  assert.deepEqual(await follower.poll(11_000), target("claude", "first"), "cmux busy keeps the last known tab");
  await cmux.panes({ id: "another", selected_surface_id: "surface" });
  assert.equal(await follower.poll(12_000), null);
  await cmux.unanswered();
  assert.equal(await follower.poll(13_000), null, "a released tab is not remembered");
  await cmux.panes(PANE);
  assert.deepEqual(await follower.poll(14_000), target("claude", "first"), "the pane binds again when it is back");
});

test("all three designs show the shared waiting state while no session runs in the pane", posix, async (t) => {
  const cmux = await fakeCmux(t);
  await cmux.panes();
  const panel = fileURLToPath(new URL("../../packages/statusline/src/recall-panel.ts", import.meta.url));
  for (const design of ["classic", "orbital", "ember"]) {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [
        ...["--import", "tsx", panel, "--follow", "pane", "--workspace", "workspace"],
        ...["--design", design, "--lang", "en", "--no-color"],
      ],
      { env: { ...process.env, HOME: cmux.dir }, timeout: 20_000 }
    );
    assert.ok(stdout.includes(text("en", "stage.noAgent")), `${design}:\n${stdout}`);
  }
});
