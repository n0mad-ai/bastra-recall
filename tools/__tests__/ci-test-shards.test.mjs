/**
 * CI runs `npm test` as three parallel shards per Node version and keeps the
 * required checks "build + test (node 24|26)" as result jobs over all parts.
 * Two ways this could quietly test less: a shard command that drops files,
 * and a new CI job the required result jobs do not wait for.
 *
 * Runner: node --test tools/__tests__/ci-test-shards.test.mjs
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const shardScript = join(root, "scripts/test-shard.mjs");
// A nested runner inside this test must report on its own, not stream to our runner.
const { NODE_TEST_CONTEXT: _context, ...env } = process.env;

test("the shards together run every file of the test script exactly once", async () => {
  const dir = await mkdtemp(join(tmpdir(), "test-shard-"));
  try {
    const files = Array.from({ length: 7 }, (_, i) => `f${i}.test.mjs`);
    for (const file of files) {
      await writeFile(
        join(dir, file),
        `import { appendFileSync } from "node:fs";\nappendFileSync("ran.log", "${file}\\n");\n`
      );
    }
    // The fixture keeps an option after --test, like the real script's --test-concurrency.
    const script = `node --test --test-concurrency=1 --test-reporter=dot ${files.join(" ")}`;
    await writeFile(join(dir, "package.json"), JSON.stringify({ scripts: { test: script } }));
    const counts = [];
    for (const shard of ["1/3", "2/3", "3/3"]) {
      const before = (await readFile(join(dir, "ran.log"), "utf8").catch(() => "")).split("\n").filter(Boolean);
      const result = spawnSync(process.execPath, [shardScript, shard], { cwd: dir, encoding: "utf8", env });
      assert.equal(result.status, 0, result.stderr);
      const after = (await readFile(join(dir, "ran.log"), "utf8")).split("\n").filter(Boolean);
      counts.push(after.length - before.length);
    }
    const ran = (await readFile(join(dir, "ran.log"), "utf8")).split("\n").filter(Boolean);
    assert.deepEqual([...ran].sort(), [...files].sort());
    assert.ok(
      counts.every((count) => count > 0),
      `every shard runs files: ${counts}`
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the shard script rejects a malformed shard and passes failures through", async () => {
  assert.equal(spawnSync(process.execPath, [shardScript, "3"], { cwd: root }).status, 2);
  const dir = await mkdtemp(join(tmpdir(), "test-shard-"));
  try {
    await writeFile(
      join(dir, "bad.test.mjs"),
      'import test from "node:test";\ntest("fails", () => { throw new Error("red"); });\n'
    );
    const script = "node --test --test-reporter=dot bad.test.mjs";
    await writeFile(join(dir, "package.json"), JSON.stringify({ scripts: { test: script } }));
    const result = spawnSync(process.execPath, [shardScript, "1/1"], { cwd: dir, encoding: "utf8", env });
    assert.notEqual(result.status, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("CI runs every shard and the required checks wait for every other job", async () => {
  const workflow = await readFile(join(root, ".github/workflows/ci.yml"), "utf8");
  const jobs = [...workflow.slice(workflow.indexOf("\njobs:\n")).matchAll(/^ {2}([\w-]+):\n/gm)].map(
    (match) => match[1]
  );
  const gate = workflow.slice(workflow.indexOf("  build-and-test-result:\n"));
  assert.match(gate, /^ {4}name: build \+ test \(node \$\{\{ matrix\.check_node \}\}\)$/m);
  assert.match(gate, /^ {4}if: always\(\)$/m);
  assert.match(gate, /^ {8}check_node: \["24", "26"\]$/m);
  const needs = gate.match(/^ {4}needs: \[([^\]]+)\]$/m)?.[1].split(", ");
  assert.deepEqual(needs?.sort(), jobs.filter((job) => job !== "build-and-test-result").sort());
  for (const job of needs) assert.match(gate, new RegExp(`\\$\\{\\{ needs\\.${job}\\.result \\}\\}`));
  assert.match(gate, /if \[ "\$result" != success \]; then/);

  const total = Number(workflow.match(/node scripts\/test-shard\.mjs \$\{\{ matrix\.shard \}\}\/(\d+)$/m)?.[1]);
  const shards = workflow
    .match(/^ {8}shard: \[([^\]]+)\]$/m)?.[1]
    .split(", ")
    .map(Number);
  assert.deepEqual(
    shards,
    Array.from({ length: total }, (_, i) => i + 1)
  );
  assert.match(
    workflow,
    new RegExp(`name: test \\(node \\$\\{\\{ matrix\\.check_node \\}\\}, \\$\\{\\{ matrix\\.shard \\}\\}/${total}\\)`)
  );
});
