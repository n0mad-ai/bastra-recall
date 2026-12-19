/**
 * #1468/P259 (owner decision 24.11.2026): an overdue, unanswered task or
 * reminder is presented at every session start until the user reacts. The
 * notification cap (max_attempts) no longer applies to the session channel;
 * every other channel keeps it.
 */
import "./tasks-opt-in.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mintTaskCredential, authenticateTask } from "../src/task-auth.js";
import { callTaskCrud } from "../src/task-service.js";
import { readTaskStore } from "../src/task-store.js";
import { reconcileTaskTime } from "../src/task-events.js";
import { taskDueInput, taskDueProjection, taskDueText, recordTaskDelivery } from "../src/task-outbox.js";
import { overdueOverflowText } from "../src/task-card-text.js";

test("an unanswered overdue item outlives the delivery cap at session start only", async () => {
  const root = await mkdtemp(join(tmpdir(), "task-session-overdue-"));
  const ctx = { path: join(root, "tasks.json"), authPath: join(root, "auth.json"), now: () => 3000 };
  const owner = await mintTaskCredential(ctx.authPath, { actor_id: "owner", domains: ["personal"], role: "owner" });
  await callTaskCrud(ctx, `Bearer ${owner.token}`, "task_create", {
    idempotency_key: "overdue",
    original_request: "Remind me of the invented appointment",
    goal: "Invented appointment",
    resolution_condition: "User reacts",
    schedule: { kind: "instant", at: 2000 },
    timezone: "Europe/Berlin",
    scope: { kind: "personal", name: "fixture" },
    owner_domains: ["personal"],
    arm: true,
    notification_policy: { muted: false, retry_interval_ms: 60000, max_attempts: 2 },
  });
  await reconcileTaskTime(ctx);
  const agent = await mintTaskCredential(ctx.authPath, { actor_id: "agent", domains: ["personal"], role: "agent" });
  const principal = await authenticateTask(`Bearer ${agent.token}`, ctx.authPath);
  const due = async (channel: "session" | "prompt" | "mcp", now: number, max_bytes = 2048) =>
    taskDueProjection(
      await readTaskStore(ctx.path),
      principal,
      taskDueInput.parse({ session: "s", channel, max_bytes }),
      now,
      true
    );

  assert.equal((await due("session", 2000)).cards[0]?.state, undefined, "exactly due is not yet overdue");
  assert.equal((await due("prompt", 3000)).cards[0]?.state, undefined, "only session starts mark overdue reminders");
  const compact = (await due("session", 3000, 760)).cards[0];
  assert.equal(compact?.compact, true);
  assert.equal(compact?.state, "overdue");
  assert.match(String(compact?.decision_hint), /Overdue.*please decide/);

  const crowded = await readTaskStore(ctx.path);
  const existingTask = crowded.tasks[0];
  const existingOccurrence = crowded.occurrences[0];
  for (let i = 1; i <= 4; i++) {
    const id = `fixture-${i}`;
    crowded.tasks.push({ ...existingTask, id });
    crowded.occurrences.push({ ...existingOccurrence, id, task_id: id });
  }
  const capped = taskDueProjection(
    crowded,
    principal,
    taskDueInput.parse({ session: "s", channel: "session", max_bytes: 8192 }),
    3000,
    true,
    "de"
  );
  assert.equal(capped.cards.length, 3);
  assert.equal(capped.overflow, 2);
  assert.match(taskDueText(capped, "de"), /2 weitere Erinnerungen sind überfällig\./);
  // #1755: only reminders (action level "notify") are marked overdue, so the
  // line counts those and not an omitted task of another kind.
  crowded.tasks[3].action_level = "prepare";
  const mixedKinds = taskDueProjection(
    crowded,
    principal,
    taskDueInput.parse({ session: "s", channel: "session", max_bytes: 8192 }),
    3000,
    true
  );
  assert.equal(mixedKinds.overflow, 2);
  assert.equal(mixedKinds.overdue_overflow, 1);
  assert.match(taskDueText(mixedKinds), /One more reminder is overdue\./);
  crowded.tasks[3].action_level = existingTask.action_level;
  const tooSmall = taskDueProjection(
    crowded,
    principal,
    taskDueInput.parse({ session: "s", channel: "session", max_bytes: 720 }),
    3000,
    true
  );
  assert.equal(tooSmall.overflow, 5 - tooSmall.occurrenceIds.length);
  assert.match(taskDueText(tooSmall), new RegExp(`${tooSmall.overflow} more reminders are overdue`));

  // Two session starts deliver it and use up the cap of two attempts.
  let now = 3000;
  for (let i = 0; i < 2; i++) {
    const shown = await due("session", now);
    assert.equal(shown.cards.length, 1, `session start ${i + 1}`);
    assert.equal(shown.cards[0].state, "overdue");
    assert.match(String(shown.cards[0].decision_hint), /Overdue.*please decide/);
    assert.deepEqual(shown.cards[0].controls, ["acknowledge", "snooze", "resolve", "cancel"]);
    await recordTaskDelivery(ctx.path, principal, shown.client, shown.occurrenceIds, now, "s", "session");
    now += 1;
  }
  now += 2 * 60 * 60 * 1000;
  assert.equal((await due("prompt", now)).cards.length, 0, "other channels keep the cap");
  assert.equal((await due("mcp", now)).cards.length, 0, "other channels keep the cap");
  const next = await due("session", now);
  assert.equal(next.cards.length, 1, "the next session start still presents it");
  await callTaskCrud(ctx, `Bearer ${owner.token}`, "task_acknowledge", {
    id: next.cards[0].task_id,
    expected_revision: next.cards[0].expected_revision,
    occurrence_id: next.cards[0].occurrence_id,
  });
  assert.equal((await due("session", now)).cards.length, 0, "an acknowledged item is omitted");
});

async function crowdedFixture() {
  const root = await mkdtemp(join(tmpdir(), "task-session-overflow-"));
  const ctx = { path: join(root, "tasks.json"), authPath: join(root, "auth.json"), now: () => 3000 };
  const owner = await mintTaskCredential(ctx.authPath, { actor_id: "owner", domains: ["personal"], role: "owner" });
  await callTaskCrud(ctx, `Bearer ${owner.token}`, "task_create", {
    idempotency_key: "overflow",
    original_request: "Remind me of the invented appointment",
    goal: "Invented appointment",
    resolution_condition: "User reacts",
    schedule: { kind: "instant", at: 2000 },
    timezone: "Europe/Berlin",
    scope: { kind: "personal", name: "fixture" },
    owner_domains: ["personal"],
    arm: true,
    notification_policy: { muted: false, retry_interval_ms: 60000, max_attempts: 2 },
  });
  await reconcileTaskTime(ctx);
  const agent = await mintTaskCredential(ctx.authPath, { actor_id: "agent", domains: ["personal"], role: "agent" });
  const principal = await authenticateTask(`Bearer ${agent.token}`, ctx.authPath);
  const base = await readTaskStore(ctx.path);
  const [task] = base.tasks;
  const [occurrence] = base.occurrences;
  /** Five notifications; `dueAt(i)` sets each due time (3000 is the projection clock). */
  const store = (filler: number, dueAt: (i: number) => number, count = 5) => {
    const crowded = structuredClone(base);
    crowded.tasks = [];
    crowded.occurrences = [];
    for (let i = 1; i <= count; i++) {
      const id = `fixture-${i}`;
      crowded.tasks.push({ ...task, id, original_request: `${task.original_request} ${"x".repeat(filler)}` });
      crowded.occurrences.push({ ...occurrence, id, task_id: id, due_at: dueAt(i) });
    }
    return crowded;
  };
  return { principal, store };
}
const languages = ["en", "de"];
const sessionInput = (max_bytes = 2048) => taskDueInput.parse({ session: "s", channel: "session", max_bytes });

test("#1750: the overdue overflow line fits inside the delivery budget in every language", async () => {
  const { principal, store } = await crowdedFixture();
  const mixes = [() => 2000, (i: number) => (i === 5 ? 2000 : 3000), (i: number) => (i % 2 ? 2000 : 3000)];
  // Card sizes sweep across the budget edge so one run lands just below it.
  let checked = 0;
  for (let filler = 0; filler <= 300; filler++) {
    for (const dueAt of mixes) {
      for (const language of languages) {
        const projection = taskDueProjection(store(filler, dueAt), principal, sessionInput(), 3000, true, language);
        const bytes = Buffer.byteLength(taskDueText(projection, language));
        assert.ok(bytes <= 2048, `${language}, filler ${filler}: ${bytes} bytes`);
        checked += Number(Boolean(projection.overdue_overflow));
      }
    }
  }
  assert.ok(checked > 0, "the sweep produced overdue overflow lines");
});

test("#1759: session start keeps every card that fits when no overdue line is emitted", async () => {
  const { principal, store } = await crowdedFixture();
  for (let filler = 0; filler <= 300; filler++) {
    const exactlyDue = store(filler, () => 3000);
    for (const language of languages) {
      const session = taskDueProjection(exactlyDue, principal, sessionInput(), 3000, true, language);
      const prompt = taskDueProjection(
        exactlyDue,
        principal,
        taskDueInput.parse({ session: "s", channel: "prompt" }),
        3000,
        true,
        language
      );
      assert.equal(session.overdue_overflow, undefined);
      assert.equal(session.cards.length, prompt.cards.length, `${language}, filler ${filler}`);
    }
  }
  // The reported edge: three German cards fill the budget so closely that a
  // reserved overdue line would have pushed the third card out.
  const edge = taskDueProjection(
    store(111, () => 3000),
    principal,
    sessionInput(),
    3000,
    true,
    "de"
  );
  const bytes = Buffer.byteLength(taskDueText(edge, "de"));
  const line = Buffer.byteLength(`\n${overdueOverflowText(5, "de")}`);
  assert.equal(edge.cards.length, 3);
  assert.ok(bytes <= 2048 && bytes + line > 2048, `${bytes} bytes`);
});

test("#1759: the availability placeholder carries no overdue line", async () => {
  const { principal, store } = await crowdedFixture();
  for (const language of languages) {
    const lone = taskDueProjection(
      store(0, () => 2000, 1),
      principal,
      sessionInput(256),
      3000,
      true,
      language
    );
    assert.equal(lone.cards[0]?.kind, "availability");
    assert.equal(lone.overdue_overflow, undefined);
    assert.doesNotMatch(taskDueText(lone, language), /overdue|überfällig/);
  }
});
