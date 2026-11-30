/**
 * The bridges help still called the pool "language-partitioned" although
 * query expansion reads every folder when no language is set (#707); an
 * override limits query expansion, while new bridges use detected language.
 *
 * Run: npx tsx --test packages/daemon/__tests__/cli-help-bridges.test.ts
 */
import { test } from "node:test";
import { strict as assert } from "node:assert";

import { COMMAND_HELP, showHelp } from "../src/cli/help-text.js";

async function captureShowHelp(command?: string): Promise<string> {
  let out = "";
  const original = process.stdout.write;
  process.stdout.write = ((chunk: string | Uint8Array) => {
    out += String(chunk);
    return true;
  }) as typeof process.stdout.write;
  try {
    await showHelp(command);
  } finally {
    process.stdout.write = original;
  }
  return out;
}

test("Bastra Commons is gone from the help", async () => {
  assert.equal(COMMAND_HELP.commons, undefined);
  assert.doesNotMatch(await captureShowHelp(), /^\s+commons /m);
});

test("bridges help no longer calls the pool language-partitioned", async () => {
  assert.doesNotMatch(COMMAND_HELP.bridges, /language-partitioned/);
  assert.doesNotMatch(await captureShowHelp(), /language-partitioned/);
  // The setting does change which bridges fire: with an override, expandQuery
  // consults only that folder.
  assert.match(
    COMMAND_HELP.bridges,
    /Without a language setting every\s+folder is searched; an override limits query expansion to one folder/
  );
  assert.match(COMMAND_HELP.bridges, /New\s+bridges are filed by the detected language of their source query/);
  assert.match(COMMAND_HELP.bridges, /language\s+Show or set the query-language override/);
  assert.doesNotMatch(COMMAND_HELP.bridges, /partition language|files new bridges there/);
});
