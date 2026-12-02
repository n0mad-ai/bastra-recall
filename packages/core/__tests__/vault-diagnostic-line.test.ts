import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Vault } from "../src/vault.js";

// #1767: file names and frontmatter ids come from the vault — a synced or
// shared folder is outside input. Daemon stderr lands in /tmp/bastra-daemon.err,
// which `bastra logs` prints verbatim, so a raw line break forges a log line
// and a raw ESC drives the terminal. The diagnostic must stay one line and
// still name the file and the id.
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u;

const memo = (id: string): string => `---
id: ${id}
title: Diagnostic line
type: lesson
summary: summary
topic_path: [test]
tags: [test]
scope: test
recall_when: ["diagnostic line"]
created: 2026-05-01
updated: 2026-05-01
---

Body.
`;

test(
  "vault diagnostics escape control characters from file names and ids (#1767)",
  {
    skip: process.platform === "win32" ? "Windows forbids control characters in file names" : false,
  },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "bastra-diag-line-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    // YAML double quotes turn `\e` into ESC; the schema only demands a path-safe id.
    const id = '"dup\\e[2J"';
    await writeFile(join(root, "a.md"), memo(id));
    const vault = new Vault(root);
    await vault.init();
    // A second file claiming the same id arrives after init: the skip is logged.
    await writeFile(join(root, "evil\u001b[2J\n[vault] forged line\u2028.md"), memo(id));
    const lines: string[] = [];
    t.mock.method(console, "warn", (...args: unknown[]) => lines.push(args.join(" ")));
    t.mock.method(console, "error", (...args: unknown[]) => lines.push(args.join(" ")));
    await vault.reconcile();
    assert.equal(lines.length, 1, `one diagnostic expected, got ${JSON.stringify(lines)}`);
    assert.doesNotMatch(lines[0], UNSAFE, `raw control character in ${JSON.stringify(lines[0])}`);
    assert.match(lines[0], /evil\\u001b\[2J\\u000a\[vault\] forged line\\u2028\.md/, "the file stays identifiable");
    assert.match(lines[0], /'dup\\u001b\[2J'/, "the id stays identifiable");
  }
);

test("diagnosticLine escapes line breaks instead of dropping them (#1767)", async () => {
  const { diagnosticLine } = await import("../src/diagnostic-line.js");
  assert.equal(diagnosticLine("a\r\nb c\u001b"), "a\\u000d\\u000ab\\u2028c\\u001b");
  assert.equal(diagnosticLine("plain line"), "plain line");
});
