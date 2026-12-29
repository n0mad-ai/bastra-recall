import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createServer } from "node:http";
import { githubWriteActions } from "../src/bash-pre-analysis.js";
import { runBashPreLane } from "../src/bash-pre-lane.js";
test("#1330: GitHub command recognition respects executable heads and shell quoting", async () => {
  for (const command of [
    "gh issue create --body 'fixture'",
    "gh pr edit 42 --title fixture",
    "cd /tmp && GH_HOST=example.test gh -R owner/repo issue edit 42 --title x",
    "env GH_HOST=example.test /usr/bin/gh pr create --body-file /tmp/body",
    '"gh" issue create --title x',
  ])
    assert.equal((await githubWriteActions(command)).length, 1, command);
  for (const command of [
    "gh issue list",
    "gh issue view 42",
    "gh pr view 42",
    "gh issue create --help",
    "command -v gh issue create",
    "echo 'gh issue create'",
    "rg 'gh pr create' docs",
    "cat <<'EOF'\ngh issue create\nEOF",
  ])
    assert.deepEqual(await githubWriteActions(command), [], command);
});
test("#1330: unavailable retrieval and nonpersistent state fail open", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "github-conventions-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const saved = process.env.BASTRA_HOOK_STATE_DIR;
  t.after(() => {
    if (saved === undefined) delete process.env.BASTRA_HOOK_STATE_DIR;
    else process.env.BASTRA_HOOK_STATE_DIR = saved;
  });
  let unavailable = true;
  const server = createServer(async (q, r) => {
    q.resume();
    if (unavailable) {
      r.writeHead(503);
      r.end("unavailable");
      return;
    }
    r.end(
      JSON.stringify({
        hits: [
          {
            id: "invented-issue-rule",
            title: "Invented convention",
            type: "workflow",
            scope: "all-projects",
            summary: "Milestone, labels and bilingual body",
            score: 150,
            matched_recall_when: true,
            anchor_strength: "strong",
          },
        ],
        rule_ids: ["invented-issue-rule"],
        score_kind: "rrf",
      })
    );
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise<void>((r) => server.close(() => r())));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const payload = {
    session_id: "github-fail-open",
    hook_event_name: "PreToolUse",
    tool_name: "Bash",
    tool_input: { command: "gh issue create --title fixture" },
  };
  assert.equal(await runBashPreLane(payload, base), "{}");
  unavailable = false;
  const impossible = join(root, "not-a-directory");
  await writeFile(impossible, "fixture");
  process.env.BASTRA_HOOK_STATE_DIR = join(impossible, "state");
  assert.equal(await runBashPreLane(payload, base), "{}");
});

test("#1330 review: executable multiline bodies, expansions, compounds and wrappers are recognized", async () => {
  const cases = [
    "gh pr create --body \"$(cat <<'EOF'\nbody with $5 and `literal`\nEOF\n)\"",
    "gh issue create --body-file - <<'EOF'\nfixture\nEOF",
    "cat > f <<'EOF'\nfixture\nEOF\ngh issue create -F f",
    "cat > f <<'EOF' && gh issue create -F f\nfixture\nEOF",
    'gh issue create --body "costs $5 and `printf fixture`"',
    "if true; then gh issue create --title fixture; fi",
    "for x in 1; do gh pr edit 42 --title fixture; done",
    "{ gh issue create --title fixture; }",
    "! gh issue create --title fixture",
    "out=$(gh issue create --title fixture)",
    "bash -c 'gh issue create --title fixture'",
    "sudo -u fixture gh issue create --title fixture",
    "time gh issue create --title fixture",
    "nice -n 15 gh pr create --title fixture",
    "printf x | xargs gh issue create --title fixture",
    "gh issue create --body '--help'",
    "gh issue comment 42 --body fixture",
    "gh pr review 42 --approve",
    'echo "$(gh issue create --title fixture)"',
    "bash <<'EOF'\ngh issue create --title fixture\nEOF",
    "gh pr edit 42 --title '-h'",
    "gh api repos/fixture/repo/issues -X POST -f title=fixture",
    "gh api --method POST repos/fixture/repo/pulls -f title=fixture",
  ];
  for (const command of cases) assert.ok((await githubWriteActions(command)).length > 0, command);
  for (const command of [
    "echo 'gh issue create'",
    "grep 'gh pr create' file",
    "git commit -m 'gh issue create'",
    "git commit -m \"$(cat <<'EOF'\ngh issue create\nEOF\n)\"",
    "cat <<'EOF'\ngh issue create\nEOF",
    "gh issue create --help",
    "gh api repos/fixture/repo/issues -X GET",
    "echo '$(gh issue create)'",
    "gh issue view 42 --json body --jq '.body'",
  ])
    assert.deepEqual(await githubWriteActions(command), [], command);
});

test("#1330 final review: timeout/watch/eval wrappers preserve code versus data", async () => {
  for (const command of [
    "timeout 5s gh issue create --title fixture",
    "timeout -k 1s --signal TERM 5 gh pr create --title fixture",
    "watch -n 2 gh issue create --title fixture",
    "watch 'gh issue create --title fixture'",
    "eval 'gh issue create --title fixture'",
  ])
    assert.ok((await githubWriteActions(command)).length, command);
  for (const command of [
    "watch echo 'gh issue create'",
    "eval 'echo gh issue create'",
    "echo 'timeout 5 gh issue create'",
    "parallel gh issue create",
    "$CMD issue create",
  ])
    assert.deepEqual(await githubWriteActions(command), [], command);
});
test("#1330 final review: valid WASM with mismatching provenance fails open at initialization", async (t) => {
  const { copyFile, mkdir, symlink } = await import("node:fs/promises"),
    { fileURLToPath, pathToFileURL } = await import("node:url"),
    { execFileSync } = await import("node:child_process");
  const root = await mkdtemp(join(tmpdir(), "github-grammar-hash-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "src"));
  await mkdir(join(root, "vendor"));
  await copyFile(
    fileURLToPath(new URL("../src/github-shell-actions.ts", import.meta.url)),
    join(root, "src", "github-shell-actions.ts")
  );
  await copyFile(
    fileURLToPath(new URL("../vendor/tree-sitter-bash.wasm", import.meta.url)),
    join(root, "vendor", "tree-sitter-bash.wasm")
  );
  await writeFile(join(root, "vendor", "tree-sitter-bash.json"), JSON.stringify({ sha256: "0".repeat(64) }));
  await writeFile(join(root, "package.json"), '{"type":"module"}');
  await symlink(fileURLToPath(new URL("../../../node_modules", import.meta.url)), join(root, "node_modules"), "dir");
  const source = `const m=await import(${JSON.stringify(pathToFileURL(join(root, "src", "github-shell-actions.ts")).href)});process.stdout.write(JSON.stringify(await m.githubWriteActions("gh issue create --title fixture")));`;
  assert.deepEqual(
    JSON.parse(
      execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", source], {
        encoding: "utf8",
        timeout: 10000,
      })
    ),
    []
  );
});
test("#1330 final review: wrapper help is read-only and eval accepts its option terminator", async () => {
  for (const command of [
    "timeout --help 5s gh issue create",
    "watch --help gh issue create",
    "eval --help 'echo fixture; gh issue create'",
  ])
    assert.deepEqual(await githubWriteActions(command), [], command);
  assert.ok((await githubWriteActions("eval -- 'gh issue create --title fixture'")).length);
});
test("the first parse of a process is not charged to the first command's 50 ms budget", async () => {
  // The engine compiles the grammar lazily, on the first parse: 5 ms idle, up to
  // 65 ms measured on a loaded machine, ~0.1 ms afterwards. A fresh process makes
  // that first parse burn 60 ms of CPU; the first real command must still be seen.
  const { fileURLToPath, pathToFileURL } = await import("node:url"),
    { execFileSync } = await import("node:child_process");
  const module = pathToFileURL(fileURLToPath(new URL("../src/github-shell-actions.ts", import.meta.url))).href;
  const source = `
    const { Parser } = await import("web-tree-sitter");
    const parse = Parser.prototype.parse, cpu = () => { const u = process.threadCpuUsage(); return (u.user + u.system) / 1000; };
    let first = true;
    Parser.prototype.parse = function (...args) {
      const tree = parse.apply(this, args);
      if (first) {
        first = false;
        const end = cpu() + 60;
        while (cpu() < end);
      }
      return tree;
    };
    const m = await import(${JSON.stringify(module)});
    process.stdout.write(JSON.stringify(await m.githubWriteActions("gh issue create --title fixture")));`;
  const actions = JSON.parse(
    execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", source], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      encoding: "utf8",
      timeout: 10000,
    })
  );
  assert.equal(actions.length, 1, JSON.stringify(actions));
});
test("loading the module starts the parser setup, before any command arrives", async () => {
  // The daemon imports this module at boot. Setup (grammar load and compile) took
  // 12-110 ms on a loaded machine; started by the first Bash command instead, it
  // ran inside that command's 150 ms rulebook budget and the gate failed open.
  const { fileURLToPath, pathToFileURL } = await import("node:url"),
    { execFileSync } = await import("node:child_process");
  const module = pathToFileURL(fileURLToPath(new URL("../src/github-shell-actions.ts", import.meta.url))).href;
  const source = `
    const { Parser } = await import("web-tree-sitter");
    let started = false, report;
    const called = new Promise((resolve) => (report = resolve));
    const init = Parser.init;
    Parser.init = function (...args) { started = true; report(); return init.apply(this, args); };
    await import(${JSON.stringify(module)});
    // Nothing else calls into the module: only setup started by the import can arrive.
    let timer;
    await Promise.race([called, new Promise((resolve) => (timer = setTimeout(resolve, 5000)))]);
    clearTimeout(timer);
    process.stdout.write(JSON.stringify(started));`;
  const started = JSON.parse(
    execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", source], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      encoding: "utf8",
      timeout: 10000,
    })
  );
  assert.equal(started, true);
});
const cpuMs = () => {
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1000;
};
test("#1797 a pause of the process inside the parse does not use up the 50 ms budget", async () => {
  // Under load the scheduler can stop the daemon for longer than the budget while
  // a 0.5 ms parse runs. Atomics.wait stops this thread for 80 ms of clock and
  // almost no CPU, as such a pause does; the command must still be seen.
  const { Parser } = await import("web-tree-sitter");
  assert.equal((await githubWriteActions("gh issue create --title warm")).length, 1);
  const parse = Parser.prototype.parse,
    pause = new Int32Array(new SharedArrayBuffer(4));
  Parser.prototype.parse = function (...args: Parameters<typeof parse>) {
    const tree = parse.apply(this, args);
    Atomics.wait(pause, 0, 0, 80);
    return tree;
  };
  try {
    assert.deepEqual(await githubWriteActions("gh issue create --title fixture"), ["gh issue create"]);
  } finally {
    Parser.prototype.parse = parse;
  }
});
test("#1797 input that really costs CPU still ends at the 50 ms budget", async () => {
  // Every call of f parses the 40 kB eval string again (~3 ms of CPU each): 500
  // calls would take over a second. Visits stay far below the 20000 node limit,
  // so only the time budget can stop it; three calls show the action is found.
  const script = (calls: number) =>
    `f(){ eval 'gh issue create --body ${"y".repeat(40000)}'; }\n${"f\n".repeat(calls)}`;
  assert.deepEqual(await githubWriteActions(script(3)), ["gh issue create"]);
  const start = cpuMs();
  assert.deepEqual(await githubWriteActions(script(500)), []);
  const spent = cpuMs() - start;
  assert.ok(spent >= 50 && spent < 250, `stopped after ${spent.toFixed(1)} ms of CPU`);
});
test("#1799 the walk reads the CPU clock on a fraction of the nodes only", async (t) => {
  const { Parser } = await import("web-tree-sitter");
  const command = `${"a\n".repeat(2000)}gh issue create --title x`;
  let walking = false,
    reads = 0;
  const parse = Parser.prototype.parse,
    clock = process.threadCpuUsage;
  Parser.prototype.parse = function (...args: Parameters<typeof parse>) {
    const tree = parse.apply(this, args);
    walking = true; // the reads of the parser's own progress callback do not count
    return tree;
  };
  process.threadCpuUsage = (...args: Parameters<typeof clock>) => {
    if (walking) reads++;
    return clock.apply(process, args);
  };
  t.after(() => {
    Parser.prototype.parse = parse;
    process.threadCpuUsage = clock;
  });
  assert.deepEqual(await githubWriteActions(command), ["gh issue create"]);
  // 2000 commands are at least 4000 nodes.
  assert.ok(reads > 0 && reads < 400, `${reads} clock reads`);
});
