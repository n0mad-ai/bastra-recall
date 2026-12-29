/**
 * #1334 — direct MCP readers (recall, load_memory) apply the CURRENT source
 * visibility, not the indexed one. The index is left stale on purpose (no
 * watcher), the file on disk changes underneath it. Invented fixtures only.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Vault, SearchIndex, memoryRevision } from "@bastra-recall/core";
import { Telemetry } from "../src/telemetry.js";
import { recallHandler, loadMemoryHandler, type ToolDeps } from "../src/tool-handlers.js";
import { TRUSTED_LOCAL_APP } from "../src/private-access.js";
import { readConventionSource } from "../src/convention-source.js";
import { requireActionRules, resetRulebookContext } from "../src/rulebook-check.js";
import { rulebookReceiptScope, writeCheckState } from "../src/rulebook-round-state.js";
import {
  bookPendingMustLoad,
  getLoadedMarkerMtime,
  loadSessionState,
  mutateSessionState,
} from "../src/session-state.js";
import { kernelWorker } from "../src/hook-surface.js";

const ID = "stale-visibility-fixture";
const memory = (extra = "", body = "Invented fixture body about lantern quarry routes.") =>
  [
    "---",
    `id: ${ID}`,
    "title: lantern quarry routes",
    "type: lesson",
    "summary: lantern quarry routes summary",
    "topic_path:",
    "  - fixture",
    "tags:",
    "  - fixture",
    "scope: fixture",
    ...(extra ? [extra] : []),
    "recall_when:",
    "  - lantern quarry routes",
    "created: 2026-11-01T00:00:00.000Z",
    "updated: 2026-11-01T00:00:00.000Z",
    "---",
    "",
    body,
    "",
  ].join("\n");

async function staleDeps(raw = memory()) {
  const dir = await mkdtemp(join(tmpdir(), "bastra-1334-"));
  const file = join(dir, `${ID}.md`);
  await writeFile(file, raw, "utf8");
  const vault = new Vault(dir);
  await vault.init(); // no startWatching(): the index stays as indexed
  const search = new SearchIndex(vault);
  search.start();
  const deps: ToolDeps = { vault, search, telemetry: new Telemetry(), vaultPath: dir };
  return {
    deps,
    file,
    close: async () => {
      search.stop();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

test("a current source still matches an indexed memory whose date came from the file mtime", async () => {
  const raw = memory().replace(/^updated:.*\n/m, "");
  const { deps, close } = await staleDeps(raw);
  try {
    const indexed = deps.vault.get(ID);
    assert.ok(indexed?.damaged?.some((field) => field.field === "updated"));
    const source = await readConventionSource(indexed);
    assert.equal(source.revision, indexed?.revision);
    assert.equal(source.matchesIndex, true);
  } finally {
    await close();
  }
});

const hidden = async (deps: ToolDeps) => {
  await assert.rejects(loadMemoryHandler(deps, { id: ID }), /memory not found/);
  const res = await recallHandler(deps, { query: "lantern quarry routes" });
  assert.equal(
    res.hits.some((h) => (h as { id: string }).id === ID),
    false,
    "recall must not project the stale public hit"
  );
};

test("#1334: public in the index, private on disk -> hidden from untrusted recall and load_memory", async () => {
  const { deps, file, close } = await staleDeps();
  try {
    assert.equal((await loadMemoryHandler(deps, { id: ID })).id, ID, "public memory still loads");
    await writeFile(file, memory("sensitivity: private"), "utf8");
    await hidden(deps);
    assert.equal(
      (await loadMemoryHandler(deps, { id: ID }, TRUSTED_LOCAL_APP)).id,
      ID,
      "trusted local access unchanged"
    );
  } finally {
    await close();
  }
});

test("#1334: a missing source fails closed for untrusted callers", async () => {
  const { deps, file, close } = await staleDeps();
  try {
    await unlink(file);
    await hidden(deps);
  } finally {
    await close();
  }
});

test("#1334: an unparseable source fails closed for untrusted callers", async () => {
  const { deps, file, close } = await staleDeps();
  try {
    await writeFile(file, "---\nid: [unterminated\nsensitivity: private\n---\nbody\n", "utf8");
    await hidden(deps);
  } finally {
    await close();
  }
});

test("#1334: a changed source never pairs its revision with the stale indexed body", async () => {
  const { deps, file, close } = await staleDeps();
  try {
    const indexed = memoryRevision(memory());
    const changed = memory("", "Invented fixture body, rewritten on disk.");
    await writeFile(file, changed, "utf8");
    const res = await loadMemoryHandler(deps, { id: ID });
    assert.match(res.body, /lantern quarry routes/, "the indexed body is what was delivered");
    assert.notEqual(
      res.revision,
      memoryRevision(changed),
      "the disk revision belongs to a body that was not delivered"
    );
    assert.equal(res.revision, indexed);
  } finally {
    await close();
  }
});

test("#1697: a validated source from before reset cannot check or activate a rule in the new context", async (t) => {
  const { deps, close } = await staleDeps(memory("rulebook: on-demand\napplies_when: During fixture work"));
  const sid = "rule-load-reset-fixture";
  const previousStateDir = process.env.BASTRA_HOOK_STATE_DIR;
  process.env.BASTRA_HOOK_STATE_DIR = join(deps.vaultPath, "hook-state");
  try {
    await resetRulebookContext(sid);
    const before = rulebookReceiptScope(await loadSessionState(sid));
    assert.ok(before);
    let reset: Promise<void> | undefined;
    t.mock.method(deps.telemetry, "recordLoadedMemory", () => {
      reset = resetRulebookContext(sid);
    });
    const result = await loadMemoryHandler(deps, { id: ID, session_id: sid, verbosity: "full" });
    assert.equal(result.frontmatter.rulebook, "on-demand");
    await reset;
    const after = await loadSessionState(sid);
    const scope = rulebookReceiptScope(after);
    assert.ok(scope);
    assert.notEqual(scope.context, before.context);
    assert.deepEqual(scope.actors, []);
    assert.equal(after.loadedConventions, undefined);
  } finally {
    if (previousStateDir === undefined) delete process.env.BASTRA_HOOK_STATE_DIR;
    else process.env.BASTRA_HOOK_STATE_DIR = previousStateDir;
    await close();
  }
});

/** A rule fixture whose load a session `sid` still owes, with its own hook state. */
async function owedRule(sid: string, run: (deps: ToolDeps, file: string) => Promise<void>) {
  const { deps, file, close } = await staleDeps(memory("rulebook: on-demand\napplies_when: During fixture work"));
  const previousStateDir = process.env.BASTRA_HOOK_STATE_DIR;
  process.env.BASTRA_HOOK_STATE_DIR = join(deps.vaultPath, "hook-state");
  try {
    await resetRulebookContext(sid);
    await mutateSessionState(sid, (s) => bookPendingMustLoad(s, [ID], "prompt"));
    await requireActionRules({ session_id: sid, bastra_client: "claude-code" }, [
      { id: ID, revision: deps.vault.get(ID)!.revision! },
    ]);
    await setCatalog(sid, "catalog-before");
    await run(deps, file);
  } finally {
    if (previousStateDir === undefined) delete process.env.BASTRA_HOOK_STATE_DIR;
    else process.env.BASTRA_HOOK_STATE_DIR = previousStateDir;
    await close();
  }
}
const setCatalog = (sid: string, catalog: string) =>
  mutateSessionState(sid, (s) => writeCheckState(s, { ...rulebookReceiptScope(s)!, catalog }));
const mainActor = async (sid: string) =>
  rulebookReceiptScope(await loadSessionState(sid))!.actors.find((a) => a.key === "main")!;

test("#1754: another rule changing during a load leaves the load valid, but no check of the new catalog", async (t) => {
  const sid = "load-during-foreign-change";
  await owedRule(sid, async (deps) => {
    let changed: Promise<unknown> | undefined;
    t.mock.method(deps.telemetry, "recordLoadedMemory", () => {
      changed = setCatalog(sid, "catalog-after");
    });
    await loadMemoryHandler(deps, { id: ID, session_id: sid });
    await changed;
    const state = await loadSessionState(sid);
    assert.equal(state.pendingMustLoad, undefined, "the must-load is answered");
    assert.deepEqual(
      state.activeConventions?.map((c) => [c.id, c.revision]),
      [[ID, deps.vault.get(ID)!.revision]]
    );
    const actor = await mainActor(sid);
    assert.deepEqual(actor.required, [], "the action obligation is answered");
    assert.deepEqual(
      actor.loaded.map((r) => r.id),
      [ID]
    );
    assert.equal(actor.checked, false, "the changed catalog still needs its own check");
    assert.equal(actor.checkedCatalog, undefined);
  });
});

test("#1754: the loaded rule itself changing during the load still leaves every obligation open", async (t) => {
  const sid = "load-during-own-change";
  await owedRule(sid, async (deps) => {
    const indexed = deps.search.loadFull(ID)!;
    t.mock.method(deps.telemetry, "recordLoadedMemory", () => {
      t.mock.method(deps.search, "loadFull", () => ({ ...indexed, revision: "sha256:newer" }));
    });
    await loadMemoryHandler(deps, { id: ID, session_id: sid });
    const state = await loadSessionState(sid);
    assert.deepEqual(
      state.pendingMustLoad?.map((e) => e.id),
      [ID]
    );
    assert.equal(state.activeConventions, undefined);
    assert.equal((await mainActor(sid)).required.length, 1);
  });
});

test("#1754: a source newer than the index answers the must-load, but activates and proves nothing", async () => {
  const sid = "load-newer-than-index";
  await owedRule(sid, async (deps, file) => {
    await writeFile(
      file,
      memory("rulebook: on-demand\napplies_when: During fixture work", "Rewritten on disk."),
      "utf8"
    );
    await loadMemoryHandler(deps, { id: ID, session_id: sid });
    const state = await loadSessionState(sid);
    assert.equal(state.pendingMustLoad, undefined);
    assert.equal(state.activeConventions, undefined);
    const actor = await mainActor(sid);
    assert.deepEqual(actor.loaded, []);
    assert.equal(actor.required.length, 1);
  });
});

test("#1822: load_memory by a subagent renews hints for that subagent only", async () => {
  const sid = "load-by-worker";
  await owedRule(sid, async (deps) => {
    const marker = (agent_id?: string) =>
      getLoadedMarkerMtime(ID, { sessionId: sid, agent: kernelWorker({ agent_id }) });
    const written = async (read: () => Promise<number | null>) => {
      for (let i = 0; i < 100 && (await read()) === null; i++) await new Promise((r) => setTimeout(r, 5));
      return read();
    };
    await loadMemoryHandler(deps, { id: ID, session_id: sid, agent_id: "worker" });
    assert.ok((await written(() => marker("worker"))) !== null);
    assert.equal(await marker(), null, "the main agent did not read it");
    assert.equal(await marker("peer"), null);
    await loadMemoryHandler(deps, { id: ID });
    assert.ok((await written(() => marker("peer"))) !== null, "an unattributed load counts for everyone, as before");
  });
});
