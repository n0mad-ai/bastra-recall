/**
 * What a hook lane may show is decided and booked in one step on the current
 * session state (#1818, #1819), and pause and backoff belong to the agent that
 * saw the hint (#1821).
 *
 * Runner: node --import tsx --import ../../scripts/test-env.mjs --test __tests__/hint-booking-per-agent.test.ts
 */
import { after, before, test } from "node:test";
import { strict as assert } from "node:assert";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runBashFailLane } from "../src/bash-fail-lane.js";
import { runBashPreLane } from "../src/bash-pre-lane.js";
import { runTodoLane } from "../src/todo-lane.js";
import { runWriteLane } from "../src/write-lane/index.js";
import { clearShown, loadSessionState, mutateSessionState } from "../src/session-state.js";

const HIT = "booking-fixture";
const RECALL = JSON.stringify({
  hits: [
    {
      id: HIT,
      title: "Booking fixture",
      type: "lesson",
      scope: "all-projects",
      summary: "Check it.",
      score: 80,
      matched_recall_when: true,
      anchor_strength: "strong",
    },
  ],
  vault_size: 1,
  latency_ms: 1,
  recall_id: "r",
  score_kind: "rrf",
});

let root = "";
const saved: Record<string, string | undefined> = {};
before(async () => {
  root = await mkdtemp(join(tmpdir(), "bastra-hint-booking-"));
  for (const [key, value] of Object.entries({ BASTRA_HOOK_STATE_DIR: join(root, "state"), BASTRA_TELEMETRY: "off" })) {
    saved[key] = process.env[key];
    process.env[key] = value;
  }
});
after(async () => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await rm(root, { recursive: true, force: true });
});

type Payload = { session_id: string; agent_id?: string };
const LANES = {
  "bash-fail": (p: Payload, base: string) =>
    runBashFailLane(
      {
        hook_event_name: "PostToolUseFailure",
        tool_name: "Bash",
        tool_input: { command: "npm run build" },
        error: "Command exited with non-zero status code 1: TS2304",
        ...p,
      } as Parameters<typeof runBashFailLane>[0],
      base
    ),
  write: (p: Payload, base: string) =>
    runWriteLane(
      {
        hook_event_name: "PreToolUse",
        tool_name: "Edit",
        cwd: root,
        tool_input: { file_path: join(root, "store", "migrate.ts"), old_string: "a", new_string: "b" },
        ...p,
      },
      base
    ),
  "bash-pre": (p: Payload, base: string) =>
    runBashPreLane(
      {
        hook_event_name: "PreToolUse",
        tool_name: "Bash",
        tool_input: { command: "rm -rf /tmp/whatever" },
        ...p,
      } as Parameters<typeof runBashPreLane>[0],
      base
    ),
  todo: (p: Payload, base: string) =>
    runTodoLane(
      {
        hook_event_name: "PreToolUse",
        tool_name: "TodoWrite",
        cwd: root,
        tool_input: {
          todos: [
            { content: "Migrate the auth middleware to the new session store", status: "pending" },
            { content: "Write regression tests for the session store migration", status: "pending" },
            { content: "Update the deployment notes for the session store", status: "pending" },
          ],
        },
        ...p,
      } as Parameters<typeof runTodoLane>[0],
      base
    ),
};

/** `together`: /hook/recall answers once that many callers wait. */
async function withDaemon(
  opts: { together?: number; onHinted?: () => Promise<unknown> },
  fn: (base: string) => Promise<void>
): Promise<void> {
  const waiting: Array<() => void> = [];
  const server = createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      const answer = (body: string) => res.writeHead(200, { "content-type": "application/json" }).end(body);
      if (req.url?.startsWith("/hook/recall")) {
        waiting.push(() => answer(RECALL));
        if (waiting.length >= (opts.together ?? 1)) for (const release of waiting.splice(0)) release();
      } else if (req.url === "/hook/hinted" && opts.onHinted) void opts.onHinted().then(() => answer("{}"));
      else answer("{}");
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    await fn(`http://127.0.0.1:${(server.address() as { port: number }).port}`);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
}
const pause = () => new Promise((r) => setTimeout(r, 60));

for (const lane of ["bash-fail", "write", "bash-pre"] as const) {
  test(`#1818: of two simultaneous ${lane} calls of one agent only one shows the memory`, async () => {
    const p = { session_id: `simultaneous-${lane}`, agent_id: "worker" };
    await withDaemon({ together: 2, onHinted: pause }, async (base) => {
      const out = await Promise.all([LANES[lane](p, base), LANES[lane](p, base)]);
      assert.equal(out.filter((o) => o.includes(HIT)).length, 1);
      if (lane === "bash-pre")
        assert.ok(
          out.every((o) => o.includes("hookSpecificOutput")),
          "the warning always goes out"
        );
    });
  });

  test(`#1818: simultaneous ${lane} calls of two agents both show it`, async () => {
    const session_id = `two-agents-${lane}`;
    await withDaemon({ together: 2, onHinted: pause }, async (base) => {
      const out = await Promise.all([
        LANES[lane]({ session_id, agent_id: "one" }, base),
        LANES[lane]({ session_id, agent_id: "two" }, base),
      ]);
      assert.equal(out.filter((o) => o.includes(HIT)).length, 2);
    });
  });
}

test("#1819: a compact while the failure hint is reported is not undone by its booking", async () => {
  const p = { session_id: "compact-while-hinting" };
  await withDaemon({ onHinted: () => clearShown(p.session_id) }, async (base) => {
    assert.match(await LANES["bash-fail"](p, base), new RegExp(HIT));
  });
  assert.deepEqual((await loadSessionState(p.session_id)).shown, {}, "the new context has not seen the hint");
});

test("#1821: a failure hint to the main agent does not pause a worker's first one", async () => {
  const session_id = "pause-per-agent";
  await withDaemon({}, async (base) => {
    assert.match(await LANES["bash-fail"]({ session_id }, base), new RegExp(HIT));
    assert.match(await LANES["bash-fail"]({ session_id, agent_id: "worker" }, base), new RegExp(HIT));
  });
});

for (const [lane, source] of [
  ["bash-fail", "bash-fail"],
  ["write", "write-edit"],
  ["todo", "todo-plan"],
] as const) {
  test(`#1821: the main agent's ${lane} backoff does not silence a fresh worker`, async () => {
    const session_id = `backoff-per-agent-${lane}`;
    await mutateSessionState(session_id, (s) => {
      s.sources = { [source]: { streak: 20, at: Date.now(), ids: ["unread"], skipped: 0 } };
    });
    await withDaemon({}, async (base) => {
      assert.doesNotMatch(await LANES[lane]({ session_id }, base), new RegExp(HIT), "the main agent backs off");
      assert.match(await LANES[lane]({ session_id, agent_id: "worker" }, base), new RegExp(HIT));
    });
    const state = await loadSessionState(session_id);
    assert.equal(state.sources?.[source]?.streak, 20, "the worker booked nothing on the main agent's entry");
    assert.deepEqual(Object.values(state.agentSources ?? {})[0]?.[source]?.ids, [HIT]);
  });
}
