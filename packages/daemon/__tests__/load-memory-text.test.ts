/**
 * What an agent receives from `load_memory` on each MCP door — the HTTP MCP
 * route (/api/v1/mcp) and the stdio forwarder (which reaches the daemon over
 * REST) — and what the load books server-side. REST itself stays JSON: the
 * forwarder, the GPT action and the probes parse it.
 *
 * A real daemon HTTP server over a temporary vault; the forwarder runs as its
 * own process against it.
 */
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Vault, SearchIndex, AUTO_RELATED_START, AUTO_RELATED_END } from "@bastra-recall/core";
import { startHttpServer } from "../src/http.js";
import { Telemetry } from "../src/telemetry.js";
import { loadMemoryText, toolResultText } from "../src/load-memory-text.js";

const TOKEN = "test-token-load-memory-text-0123";
process.env.BASTRA_API_TOKEN = TOKEN;

const TRICKY_BODY = [
  "id: not-the-header",
  "title: also not the header",
  "---",
  "revision: sha256:fake",
  "",
  "```yaml",
  "---",
  'key: "value with \\"quotes\\" and \\\\ backslash"',
  "---",
  "```",
  "",
  "Umlaute äöü, Emoji-freie Sonderzeichen: <tag> & \t tab, trailing space   ",
  "",
].join("\n");

function memory(id: string, extra: string[], body: string): string {
  return [
    "---",
    `id: ${id}`,
    `title: Title of ${id}`,
    "type: lesson",
    `summary: Summary of ${id} with 3 words`,
    "topic_path:",
    "  - test",
    "tags:",
    "  - fixture",
    "  - text",
    "scope: load-text",
    "recall_when:",
    `  - when ${id} applies`,
    "related:",
    "  - other-note",
    "created: 2026-01-01",
    "updated: 2026-02-03",
    ...extra,
    "---",
    "",
    body,
  ].join("\n");
}

const FILES: Record<string, string> = {
  plain: memory("plain", [], "A plain body.\n\nSecond paragraph with `code`.\n"),
  rule: memory(
    "rule",
    ["rulebook: on-demand", "applies_when: Before writing invented fixture output", "write_origin: user-directed"],
    "Rule body: always write fixtures by hand.\n"
  ),
  legacy: memory("legacy", ["write_origin: user-directed"], "Use the smaller fixture.\n")
    .replace("type: lesson", "type: workflow")
    .replace("Summary of legacy with 3 words", "When checking fixture parsing"),
  tricky: memory("tricky", [], TRICKY_BODY),
  anchored: memory("anchored", ["verify_cmd: ls"], "The body names no number.\n"),
  related: memory(
    "related",
    [],
    `Stored text.\n\n## Auto-Related ${AUTO_RELATED_START}\n- [[plain]]\n${AUTO_RELATED_END}\n`
  ),
};

type Loaded = Record<string, unknown> & { body: string; frontmatter: Record<string, unknown> };
type LoadEvent = { id: string; delivered_chars?: number; body_chars?: number; presentation?: string };

let ctx: {
  dir: string;
  port: number;
  close: () => Promise<void>;
  events: LoadEvent[];
  http: Client;
  forwarder: Client;
};

before(async () => {
  const dir = await mkdtemp(join(tmpdir(), "bastra-loadtext-"));
  for (const [id, text] of Object.entries(FILES)) await writeFile(join(dir, `${id}.md`), text, "utf8");
  const vault = new Vault(dir);
  await vault.init();
  const search = new SearchIndex(vault);
  search.start();
  const telemetry = new Telemetry();
  const events: LoadEvent[] = [];
  telemetry.logLoadMemory = async (e) => {
    events.push(e as LoadEvent);
  };
  const toolDeps = { vault, search, telemetry, vaultPath: dir };
  const handle = await startHttpServer({
    port: 0,
    vault,
    search,
    telemetry,
    version: "test-version",
    toolDeps,
    documentWriteEnabled: false,
    onActivity: () => {},
    embedding: { on: false, providerId: null, source: "none" },
    origin: { startedBy: "direct", envOrigin: "own", configFingerprint: "0123456789ab" },
  });
  const port = handle.port!;
  const http = new Client({ name: "load-text-http", version: "0" });
  await http.connect(
    new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/api/v1/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } },
    })
  );
  const forwarder = new Client({ name: "load-text-forwarder", version: "0" });
  await forwarder.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["--import", "tsx", resolve("packages/daemon/src/mcp-forwarder.ts")],
      env: {
        ...process.env,
        BASTRA_DAEMON_URL: `http://127.0.0.1:${port}`,
        BASTRA_API_TOKEN: TOKEN,
        BASTRA_FORWARDER_SPAWN: "0",
        BASTRA_MCP_SESSION_CONTEXT: "0",
      } as Record<string, string>,
      stderr: "pipe",
    })
  );
  ctx = {
    dir,
    port,
    events,
    http,
    forwarder,
    close: async () => {
      await http.close();
      await forwarder.close();
      search.stop();
      await vault.stop?.();
      await handle.close();
    },
  };
});

after(async () => {
  await ctx.close();
  await rm(ctx.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
});

async function rest(args: Record<string, unknown>): Promise<Loaded> {
  const res = await fetch(`http://127.0.0.1:${ctx.port}/api/v1/load_memory`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify(args),
  });
  assert.equal(res.status, 200);
  return (await res.json()) as Loaded;
}

async function mcpText(client: Client, args: Record<string, unknown>): Promise<string> {
  const out = await client.callTool({ name: "load_memory", arguments: args });
  assert.notEqual(out.isError, true, JSON.stringify(out));
  const content = out.content as { type: string; text: string }[];
  assert.equal(content.length, 1);
  return content[0]!.text;
}

/** The text each MCP door must deliver for a load answered with `result`. */
function expectedText(result: Loaded, verbosity: "lean" | "full"): string {
  return verbosity === "full" ? JSON.stringify(result, null, 2) : loadMemoryText(result as never);
}

/** Splits a lean text at the first `---` line — the contract the head keeps. */
function split(text: string): { head: Record<string, string>; body: string } {
  const end = text.indexOf("\n---\n");
  assert.ok(end > 0, "the head ends with a --- line");
  const head: Record<string, string> = {};
  for (const line of text.slice(0, end).split("\n")) {
    const at = line.indexOf(": ");
    head[line.slice(0, at)] = line.slice(at + 2);
  }
  return { head, body: text.slice(end + 5) };
}

for (const id of Object.keys(FILES)) {
  for (const verbosity of ["lean", "full"] as const) {
    test(`${id} (${verbosity}): both MCP doors deliver the same text, and the load books what was delivered`, async () => {
      const args = { id, verbosity };
      const result = await rest(args);
      const expected = expectedText(result, verbosity);
      assert.equal(await mcpText(ctx.http, args), expected, "http mcp");
      assert.equal(await mcpText(ctx.forwarder, args), expected, "stdio forwarder");
      const booked = ctx.events.filter((e) => e.id === id && e.presentation === verbosity).at(-1);
      assert.ok(booked, "the load was booked");
      assert.equal(booked.delivered_chars, expected.length);
      assert.equal(booked.body_chars, result.body.length);
    });
  }
}

test("REST stays structured JSON with the lean frontmatter projection", async () => {
  const lean = await rest({ id: "rule" });
  assert.equal(lean.id, "rule");
  assert.equal(typeof lean.revision, "string");
  assert.equal(lean.frontmatter.applies_when, "Before writing invented fixture output");
  assert.equal(lean.frontmatter.rulebook, "on-demand");
  assert.deepEqual(lean.frontmatter.tags, ["fixture", "text"]);
  const full = await rest({ id: "rule", verbosity: "full" });
  assert.equal(full.frontmatter.write_origin, "user-directed");
});

test("#1814 a direct REST load books the compact JSON the caller received", async () => {
  for (const verbosity of ["lean", "full"]) {
    const res = await fetch(`http://127.0.0.1:${ctx.port}/api/v1/load_memory`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({ id: "rule", verbosity }),
    });
    const wire = await res.text();
    assert.equal(ctx.events.at(-1)?.delivered_chars, wire.length, verbosity);
  }
});

test("#1815 a lean load quotes the count its verify hint asks to compare", async () => {
  const text = await mcpText(ctx.http, { id: "anchored" });
  assert.match(split(text).head.verify_hint!, /"Summary of anchored with 3 words"/);
});

test("#1816 the lean body omits the generated Auto-Related block; the full body keeps it", async () => {
  const full = await rest({ id: "related", verbosity: "full" });
  assert.ok(full.body.includes(AUTO_RELATED_START));
  const { body } = split(await mcpText(ctx.http, { id: "related" }));
  assert.equal(body, full.body.slice(0, full.body.indexOf("## Auto-Related")));
});

test("a load of an unknown id stays an error on both doors", async () => {
  for (const client of [ctx.http, ctx.forwarder]) {
    const out = await client.callTool({ name: "load_memory", arguments: { id: "missing-note" } });
    assert.equal(out.isError, true);
    assert.match((out.content as { text: string }[])[0]!.text, /memory not found: missing-note/);
  }
});

test("lean text: the required fields, then the body byte for byte — no JSON, no summary", async () => {
  const result = await rest({ id: "plain" });
  const text = await mcpText(ctx.forwarder, { id: "plain" });
  const { head, body } = split(text);
  assert.deepEqual(Object.keys(head), ["id", "title", "type", "scope", "updated", "revision"]);
  assert.equal(head.id, "plain");
  assert.equal(head.title, "Title of plain");
  assert.equal(head.type, "lesson");
  assert.equal(head.scope, "load-text");
  assert.equal(head.updated, "2026-02-03");
  assert.equal(head.revision, result.revision);
  assert.equal(body, result.body);
  assert.ok(!text.includes("\\n"), "real line breaks, nothing escaped");
  assert.ok(!/summary|recall_when|file_path|topic_path/.test(text));
});

test("lean text of a rule carries rulebook and applies_when", async () => {
  const result = await rest({ id: "rule" });
  const { head, body } = split(await mcpText(ctx.http, { id: "rule" }));
  assert.equal(head.rulebook, "on-demand");
  assert.equal(head.applies_when, "Before writing invented fixture output");
  assert.equal(body, result.body);
  assert.match(body, /^\nRule body: always write fixtures by hand\.\n$/);
});

test("lean text of a legacy rule carries its only applicability description", async () => {
  const result = await rest({ id: "legacy" });
  assert.equal(result.frontmatter.applies_when_derived, true);
  const { head, body } = split(await mcpText(ctx.http, { id: "legacy" }));
  assert.equal(head.rulebook, "on-demand");
  assert.equal(head.applies_when, "When checking fixture parsing");
  assert.equal(body, result.body);
});

test("lean text: a body that looks like a head stays separable from the real head", async () => {
  const result = await rest({ id: "tricky" });
  const { head, body } = split(await mcpText(ctx.forwarder, { id: "tricky" }));
  assert.equal(head.id, "tricky");
  assert.equal(body, result.body);
  assert.ok(body.startsWith("\nid: not-the-header\ntitle: also not the header\n---\n"));
});

test("loadMemoryText keeps head values on one line and includes optional metadata", () => {
  const text = loadMemoryText({
    id: "x",
    frontmatter: {
      title: "two\n---\nlines",
      type: "lesson",
      scope: "s",
      updated: "2026-01-01",
      rulebook: "always",
      applies_when: "the summary restated",
      applies_when_derived: true,
      validator: { tool: "validate_artifact", channel: "discord-dm", limit: 2000, unit: "codepoints" },
      rulebook_proposed: { rulebook: "on-demand", applies_when: "when proposed" },
      superseded_by: "y",
      tags: ["dropped"],
    },
    body: "body\n",
    revision: "sha256:abc",
    verify: { cmd: "echo ok", hint: "check it" },
    derived: { claims: [{ id: "c", value: 3 }] },
  });
  assert.equal(
    text,
    [
      "id: x",
      'title: "two\\n---\\nlines"',
      "type: lesson",
      "scope: s",
      "updated: 2026-01-01",
      "revision: sha256:abc",
      "rulebook: always",
      "applies_when: the summary restated",
      'validator: {"tool":"validate_artifact","channel":"discord-dm","limit":2000,"unit":"codepoints"}',
      'rulebook_proposed: {"rulebook":"on-demand","applies_when":"when proposed"}',
      "superseded_by: y",
      "verify_cmd: echo ok",
      "verify_hint: check it",
      'derived: [{"id":"c","value":3}]',
      "---",
      "body",
      "",
    ].join("\n")
  );
});

test("toolResultText: full and every other tool stay indented JSON; a reply without a body stays JSON", () => {
  const result = { id: "x", frontmatter: { title: "t" }, body: "b" };
  assert.equal(toolResultText("load_memory", { verbosity: "full" }, result), JSON.stringify(result, null, 2));
  assert.equal(toolResultText("recall", {}, result), JSON.stringify(result, null, 2));
  assert.equal(toolResultText("load_memory", {}, { error: "x" }), JSON.stringify({ error: "x" }, null, 2));
  assert.equal(toolResultText("load_memory", undefined, result), "id: x\ntitle: t\n---\nb");
});
