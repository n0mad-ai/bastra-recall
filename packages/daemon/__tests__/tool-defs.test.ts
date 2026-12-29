/**
 * Tests for ALL_TOOL_DEFS — the single source of truth the daemon serves at
 * GET /tools and the forwarder falls back to (#132). The core guarantee: the
 * schema clients are told declares `body` as a required string for save_memory,
 * so a forwarder/daemon can never disagree about it.
 *
 * Runner: tsx --test __tests__/tool-defs.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRecallArgs } from "../src/recall-args.js";
import { taskTools } from "../src/task-transport.js";
import {
  ALL_TOOL_DEFS,
  filterToolDefsForSurface,
  isToolAllowed,
  servedToolDefs,
  toolSurfaceDenial,
  toolSurfaceFrom,
} from "../src/tool-defs.js";

interface ToolDef {
  name: string;
  description: string;
  inputSchema: { properties?: Record<string, { type?: string }>; required?: string[] };
}

function tool(name: string): ToolDef {
  const t = (ALL_TOOL_DEFS as ToolDef[]).find((d) => d.name === name);
  assert.ok(t, `ALL_TOOL_DEFS must contain ${name}`);
  return t;
}

test("ALL_TOOL_DEFS contains the core memory tools", () => {
  const names = (ALL_TOOL_DEFS as ToolDef[]).map((d) => d.name);
  for (const n of ["recall", "load_memory", "save_memory"]) {
    assert.ok(names.includes(n), `expected tool ${n}`);
  }
});

test("save_memory declares body as a required string (#132 guarantee)", () => {
  const save = tool("save_memory");
  assert.equal(save.inputSchema.properties?.body?.type, "string", "body must be a string property");
  assert.ok(
    save.inputSchema.required?.includes("body"),
    "body must be in the required list — this is exactly the field that arrived undefined in #132"
  );
});

test("save_memory declares valence + reflex params as optional (#217)", () => {
  const save = tool("save_memory");
  assert.equal(save.inputSchema.properties?.salience?.type, "number");
  assert.equal(save.inputSchema.properties?.emotion?.type, "string");
  assert.equal(save.inputSchema.properties?.recall_mode?.type, "string");
  for (const field of ["salience", "emotion", "recall_mode"]) {
    assert.ok(
      !save.inputSchema.required?.includes(field),
      `${field} must stay optional — valence is capture-rule-driven, never mandatory`
    );
  }
});

test("every tool def has a name and an object inputSchema", () => {
  for (const d of ALL_TOOL_DEFS as ToolDef[]) {
    assert.equal(typeof d.name, "string");
    assert.ok(d.name.length > 0);
    assert.equal(typeof d.inputSchema, "object");
  }
});

test("tool names are unique (no accidental double-registration)", () => {
  const names = (ALL_TOOL_DEFS as ToolDef[]).map((d) => d.name);
  assert.equal(names.length, new Set(names).size, "duplicate tool name in ALL_TOOL_DEFS");
});

// ─── #481: the per-client tool surface ───────────────────────────────

const FULL_ONLY_TOOLS = ["archive_memory", "move_document", "recategorize_document"];

test("the search surface lists exactly the read tools", () => {
  const names = filterToolDefsForSurface(ALL_TOOL_DEFS as ToolDef[], "search").map((d) => d.name);
  assert.deepEqual(
    [...names].sort(),
    [
      "find_affected_files",
      "find_code",
      "find_document",
      "list_rules",
      "load_memory",
      "read_document",
      "recall",
      "rulebook_check",
    ],
    // #576: find_code reads a code index and writes nothing — it belongs with
    // the read tools, not behind the full surface.
    "search is read-only: recall, load_memory, find_document, read_document, " + "find_code, find_affected_files"
  );
  for (const t of [...FULL_ONLY_TOOLS, "save_memory", "restore_memory"]) {
    assert.equal(isToolAllowed(t, "search"), false, `${t} must not be reachable on search`);
  }
});

test("the write surface adds save, restore and draft review tools", () => {
  const names = filterToolDefsForSurface(ALL_TOOL_DEFS as ToolDef[], "write").map((d) => d.name);
  assert.deepEqual(
    [...names].sort(),
    [
      "edit_memory",
      "find_affected_files",
      "find_code",
      "find_document",
      "list_rules",
      "rulebook_check",
      "load_memory",
      "read_document",
      "recall",
      "restore_memory",
      "review_draft",
      "review_save_suggestion",
      "onboarding_answer",
      "save_document",
      "save_memory",
      "save_product_doc",
      "validate_artifact",
      ...taskTools.map((tool) => tool.name),
    ].sort(),
    // #519: edit_memory joined the save tools. It changes one memory in place
    // and moves nothing, so it is not lifecycle — and leaving it out of the
    // surface a fresh install gets would push agents back to editing vault
    // files by hand, which is the hole it closes.
    "write is search + save, restore, draft review and local task tools"
  );
  assert.equal(isToolAllowed("restore_memory", "write"), true);
  for (const t of FULL_ONLY_TOOLS) {
    assert.equal(isToolAllowed(t, "write"), false, `${t} is full-only — it reshapes the vault`);
  }
});

test("the full surface is today's behaviour: every tool, unfiltered", () => {
  const all = (ALL_TOOL_DEFS as ToolDef[]).map((d) => d.name).sort();
  const full = filterToolDefsForSurface(ALL_TOOL_DEFS as ToolDef[], "full")
    .map((d) => d.name)
    .sort();
  assert.deepEqual(full, all);
  for (const t of all) assert.equal(isToolAllowed(t, "full"), true);
});

test("an unset or unknown surface falls back to full (no silent narrowing)", () => {
  for (const raw of [undefined, "", "  ", "nonsense"]) {
    assert.equal(toolSurfaceFrom(raw), "full", `${JSON.stringify(raw)} must resolve to full`);
  }
  assert.equal(toolSurfaceFrom("Search"), "search");
  assert.equal(toolSurfaceFrom(" write "), "write");
});

test("the refusal names the surface and how to widen it", () => {
  const msg = toolSurfaceDenial("archive_memory", "write");
  assert.match(msg, /archive_memory/);
  assert.match(msg, /"write"/, "the agent must be able to name the active surface to the user");
  assert.match(msg, /BASTRA_TOOL_SURFACE/, "and how to widen it");
});

test("#1238: a task tool denied by the preview switch says how to opt in, not to widen the surface", async () => {
  const { toolSurfaceDenial } = await import("../src/tool-defs.js");
  const prev = process.env.BASTRA_TASKS;
  process.env.BASTRA_TASKS = "0";
  try {
    const text = toolSurfaceDenial("task_list", "full");
    assert.match(text, /BASTRA_TASKS=1/);
    assert.doesNotMatch(text, /BASTRA_TOOL_SURFACE/);
    assert.match(toolSurfaceDenial("save_memory", "search"), /BASTRA_TOOL_SURFACE/);
  } finally {
    if (prev === undefined) delete process.env.BASTRA_TASKS;
    else process.env.BASTRA_TASKS = prev;
  }
});

test("#1458: the served list carries the document write tools only when the switch is on", () => {
  const writeTools = ["save_document", "recategorize_document", "move_document"];
  const off = servedToolDefs(false).map((d) => d.name);
  for (const n of writeTools) assert.ok(!off.includes(n), `${n} served although document write is off`);
  assert.equal(off.length, ALL_TOOL_DEFS.length - writeTools.length, "only the document write tools drop out");
  assert.deepEqual(
    servedToolDefs(true).map((d) => d.name),
    ALL_TOOL_DEFS.map((d) => d.name)
  );
});

test("#1456: recall says weak_result is hybrid-only and that this tool applies no evidence gate", () => {
  const description = (ALL_TOOL_DEFS as { name: string; description: string }[]).find(
    (d) => d.name === "recall"
  )!.description;
  assert.match(description, /`weak_result` \(like the bands\) only exists on that hybrid path/);
  assert.match(description, /without an embedding model \(`score_kind: "bm25"`\) it never appears/);
  assert.match(description, /This tool applies no evidence gate/);
  assert.match(description, /The evidence gate only filters what the hooks inject/);
});

test("#1802: recall's schema and its validator agree on query OR queries", () => {
  const required = tool("recall").inputSchema.required ?? [];
  assert.ok(!required.includes("query"), "requiring query forces a batch call to send both fields");
  assert.ok(!required.includes("queries"));

  assert.deepEqual(parseRecallArgs({ queries: ["a", "b"] }).queries, ["a", "b"]);
  assert.equal(parseRecallArgs({ query: "a" }).query, "a");
  assert.throws(
    () => parseRecallArgs({ query: "a", queries: ["a", "b"] }),
    /not both: for several search questions send only `queries` and omit `query`/
  );
  assert.throws(() => parseRecallArgs({}), /query or queries required/);
});

test("rulebook_check describes the substantive reason required for correspondence exceptions", () => {
  assert.match(tool("rulebook_check").description, /10\+ substantive characters/);
});

test("save_memory keeps the stable-preference exception for sensitive personal data", () => {
  assert.match(tool("save_memory").description, /sensitive personal data unless it is a stable preference/i);
});

test("#1826/#1833: save_memory guidance matches the replies and keeps the workflow conventions", () => {
  const save = tool("save_memory") as ToolDef & {
    inputSchema: { properties: Record<string, { description?: string }> };
  };
  assert.doesNotMatch(save.description, /only for a full rewrite/);
  assert.match(save.description, /overwrite=true replaces it whole, also to move it/);
  assert.match(save.description, /the overwrite the reply names/);
  assert.match(save.inputSchema.properties.conflict_with!.description!, /resolve with an overwrite=true save/);
  assert.match(save.description, /confirmed workflow → workflow/);
  assert.match(save.description, /third occurrence without one, create it/);
});
