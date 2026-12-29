import { assertKnipDownward, digest, KNIP_VERSION, validateKnipBaseline } from "./lint-knip-findings.mjs";

// N51 initial freeze: measured complete 62ada834 + Knip + Eval candidate after
// a clean workspace build. The source SHA is the precommit base; dirty source
// and all new helpers/tests are bound in the local source-attestation receipt.
// Main adoption and fresh CI remain required. No environment flag can bootstrap.
export const KNIP_BOOTSTRAP = {
  "source": "62ada8348b2bf955719b3da33a96de4aeeaf3f69",
  "configDigest": "5ada164275a4e9077e292e8170cca4c7be915a597c3f6d36378ac4dbd60eda67",
  "fingerprintsDigest": "9654a2fabce655a53408bbe981045b16508c0dd8e88c4bac6b337d2a02b92812",
};
export const KNIP_SCRIPT = "node scripts/lint-knip.mjs";
// #1834: the dependency set of the locked tool, the same in both reviewed versions.
const KNIP_DEPENDENCIES = {
  "formatly": "^0.11.4",
  "get-tsconfig": "4.14.3",
  "jiti": "^2.7.0",
  "oxc-parser": "^0.156.0",
  "oxc-resolver": "11.24.2",
  "picomatch": "^4.0.7",
  "smol-toml": "^1.9.1",
  "strip-json-comments": "5.0.3",
  "tinyglobby": "^0.2.17",
  "unbash": "^6.0.4",
  "yaml": "^2.9.1",
};
// #1778: the reviewed upgrade Knip 6.45.1 -> 6.48.0. Only these exact locked tools (official
// registry, unchanged dependencies) may cross it. The trusted 6.45.1 inventory stays the budget,
// so the baseline still only shrinks (both versions measured the same 314 findings).
export const KNIP_UPGRADE = {
  from: {
    version: "6.45.1",
    integrity: "sha512-zp3zXKy2cZWiIttdlWU5fisKxVQaLSU6471ej0KGz1GdHdaHxpzTAO/LIyFNc3gU3v1W7LJaqvYumoO3l/u+6A==",
    resolved: "https://registry.npmjs.org/knip/-/knip-6.45.1.tgz",
    dependencies: KNIP_DEPENDENCIES,
  },
  to: {
    version: KNIP_VERSION,
    integrity: "sha512-v+Gfp6uiOeXaaj+Khk2Z7/fTTZYWLnDwxZapQUyy8WoQFLYXiUHXqRdFJTwRnrKNA1gPXTPi5NGTKKLXyImVrg==",
    resolved: "https://registry.npmjs.org/knip/-/knip-6.48.0.tgz",
    dependencies: KNIP_DEPENDENCIES,
  },
};

export function knipPackageAllowed(before, after) {
  const previous = JSON.parse(before);
  const candidate = JSON.parse(after);
  const expected = previous.devDependencies?.knip;
  if (expected !== undefined && expected !== KNIP_VERSION && expected !== KNIP_UPGRADE.from.version) return false;
  return candidate.devDependencies?.knip === KNIP_VERSION && candidate.scripts?.["lint:knip"] === KNIP_SCRIPT;
}

// #1687: YAML can spell a job key quoted, escaped, tagged, anchored, explicit (`?`) or merged (`<<`).
// Fail closed: every job-level line is a comment or a plain key other than if/continue-on-error.
function assertPlainJobKeys(job) {
  const lines = job.split("\n").filter((line) => line.trim() && !/^\s*#/.test(line));
  for (const [index, line] of lines.entries()) {
    // The first line fixes the job indentation at four spaces; deeper lines belong to a job value.
    if (index > 0 && /^ {5}/.test(line)) continue;
    const key = /^ {4}([A-Za-z][\w-]*)[ \t]*:(?:[ \t]|$)/.exec(line)?.[1];
    if (!key || key === "if" || key === "continue-on-error") throw new Error("Conditional/optional mandatory job");
  }
}

export function assertKnipWorkflow(source) {
  const job = source.match(/^  build-and-test:\n([\s\S]*?)(?=^  [a-zA-Z][\w-]*:|$(?![\s\S]))/m)?.[1];
  if (!job) throw new Error("Missing mandatory build-and-test job");
  assertPlainJobKeys(job);
  const steps = job.split(/^      - /m).slice(1);
  const build = steps.findIndex((step) => /\n        run: npm run build\s*$/.test(step.trimEnd()));
  const gates = steps.filter((step) => /npm run lint:knip/.test(step));
  const expected = [
    "name: Unused code (Knip, shrinking baseline)",
    "        env:",
    "          LINT_BASE_REF: ${{ steps.lint-baseline.outputs.sha }}",
    "        run: npm run lint:knip",
  ].join("\n");
  if (build < 0 || gates.length !== 1 || gates[0].trimEnd() !== expected || steps.indexOf(gates[0]) <= build) {
    throw new Error("Knip must run unconditionally after Build in the existing mandatory job");
  }
}

export function assertKnipLock(lock, version = KNIP_VERSION) {
  const root = lock.packages?.[""]?.devDependencies?.knip;
  const tool = lock.packages?.["node_modules/knip"];
  if (root !== version || tool?.version !== version || !/^sha512-/.test(tool?.integrity ?? "")) {
    throw new Error("Knip lock must pin the exact reviewed tool with integrity");
  }
  const { integrity, resolved, dependencies } = tool;
  return { version, integrity, resolved, dependencies };
}

// Reviewed configuration transitions, each an exact before/after digest pair:
// #1661 only classifies mkfifo as a system binary; #1778 only drops the entry of the deleted
// packages/eval/src/bridge-transfer.ts (inventory measured identical with and without it).
const REVIEWED_CONFIG_CHANGES = [
  [
    "5ada164275a4e9077e292e8170cca4c7be915a597c3f6d36378ac4dbd60eda67",
    "270184e1a1528c321a06a364836492d19269f59561d25e3aa6d9c6e75ea90322",
  ],
  [
    "270184e1a1528c321a06a364836492d19269f59561d25e3aa6d9c6e75ea90322",
    "6654ef92179d484e78c9072e690e5e8047743889b018161828ee6720745c2efc",
  ],
];

function reviewedConfigChange(previous, candidate) {
  return REVIEWED_CONFIG_CHANGES.some(([before, after]) => digest(previous) === before && digest(candidate) === after);
}

export function assertKnipBudget(
  candidate,
  config,
  previous,
  previousConfig,
  bootstrap = KNIP_BOOTSTRAP,
  previousVersion = KNIP_VERSION
) {
  const budget = validateKnipBaseline(candidate, config);
  if (previous) {
    if (digest(config) !== digest(previousConfig) && !reviewedConfigChange(previousConfig, config)) {
      throw new Error("Knip configuration change needs explicit review");
    }
    const trusted = validateKnipBaseline(previous, previousConfig, previousVersion);
    assertKnipDownward(trusted, budget, "Knip baseline");
    return;
  }
  if (
    !bootstrap ||
    candidate.source !== bootstrap.source ||
    candidate.configDigest !== bootstrap.configDigest ||
    digest(budget) !== bootstrap.fingerprintsDigest
  ) {
    throw new Error("Knip initial baseline awaits a fresh inventory and exact reviewed bootstrap");
  }
}

function currentPackage(read, packageBefore, required) {
  try {
    return read("package.json");
  } catch (error) {
    if (required || JSON.parse(packageBefore).devDependencies?.knip) throw error;
    return "{}";
  }
}

// #1687: a contract edit passes only with the exact before/after digests reviewed in the same diff.
// Configuration changes stay guarded separately by assertKnipBudget.
function assertReviewedKnipContract(before, after, reviewedContract) {
  if (before && before === after) return;
  if (before && digest(before) === reviewedContract?.before && digest(after) === reviewedContract?.after) return;
  throw new Error("Knip bootstrap/contract changes need explicit review");
}

// The trusted lock either pins the current tool unchanged or exactly the reviewed #1778 predecessor.
function assertReviewedKnipLock(lock, baseLock, upgrade) {
  const oldLock = assertKnipLock(baseLock, upgrade ? KNIP_UPGRADE.from.version : KNIP_VERSION);
  const reviewed = upgrade
    ? digest(oldLock) === digest(KNIP_UPGRADE.from) && digest(lock) === digest(KNIP_UPGRADE.to)
    : digest(lock) === digest(oldLock);
  if (!reviewed) throw new Error("Knip locked tool changed without review");
}

export function verifyKnipContract(read, readBase, reviewedContract) {
  const before = readBase("knip-baseline.json");
  const configBefore = readBase("knip.json");
  const packageBefore = readBase("package.json") ?? "{}";
  const packageAfter = currentPackage(read, packageBefore, before || configBefore);
  const enabled =
    [before, configBefore].some(Boolean) ||
    [packageAfter, packageBefore].some((value) => JSON.parse(value).devDependencies?.knip);
  if (!enabled) return;
  const config = JSON.parse(read("knip.json"));
  const candidate = JSON.parse(read("knip-baseline.json"));
  const previous = before && JSON.parse(before);
  const previousConfig = before && JSON.parse(configBefore);
  const baseLock = before && JSON.parse(readBase("package-lock.json"));
  const upgrade = baseLock?.packages?.["node_modules/knip"]?.version === KNIP_UPGRADE.from.version;
  const previousVersion = upgrade ? KNIP_UPGRADE.from.version : KNIP_VERSION;
  assertKnipBudget(candidate, config, previous, previousConfig, KNIP_BOOTSTRAP, previousVersion);
  if (!knipPackageAllowed(packageBefore, packageAfter)) throw new Error("Knip package contract weakened");
  assertKnipWorkflow(read(".github/workflows/ci.yml"));
  const lock = assertKnipLock(JSON.parse(read("package-lock.json")));
  if (!before) return;
  assertReviewedKnipLock(lock, baseLock, upgrade);
  assertReviewedKnipContract(
    readBase("scripts/lint-knip-contract.mjs"),
    read("scripts/lint-knip-contract.mjs"),
    reviewedContract
  );
}
