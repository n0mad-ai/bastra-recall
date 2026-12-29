/**
 * #1836: a hook client answers before the host's registered `timeout`, whatever
 * BASTRA_HOOK_TIMEOUT_MS holds. The host cancels a hook that reaches it and
 * drops the output, so the client would not fail open.
 *
 * Each client runs for real with a budget far above the registration. A preload
 * records the timers it arms, so no assertion depends on the wall clock.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { hookDefinitions } from "../src/cli/adapters/claude-code-hooks.js";
import { codexHookDefinitions } from "../src/cli/adapters/codex-hooks.js";

const PKG = resolve(fileURLToPath(import.meta.url), "../..");

const PRELOAD = `
import { writeFileSync } from "node:fs";
const armed = [];
const real = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...args) => (armed.push(Number(ms ?? 0)), real(fn, ms, ...args));
process.on("exit", () => writeFileSync(process.env.BASTRA_TEST_TIMERS, JSON.stringify(armed)));
`;

const bash = { tool_name: "Bash", tool_input: { command: "ls" } };
const LANES: Record<string, { client: string; payload: Record<string, unknown> }> = {
  write: {
    client: "hook.ts",
    payload: {
      hook_event_name: "PreToolUse",
      tool_name: "Write",
      tool_input: { file_path: "/tmp/app.ts", content: "x" },
    },
  },
  prompt: { client: "prompt-hook.ts", payload: { hook_event_name: "UserPromptSubmit", prompt: "what was that" } },
  todo: {
    client: "todo-hook.ts",
    payload: { hook_event_name: "PreToolUse", tool_name: "TaskCreate", tool_input: { subject: "a step" } },
  },
  "bash-pre": { client: "bash-pre-hook.ts", payload: { hook_event_name: "PreToolUse", ...bash } },
  "bash-fail": { client: "bash-fail-hook.ts", payload: { hook_event_name: "PostToolUse", ...bash } },
  gate: { client: "gate-hook.ts", payload: { hook_event_name: "PreToolUse", ...bash } },
  stop: { client: "stop-hook.ts", payload: { hook_event_name: "Stop" } },
  session: { client: "session-hook.ts", payload: { hook_event_name: "SessionStart", source: "startup" } },
};

/** The shortest registration of a lane, over the events where its client waits for the daemon. */
function registeredMs(lane: string): number {
  const timeouts = [...hookDefinitions({ includeStop: true }), ...codexHookDefinitions(true)]
    .filter((def) => def.stubSubcommand === lane && !(lane === "session" && def.event === "SessionEnd"))
    .map((def) => def.timeout * 1000);
  return Math.min(...timeouts);
}

let dir: string;
let daemon: Server;
before(async () => {
  dir = await mkdtemp(join(tmpdir(), "bastra-registration-"));
  await writeFile(join(dir, "timers.mjs"), PRELOAD);
  daemon = createServer((req, res) => {
    req.resume();
    req.on("end", () => res.end("{}"));
  });
  await new Promise<void>((ok) => daemon.listen(0, "127.0.0.1", ok));
});
after(async () => {
  await new Promise((ok) => daemon.close(ok));
  await rm(dir, { recursive: true, force: true });
});

async function armedTimers(name: string, script: string[], payload: Record<string, unknown>): Promise<number[]> {
  const out = join(dir, `${name}.json`);
  const child = spawn(
    process.execPath,
    ["--import", "tsx", "--import", pathToFileURL(join(dir, "timers.mjs")).href, ...script],
    {
      cwd: PKG,
      env: {
        ...process.env,
        BASTRA_DAEMON_URL: `http://127.0.0.1:${(daemon.address() as AddressInfo).port}`,
        BASTRA_HOOK_TIMEOUT_MS: "10000",
        BASTRA_STOP_HOOK_TIMEOUT_MS: "10000",
        BASTRA_LOG_PATH: dir,
        BASTRA_TEST_TIMERS: out,
      },
      stdio: ["pipe", "ignore", "inherit"],
    }
  );
  child.stdin.end(JSON.stringify({ session_id: name, ...payload }));
  await new Promise((ok, ko) => child.on("close", ok).on("error", ko));
  return JSON.parse(await readFile(out, "utf8")) as number[];
}

for (const [lane, { client, payload }] of Object.entries(LANES)) {
  for (const [shape, script] of [
    ["node", [join(PKG, "src", client)]],
    ["stub", [join(PKG, "stub/bastra-hook.ts"), lane]],
  ] as const) {
    test(`${shape} ${lane}: a budget above the registration ends before the host's timeout`, async () => {
      const armed = await armedTimers(`${shape}-${lane}`, [...script], payload);
      // The kill switch and the request deadline.
      assert.ok(armed.length >= 2, `armed ${armed.join(", ")}`);
      const limit = registeredMs(lane) - 400;
      assert.ok(Math.max(...armed) <= limit, `armed ${armed.join(", ")} ms, limit ${limit} ms`);
    });
  }
}
