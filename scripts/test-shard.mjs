// CI splits `npm test` into parallel shards: `node scripts/test-shard.mjs 2/3`.
// The command is read from the root `test` script, so the shards always cover
// exactly its files. Node reads options only before the first file, so the
// shard flag goes right after `--test`, not at the end of the command.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const shard = process.argv[2] ?? "";
if (!/^[1-9]\d*\/[1-9]\d*$/.test(shard)) {
  console.error("usage: node scripts/test-shard.mjs <index>/<total>");
  process.exit(2);
}
const command = JSON.parse(readFileSync("package.json", "utf8")).scripts.test;
const sharded = command.replace(" --test ", ` --test --test-shard=${shard} `);
if (sharded === command) throw new Error("The root test script has no --test flag to shard.");
const result = spawnSync(sharded, { shell: true, stdio: "inherit" });
process.exit(result.status ?? 1);
