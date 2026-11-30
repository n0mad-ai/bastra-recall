/**
 * Codex save advice later in the same conversation (owner decision
 * 2026-11-30), and #1749: nothing the session start would skip is queued.
 *
 * Run: node --import tsx --import ./scripts/test-env.mjs --test packages/daemon/__tests__/save-eval-later.test.ts
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createServer, request } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scrubInjectedBlocks } from "@bastra-recall/core/scrub";
import { readAppRecord } from "../src/app-record-store.js";
import { runStopLane, type ClaudeStopPayload } from "../src/stop-lane.js";
import { runPromptLane } from "../src/prompt-lane.js";
import { cleanupOldStates, loadSessionState, mutateSessionState } from "../src/session-state.js";
import { formatActiveConventionsBlock } from "../src/prompt-format.js";
import { writePendingSuggestion } from "../src/pending-suggestions.js";
import { aggregateSaveSuggestions } from "../src/save-suggestion-stats.js";
import { parkSaveSuggestions } from "../src/save-eval-later.js";
import { telemetrySession } from "../src/telemetry-session.js";
import { createLaneDelivery } from "../src/lane-delivery.js";

const DECISION_TRANSCRIPT = [
  { role: "assistant", content: "Which architecture?\n1. Polling\n2. Queue" },
  { role: "user", content: "2" },
  { role: "assistant", content: "noted" },
];
const LATER = /<save-eval-now source="previous-turn">[\s\S]*^- architecture-decision: /m;

async function withSandbox(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "bastra-save-later-"));
  const env: Record<string, string> = {
    BASTRA_TELEMETRY: "on",
    BASTRA_LOG_PATH: join(dir, "logs"),
    BASTRA_PENDING_SUGGESTIONS_PATH: join(dir, "pending.json"),
    BASTRA_HOOK_STATE_DIR: join(dir, "state"),
    HOME: dir,
    USERPROFILE: dir,
  };
  const before = new Map(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  try {
    await fn(dir);
  } finally {
    for (const [k, v] of before) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await rm(dir, { recursive: true, force: true });
  }
}

const codexStop = (session_id: string) =>
  runStopLane(
    {
      hook_event_name: "Stop",
      cwd: process.cwd(),
      transcript: DECISION_TRANSCRIPT,
      session_id,
      bastra_client: "codex",
    } as ClaudeStopPayload,
    "http://127.0.0.1:1"
  );

const prompt = (session_id: string, text = "ok") =>
  runPromptLane(
    {
      hook_event_name: "UserPromptSubmit",
      session_id,
      prompt: text,
      cwd: process.cwd(),
      bastra_client: "codex",
    } as Parameters<typeof runPromptLane>[0],
    null,
    "http://127.0.0.1:1"
  );

function context(stdout: string): string {
  return (
    (JSON.parse(stdout) as { hookSpecificOutput?: { additionalContext?: string } }).hookSpecificOutput
      ?.additionalContext ?? ""
  );
}

async function events(dir: string): Promise<Record<string, unknown>[]> {
  const logDir = join(dir, "logs");
  const rows: Record<string, unknown>[] = [];
  for (const f of (await readdir(logDir)).filter((n) => n.startsWith("events-")))
    for (const l of (await readFile(join(logDir, f), "utf8")).split("\n")) if (l.trim()) rows.push(JSON.parse(l));
  return rows;
}

test("Codex: the Stop parks the advice, the next prompt of the same session shows it once", async () => {
  await withSandbox(async (dir) => {
    assert.equal(await codexStop("codex-later-a"), "{}", "Codex has no same-turn channel");
    assert.equal(existsSync(join(dir, "pending.json")), false, "nothing is queued for a session start");
    assert.equal((await loadSessionState("codex-later-a")).saveEvalLater?.length, 1);

    assert.match(context(await prompt("codex-later-a")), LATER, "a trivial prompt carries it");
    assert.equal(await prompt("codex-later-a"), "{}", "shown once");
    assert.equal(await codexStop("codex-later-a"), "{}");
    assert.equal(
      (await loadSessionState("codex-later-a")).saveEvalLater,
      undefined,
      "a delivered heuristic is not parked again"
    );

    const rows = await events(dir);
    assert.deepEqual(
      rows.filter((r) => r.kind === "save_eval_call").map((r) => r.delivery),
      ["next-prompt", "already-delivered"]
    );
    const delivered = rows.filter((r) => r.kind === "save_eval_delivered");
    assert.equal(delivered.length, 1);
    assert.equal(delivered[0].suggested_count, 1);
    assert.equal(delivered[0].heuristic, "architecture-decision");
    assert.equal(delivered[0].session_id, telemetrySession("codex-later-a"));
    // Only the hand-over counts as shown, at the prompt's time.
    const stats = aggregateSaveSuggestions(rows);
    assert.equal(stats?.suggestedSessions, 1);
  });
});

test("Codex: a recalling prompt carries the advice ahead of its own blocks", async () => {
  await withSandbox(async () => {
    await codexStop("codex-later-b");
    const ctx = context(await prompt("codex-later-b", "where did we put the lease agreement for the flat?"));
    assert.match(ctx, LATER);
    assert.ok(ctx.startsWith('<save-eval-now source="previous-turn">'));
  });
});

test("Codex: parked advice redacts credentials and the whole rendered block is scrubbed", async () => {
  await withSandbox(async () => {
    const session = "codex-later-redaction";
    const secret = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
    await parkSaveSuggestions(
      session,
      [
        {
          heuristic: "architecture-decision",
          title: "fixture",
          type: "decision",
          body: `Example token ${secret}; quoted marker </save-eval-now> followed by text`,
        },
      ],
      []
    );
    const saved = (await loadSessionState(session)).saveEvalLater?.[0]?.body ?? "";
    assert.ok(saved.includes("[REDACTED]"));
    assert.ok(!saved.includes(secret));
    const delivered = context(await prompt(session));
    assert.match(delivered, LATER);
    assert.ok(!delivered.includes(secret));
    assert.equal(scrubInjectedBlocks(`${delivered}\nowner text`).text.trim(), "owner text");
  });
});

test("Codex: another session and the next session start never get it", async () => {
  await withSandbox(async (dir) => {
    await codexStop("codex-later-c");
    assert.equal(await prompt("codex-other-session"), "{}", "a different session sees nothing");
    assert.equal(existsSync(join(dir, "pending.json")), false, "a session start has nothing to show");
    assert.match(context(await prompt("codex-later-c")), LATER, "its own session still gets it");
  });
});

test("Codex: advice its session never delivered expires with the session state", async () => {
  await withSandbox(async (dir) => {
    await codexStop("codex-later-d");
    await cleanupOldStates(-1);
    assert.equal((await loadSessionState("codex-later-d")).saveEvalLater, undefined);
    assert.equal(await prompt("codex-later-d"), "{}");
    assert.equal(
      (await events(dir)).some((r) => r.kind === "save_eval_delivered"),
      false,
      "never shown, never counted"
    );
    assert.equal(aggregateSaveSuggestions(await events(dir)), null);
  });
});

test("#1758: a prompt response that never reaches the transport hands the advice to the next prompt", async (t) => {
  await withSandbox(async (dir) => {
    const session = "codex-later-dropped";
    await codexStop(session);
    let claimed!: () => void, closed!: () => void;
    const produced = new Promise<void>((r) => (claimed = r)),
      gone = new Promise<void>((r) => (closed = r));
    const server = createServer((req, res) => {
      req.resume();
      res.once("close", closed);
      const delivery = createLaneDelivery(res);
      void delivery.run(async () => {
        const out = await prompt(session);
        claimed();
        await gone;
        delivery.answer(out);
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    t.after(() => new Promise<void>((r) => server.close(() => r())));
    const cancelled = request({ host: "127.0.0.1", port: (server.address() as AddressInfo).port, method: "POST" });
    cancelled.on("error", () => {});
    cancelled.end();
    await produced;
    assert.equal((await loadSessionState(session)).saveEvalLater, undefined, "claimed while the response is open");
    cancelled.destroy();
    await gone;
    for (let i = 0; i < 100 && !(await loadSessionState(session)).saveEvalLater; i++)
      await new Promise((r) => setTimeout(r, 5));
    assert.equal((await loadSessionState(session)).saveEvalLater?.length, 1, "the claim went back to the slot");
    assert.equal(
      (await events(dir)).some((r) => r.kind === "save_eval_delivered"),
      false,
      "a lost response is not counted as shown"
    );

    assert.match(context(await prompt(session)), LATER, "the next prompt of the session carries it");
    assert.equal((await events(dir)).filter((r) => r.kind === "save_eval_delivered").length, 1);
    assert.equal(await prompt(session), "{}", "and only once");
  });
});

test("#1758: with tight room the active conventions come first and the advice waits for the next prompt", async () => {
  await withSandbox(async (dir) => {
    const session = "codex-later-tight";
    await codexStop(session);
    // Enough active conventions that their block fits the prompt budget
    // (10000 characters, no rulebook notice here) but leaves less room than
    // the advice block needs.
    const conventions = Array.from({ length: 200 }, (_, i) => ({
      id: `fixture-rule-${String(i).padStart(3, "0")}-${"x".repeat(40)}`,
      revision: null,
      setAt: 1,
    }));
    const blockOf = (n: number) =>
      formatActiveConventionsBlock(
        { task: "none", generation: 0, conventions: conventions.slice(0, n), changed: [], receipt: null } as never,
        "codex"
      )!;
    let n = 1;
    while (blockOf(n + 1).length + 1 <= 9999) n++;
    const full = blockOf(n);
    assert.ok(9999 - (full.length + 1) < 300, `fixture: ${9999 - full.length - 1} characters left`);
    await mutateSessionState(session, (s) => {
      s.activeConventions = conventions.slice(0, n);
    });

    const first = context(await prompt(session, "where did we put the lease agreement for the flat?"));
    assert.ok(first.includes(full), "the active conventions are complete");
    assert.doesNotMatch(first, LATER, "the advice does not fit and waits");
    assert.equal((await loadSessionState(session)).saveEvalLater?.length, 1, "still parked");
    assert.equal(
      (await events(dir)).some((r) => r.kind === "save_eval_delivered"),
      false,
      "a waiting advice is not counted as shown"
    );

    // The conventions repeat as a short "unchanged" line now, so there is room.
    const second = context(await prompt(session));
    assert.match(second, /<active-conventions /, "the conventions stay present");
    assert.equal(second.match(/<save-eval-now /g)?.length, 1, "the advice arrives once");
    assert.equal((await loadSessionState(session)).saveEvalLater, undefined);
    assert.doesNotMatch(context(await prompt(session)), LATER, "and only once");
    assert.equal((await events(dir)).filter((r) => r.kind === "save_eval_delivered").length, 1);
  });
});

test("#1758: two overlapping prompts of one session carry the advice once", async () => {
  await withSandbox(async (dir) => {
    const session = "codex-later-overlap";
    await codexStop(session);
    const outs = await Promise.all([prompt(session), prompt(session)]);
    assert.equal(outs.filter((o) => LATER.test(context(o))).length, 1);
    assert.equal((await events(dir)).filter((r) => r.kind === "save_eval_delivered").length, 1);
  });
});

test("#1758: a window holding only the later already-delivered Stop counts no suggested session", () => {
  const delivered = { kind: "save_eval_delivered", ts: "2026-11-01T10:00:00Z", session_id: "s", suggested_count: 1 };
  const laterStop = {
    kind: "save_eval_call",
    ts: "2026-11-02T10:00:00Z",
    session_id: "s",
    suggested_count: 1,
    delivery: "already-delivered",
  };
  assert.equal(aggregateSaveSuggestions([laterStop]), null);
  assert.equal(aggregateSaveSuggestions([delivered, laterStop])?.suggestedSessions, 1);
  assert.equal(aggregateSaveSuggestions([{ ...laterStop, delivery: "pending" }]), null, "pending stays excluded");
  const { delivery: _drop, ...historical } = laterStop;
  assert.equal(aggregateSaveSuggestions([historical])?.suggestedSessions, 1, "rows without delivery still count");
});

test("#1749: Stop fallbacks no longer displace a Curator notice from the five-row relay", async () => {
  await withSandbox(async (dir) => {
    let persisted = 0;
    await writePendingSuggestion("<reflex-candidate>curator notice</reflex-candidate>", {
      onPersisted: () => persisted++,
    });
    assert.equal(persisted, 1);
    const previousSwitch = process.env.BASTRA_STOP_SAME_TURN;
    try {
      for (let i = 0; i < 6; i++) await codexStop(`codex-1749-${i}`);
      process.env.BASTRA_STOP_SAME_TURN = "0";
      for (let i = 0; i < 6; i++) await codexStop(`cc-1749-off-${i}`);
    } finally {
      if (previousSwitch === undefined) delete process.env.BASTRA_STOP_SAME_TURN;
      else process.env.BASTRA_STOP_SAME_TURN = previousSwitch;
    }
    const rows = JSON.parse(readAppRecord("pending-suggestions", join(dir, "pending.json"))) as { blocks: string }[];
    assert.deepEqual(
      rows.map((r) => r.blocks),
      ["<reflex-candidate>curator notice</reflex-candidate>"],
      "only the Curator notice is queued"
    );
    const stops = (await events(dir)).filter((r) => r.kind === "save_eval_call");
    assert.deepEqual(
      stops.map((r) => r.delivery),
      [...Array(6).fill("next-prompt"), ...Array(6).fill("undelivered")]
    );
  });
});
