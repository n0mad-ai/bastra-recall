/**
 * #1805: a valid rulebook_check unlocks the rest of the round even after the
 * agent changed the working directory mid-round, a rule of another project
 * can be declared, and the Stop boundary asks nothing after a valid check.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseMemory } from "@bastra-recall/core";
import { runGateLane } from "../src/gate-lane.js";
import { beginRulebookRound, catalogFor, rulebookBoundary, rulebookCheckHandler } from "../src/rulebook-check.js";
import { cachedRulebookCatalog, type RulebookCatalogMode } from "../src/rulebook-catalog.js";
import { warmSessionState, type ActiveConvention } from "../src/session-state.js";

const rule = (id: string, scope: string) =>
  parseMemory(
    `---\nid: ${id}\ntitle: Invented\nsummary: Invented summary\ntype: workflow\nscope: ${scope}\nrulebook: on-demand\napplies_when: Invented situation\nwrite_origin: user-directed\ntags: [fixture]\ntopic_path: [fixture]\nrecall_when: [fixture]\n---\nInvented body`,
    `/unreadable/${id}`,
    0
  );
const memories = [
  rule("invented-global-rule", "all-projects"),
  rule("invented-alpha-rule", "alpha"),
  rule("invented-beta-rule", "beta"),
];
const vault = { list: () => memories, get: (id: string) => memories.find((m) => m.fm.id === id) };
const kernel = (active: readonly ActiveConvention[], project: string | null, mode?: RulebookCatalogMode) =>
  cachedRulebookCatalog(vault, { active, project, mode });

let root: string, alpha: string, beta: string;
before(async () => {
  root = await mkdtemp(join(tmpdir(), "rulebook-1805-"));
  process.env.BASTRA_HOOK_STATE_DIR = join(root, "state");
  process.env.BASTRA_TELEMETRY = "off";
  alpha = join(root, "alpha");
  beta = join(root, "beta");
  for (const repo of [alpha, beta]) await mkdir(join(repo, ".git"), { recursive: true });
  // As at daemon start: the first database open is not charged to the 150 ms catalog budget.
  await warmSessionState();
});
after(() => rm(root, { recursive: true, force: true }));

const payload = (session_id: string, cwd: string) => ({
  session_id,
  bastra_client: "claude-code",
  hook_event_name: "PreToolUse",
  tool_name: "Write",
  tool_input: {},
  cwd,
});
const prompt = async (sid: string, cwd: string) =>
  beginRulebookRound(payload(sid, cwd), await catalogFor(payload(sid, cwd), kernel, "cwd"));
const gateDenies = async (sid: string, cwd: string) =>
  JSON.parse(await runGateLane(payload(sid, cwd), { reflexPool: () => [], kernel })).hookSpecificOutput
    ?.permissionDecision === "deny";
const check = (sid: string, args: Record<string, unknown>) =>
  rulebookCheckHandler({ vault } as never, { ...args, session_id: sid }, { sessionId: sid, project: null }) as Promise<
    Record<string, unknown>
  >;

test("1+2: after a cd mid-round, the first write after a check with IDs passes", async () => {
  for (const [sid, args] of [
    ["ids", { applicable: ["invented-global-rule"] }],
    ["task", { applicable: ["invented-global-rule"], task: "draft-for-review" }],
  ] as const) {
    await prompt(sid, alpha);
    assert.equal((await check(sid, args)).ok, true, sid);
    assert.equal(await gateDenies(sid, beta), false, `${sid}: first write in the other directory`);
    assert.equal(await gateDenies(sid, beta), false, `${sid}: and the rest of the round`);
  }
});

test("3: a current rule of another project counts as declared and unlocks", async () => {
  const sid = "foreign";
  await prompt(sid, alpha);
  const result = await check(sid, { applicable: ["invented-beta-rule", "invented-global-rule"] });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(result.other_project_ids, ["invented-beta-rule"]);
  assert.equal(await gateDenies(sid, beta), false);
});

test("3: an unknown ID is named, but the valid declarations still unlock the gate", async () => {
  const sid = "unknown";
  await prompt(sid, alpha);
  const result = await check(sid, { applicable: ["invented-missing-rule", "invented-global-rule"] });
  assert.equal(result.ok, false);
  assert.deepEqual(result.unknown_ids, [{ id: "invented-missing-rule", cause: "not-in-rulebook" }]);
  assert.equal(await gateDenies(sid, beta), false);
});

test("4: no Stop reminder after a valid check, also after a cd", async () => {
  const sid = "stop";
  await prompt(sid, alpha);
  assert.equal((await check(sid, { applicable: ["invented-global-rule"] })).ok, true);
  const p = { ...payload(sid, beta), hook_event_name: "Stop" };
  assert.equal(await rulebookBoundary(p, await catalogFor(p, kernel), "stop", { stopTurns: [] }), "{}");
});

test("the next prompt takes the new directory's project", async () => {
  const sid = "next-round";
  await prompt(sid, alpha);
  await check(sid, { applicable: [] });
  await prompt(sid, beta);
  const result = await check(sid, { applicable: ["invented-beta-rule"] });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.other_project_ids, undefined, "beta's rule is in the round's own catalog now");
});
