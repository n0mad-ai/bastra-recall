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
  // that first parse cost 60 ms of clock; the first real command must still be seen.
  const { fileURLToPath, pathToFileURL } = await import("node:url"),
    { execFileSync } = await import("node:child_process");
  const module = pathToFileURL(fileURLToPath(new URL("../src/github-shell-actions.ts", import.meta.url))).href;
  const source = `
    const { Parser } = await import("web-tree-sitter");
    const parse = Parser.prototype.parse, now = Date.now;
    let skew = 0;
    Date.now = () => now() + skew;
    Parser.prototype.parse = function (...args) {
      const tree = parse.apply(this, args);
      if (skew === 0) skew = 60;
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
    await Promise.race([called, new Promise((resolve) => setTimeout(resolve, 5000))]);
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
