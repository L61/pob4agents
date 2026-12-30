// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { caseCounts, ENGINE_TIERS, liveCount, testArgs, tierPattern } from "./run-unit-tests.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_POE2_ROOT = path.resolve(__dirname, "..");

function walkTestFiles(dir, out) {
  if (!fs.existsSync(dir)) {
    return;
  }
  const entries = fs
    .readdirSync(dir, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === "dist") {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkTestFiles(full, out);
    } else if (entry.isFile() && entry.name.endsWith(".test.ts")) {
      out.push(full);
    }
  }
}

export function sourceTestToDistJs(relPosixTsPath) {
  const parts = relPosixTsPath.split("/");
  if (parts.length < 4 || parts[2] !== "test" || !relPosixTsPath.endsWith(".test.ts")) {
    throw new Error(`Unexpected workspace test path layout: ${relPosixTsPath}`);
  }
  const rest = parts
    .slice(3)
    .join("/")
    .replace(/\.test\.ts$/, ".test.js");
  return `${parts[0]}/${parts[1]}/dist/test/${rest}`;
}

export function discoverLiveEngineTests(poe2Root = DEFAULT_POE2_ROOT, options = {}) {
  const excludeSet = new Set(
    (options.exclude ?? []).map((item) => item.trim().replaceAll("\\", "/")).filter(Boolean),
  );
  const includeSet = new Set((options.include ?? []).map((item) => item.replaceAll("\\", "/")));
  const unmatched = new Set(includeSet);
  const discovered = [];
  for (const group of ["packages", "apps"]) {
    const groupDir = path.join(poe2Root, group);
    if (!fs.existsSync(groupDir)) {
      continue;
    }
    const pkgDirs = fs
      .readdirSync(groupDir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const pkg of pkgDirs) {
      const testDir = path.join(groupDir, pkg.name, "test");
      const files = [];
      walkTestFiles(testDir, files);
      for (const filePath of files) {
        const relTs = path.relative(poe2Root, filePath).replaceAll("\\", "/");
        const content = fs.readFileSync(filePath, "utf8");
        const cases = liveCount(caseCounts(content), options.tier);
        if (cases === 0) {
          continue;
        }
        const relJs = sourceTestToDistJs(relTs);
        const baseTs = path.posix.basename(relTs);
        const baseJs = path.posix.basename(relJs);
        const names = [relTs, relJs, baseTs, baseJs];
        if (includeSet.size > 0 && !names.some((key) => includeSet.has(key))) continue;
        if (names.some((key) => excludeSet.has(key))) continue;
        for (const name of names) unmatched.delete(name);
        discovered.push({ relTs, relJs, cases });
      }
    }
  }
  if (unmatched.size > 0) {
    throw new Error(`No selected cases for --include: ${[...unmatched].join(", ")}`);
  }
  return discovered;
}

export function parseTapSummary(tapText) {
  const readCount = (label) => {
    const m = new RegExp(`^# ${label} (\\d+)\\r?$`, "m").exec(tapText);
    return m?.[1] !== undefined ? Number.parseInt(m[1], 10) : -1;
  };
  return {
    tests: readCount("tests"),
    suites: readCount("suites"),
    pass: readCount("pass"),
    fail: readCount("fail"),
    cancelled: readCount("cancelled"),
    skipped: readCount("skipped"),
    todo: readCount("todo"),
  };
}

function passesLiveGate(exitCode, summary, expected) {
  return (
    exitCode === 0 &&
    summary.tests === expected &&
    summary.pass >= 1 &&
    summary.pass === summary.tests &&
    summary.fail === 0 &&
    summary.skipped === 0 &&
    summary.cancelled === 0 &&
    summary.todo === 0
  );
}

function parseCliArgs(argv) {
  const opts = {
    list: false,
    selfTest: false,
    requireZeroSkips: false,
    allowFailure: false,
    noStdout: false,
    tapOut: null,
    exclude: [],
    include: [],
    tier: undefined,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--list") {
      opts.list = true;
    } else if (arg === "--self-test") {
      opts.selfTest = true;
    } else if (arg === "--require-zero-skips") {
      opts.requireZeroSkips = true;
    } else if (arg === "--allow-failure") {
      opts.allowFailure = true;
    } else if (arg === "--no-stdout") {
      opts.noStdout = true;
    } else if (arg === "--tier") {
      const tier = argv[++i];
      if (!ENGINE_TIERS.includes(tier))
        throw new Error(`Expected --tier ${ENGINE_TIERS.join("|")}`);
      opts.tier = tier;
    } else if (arg === "--include" || arg === "--exclude") {
      const val = argv[i + 1];
      if (!val || val.startsWith("--")) {
        throw new Error(`Missing value for ${arg}`);
      }
      (arg === "--include" ? opts.include : opts.exclude).push(val);
      i += 1;
    } else if (arg === "--tap-out") {
      const val = argv[i + 1];
      if (!val || val.startsWith("--")) {
        throw new Error("Missing value for --tap-out");
      }
      opts.tapOut = val;
      i += 1;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return opts;
}

function checkStrictSelection(root, env) {
  // Run the production CLI on a tiny workspace. A file missed entirely by
  // discovery cannot show up as skipped in the child process's TAP summary.
  const runner = path.join(root, "scripts", "run-live-engine-tests.mjs");
  fs.mkdirSync(path.dirname(runner));
  for (const file of [
    "scripts/run-unit-tests.mjs",
    "scripts/run-live-engine-tests.mjs",
    "test-home.mjs",
  ]) {
    fs.copyFileSync(path.join(DEFAULT_POE2_ROOT, file), path.join(root, file));
  }
  function run(...args) {
    const command = [runner, "--tier", "engine", "--require-zero-skips", ...args];
    return spawnSync(process.execPath, command, { encoding: "utf8", cwd: root, env });
  }
  const control = run("--include", "only.test.js");
  assert.equal(control.status, 0, control.stderr || control.stdout);
  assert.equal(passesLiveGate(control.status, parseTapSummary(control.stdout), 1), true);
  const strict = run();
  assert.equal(strict.status, 1, strict.stderr || strict.stdout);
  const summary = parseTapSummary(strict.stdout);
  assert.equal(summary.tests, 4);
  assert.equal(summary.pass, 2);
  assert.equal(summary.skipped, 1);
  assert.equal(summary.todo, 1);
  assert.match(strict.stderr, /Live engine gate failed/);
  const missing = run("--include", "only.test.js", "--include", "missing.test.ts");
  assert.equal(missing.status, 1, missing.stderr || missing.stdout);
  assert.match(missing.stderr, /missing\.test\.ts/);
}

function checkTierIsolation() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-test-selection-"));
  const dir = path.join(root, "packages", "fixture");
  try {
    const header = [
      "// SPDX-License-Identifier: GPL-3.0-only",
      'import assert from "node:assert/strict";',
      'import { it, test } from "node:test";',
    ];
    const mixed = [
      ...header,
      'it("unit", () => assert.equal(process.env.POB2_ENGINE_DIR, undefined));',
      'it("[engine] real", () => assert.equal(process.env.POB2_ENGINE_DIR, "selected"));',
      'it("[engine-data] data", () => assert.fail("wrong tier"));',
      'it("[lua] harness", () => assert.fail("wrong tier"));',
    ].join("\n");
    const only = [...header, 'it("[engine] another", () => {});'].join("\n");
    fs.mkdirSync(path.join(dir, "test"), { recursive: true });
    fs.mkdirSync(path.join(dir, "dist/test"), { recursive: true });
    for (const [name, source] of [
      ["mixed", mixed],
      ["only", only],
      ["skipped", [...header, 'it.skip("[engine] unavailable", () => {});'].join("\n")],
      ["pending", [...header, 'test.todo(\n  "[engine] pending");'].join("\n")],
    ]) {
      fs.writeFileSync(path.join(dir, "test", `${name}.test.ts`), source);
      fs.writeFileSync(path.join(dir, "dist/test", `${name}.test.js`), source);
    }
    const env = { ...process.env, POB2_ENGINE_DIR: "selected" };
    delete env.POB4AGENTS2_TEST_ORIGINAL_ENV;
    checkStrictSelection(root, env);
    const commands = [
      [path.join(__dirname, "run-unit-tests.mjs"), "--test-reporter=tap"],
      [
        ...testArgs("engine"),
        "--test-reporter=tap",
        `--test-name-pattern=${tierPattern("engine")}`,
        "dist/test/mixed.test.js",
      ],
    ];
    for (const args of commands) {
      const run = spawnSync(process.execPath, args, { encoding: "utf8", cwd: dir, env });
      assert.equal(run.status, 0, run.stderr || run.stdout);
      assert.equal(passesLiveGate(run.status, parseTapSummary(run.stdout), 1), true, run.stdout);
      assert.doesNotMatch(run.stdout, /^1\.\.0$/m);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function runSelfTest() {
  checkTierIsolation();
  const mixed = caseCounts(
    [
      'it("uses hasRealEngine and a fake POB2_ENGINE_DIR", () => {});',
      '  it("[engine] integration", () => {});',
      '  it(\n    "[engine-data] catalog", () => {});',
      '  it("[lua] harness", () => {});',
      '// it("[engine] commented out", () => {});',
      'describe("[engine] suite title", () => {});',
    ].join("\n"),
  );
  assert.deepEqual(mixed, { unit: 1, engine: 1, "engine-data": 1, lua: 1 });
  assert.equal(liveCount(mixed), 3);
  assert.equal(liveCount(mixed, "engine"), 1);
  assert.deepEqual(
    caseCounts(
      [
        'test.skip("unit", () => {});',
        'test.only("[engine] focused", () => {});',
        'it . skip (\n  "[engine-data] missing", () => {});',
        'it.todo("[lua] pending");',
      ].join("\n"),
    ),
    mixed,
  );
  assert.equal(new RegExp(tierPattern("engine")).test("[engine-data] catalog"), false);
  const all = discoverLiveEngineTests(DEFAULT_POE2_ROOT);
  assert.ok(
    all.length >= 44,
    `Expected >= 44 discovered live-engine test files, got ${all.length}`,
  );
  for (const dir of new Set(all.map(({ relTs }) => relTs.split("/test/")[0]))) {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(DEFAULT_POE2_ROOT, dir, "package.json"), "utf8"),
    );
    assert.ok(
      manifest.scripts.test.includes("scripts/run-unit-tests.mjs"),
      `${dir} must filter engine cases out of unit runs`,
    );
  }
  const gem = discoverLiveEngineTests(DEFAULT_POE2_ROOT, {
    tier: "engine-data",
    include: ["gem_obtainability.test.js"],
  });
  assert.equal(gem.length, 1);
  assert.equal(gem[0].cases, 1);
  // The upstream shield suite mixes two real builds and one standalone Lua case.
  // Check each tier so an untagged file cannot silently leave the live gate.
  const shield = "timeless_zero_lut_shield.test.js";
  const timeless = discoverLiveEngineTests(DEFAULT_POE2_ROOT, {
    tier: "engine",
    include: [
      "timeless_tree_viz_cli_live.test.js",
      "timeless_tree_viz_live.test.js",
      "timeless_historic_limit_live.test.js",
      "timeless_import_live_engine.test.js",
      "timeless_kernels_live.test.js",
      shield,
    ],
  });
  assert.ok(timeless.reduce((n, entry) => n + entry.cases, 0) >= 9);
  const guard = discoverLiveEngineTests(DEFAULT_POE2_ROOT, { tier: "lua", include: [shield] });
  assert.ok(guard[0].cases >= 1);
  const rels = new Set(all.map((entry) => entry.relJs));
  for (const required of [
    "packages/lua-bridge/dist/test/live_engine_rpcs.test.js",
    "packages/lua-bridge/dist/test/live_engine_locale_and_gemling.test.js",
    "packages/lua-bridge/dist/test/switchable_tree_nodes.test.js",
    "packages/game-store/dist/test/gem_obtainability.test.js",
    "packages/analyzer/dist/test/item_skill_carry_shield.test.js",
    "packages/build-import/dist/test/wegame_engine_coverage_gate.test.js",
    "apps/cli/dist/test/split_personality_1_0_live_engine.test.js",
    "apps/cli/dist/test/class_i18n_1_0_live_engine.test.js",
  ]) {
    assert.equal(rels.has(required), true, `Expected ${required} in auto-discovered live tests`);
  }

  const filtered = discoverLiveEngineTests(DEFAULT_POE2_ROOT, {
    exclude: ["wegame_engine_coverage_gate.test.js"],
  });
  assert.equal(filtered.length, all.length - 1);
  assert.equal(
    filtered.some((entry) => entry.relJs.endsWith("wegame_engine_coverage_gate.test.js")),
    false,
  );

  const summary = parseTapSummary(
    "TAP version 13\r\n# tests 120\r\n# suites 46\r\n# pass 120\r\n# fail 0\r\n# cancelled 0\r\n# skipped 0\r\n# todo 0\r\n",
  );
  assert.deepEqual(summary, {
    tests: 120,
    suites: 46,
    pass: 120,
    fail: 0,
    cancelled: 0,
    skipped: 0,
    todo: 0,
  });
  assert.equal(passesLiveGate(0, summary, 120), true);
  assert.equal(passesLiveGate(0, summary, 121), false);
  assert.equal(passesLiveGate(1, summary, 120), false);
  for (const key of ["skipped", "cancelled", "todo", "fail"]) {
    assert.equal(passesLiveGate(0, { ...summary, pass: 119, [key]: 1 }, 120), false);
    assert.equal(passesLiveGate(0, { ...summary, [key]: -1 }, 120), false);
  }
  assert.equal(passesLiveGate(0, { ...summary, pass: 0, tests: 0 }, 0), false);

  console.log(
    `run-live-engine-tests self-test OK: discovered ${all.length} live-engine test files (${filtered.length} without wegame_engine_coverage_gate).`,
  );
}

async function runNodeTests(testFiles, options) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        ...testArgs("engine"),
        "--test-reporter=tap",
        `--test-name-pattern=${tierPattern(options.tier)}`,
        ...testFiles,
      ],
      {
        cwd: DEFAULT_POE2_ROOT,
        env: process.env,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    const stdoutChunks = [];
    child.stdout.on("data", (chunk) => {
      stdoutChunks.push(chunk);
      if (!options.noStdout) {
        process.stdout.write(chunk);
      }
    });
    child.stderr.on("data", (chunk) => {
      process.stderr.write(chunk);
    });
    child.on("error", reject);
    child.on("close", (code, signal) => {
      const tapText = Buffer.concat(stdoutChunks).toString("utf8");
      if (options.tapOut !== null) {
        fs.mkdirSync(path.dirname(path.resolve(options.tapOut)), { recursive: true });
        fs.writeFileSync(options.tapOut, tapText, "utf8");
      }
      resolve({ exitCode: code ?? (signal ? 1 : 0), tapText });
    });
  });
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.selfTest) {
    runSelfTest();
    return 0;
  }

  const discovered = discoverLiveEngineTests(DEFAULT_POE2_ROOT, opts);
  if (discovered.length === 0) {
    console.error("No live-engine test files discovered.");
    return 1;
  }
  if (opts.list) {
    for (const entry of discovered) {
      console.log(entry.relJs);
    }
    return 0;
  }

  const missingCompiled = discovered.filter(
    (entry) => !fs.existsSync(path.join(DEFAULT_POE2_ROOT, entry.relJs)),
  );
  if (missingCompiled.length > 0) {
    console.error(
      `Missing ${missingCompiled.length} compiled live-engine test file(s); run 'pnpm typecheck' first:\n${missingCompiled.map((e) => `  - ${e.relJs}`).join("\n")}`,
    );
    return 1;
  }

  for (const { relJs, cases } of discovered) {
    const compiled = fs.readFileSync(path.join(DEFAULT_POE2_ROOT, relJs), "utf8");
    if (liveCount(caseCounts(compiled), opts.tier) !== cases) {
      throw new Error(`Stale test declarations in ${relJs}. Run 'pnpm typecheck' first.`);
    }
  }
  const expected = discovered.reduce((n, entry) => n + entry.cases, 0);
  const jsFiles = discovered.map((entry) => entry.relJs);
  if (!opts.noStdout) {
    console.log(
      `Selected ${expected} ${opts.tier ?? "engine, engine-data and Lua"} cases in ${jsFiles.length} files.`,
    );
  }
  const { exitCode, tapText } = await runNodeTests(jsFiles, opts);
  const summary = parseTapSummary(tapText);
  if (!opts.noStdout) {
    console.log(
      `Live PoB2 engine summary (${jsFiles.length} files): pass=${summary.pass}, fail=${summary.fail}, skipped=${summary.skipped}, cancelled=${summary.cancelled}`,
    );
  }
  if (opts.requireZeroSkips) {
    if (!passesLiveGate(exitCode, summary, expected) || /^1\.\.0\r?$/m.test(tapText)) {
      console.error(
        `Live engine gate failed: expected every test to pass (${expected} cases), got exitCode=${exitCode}, tests=${summary.tests}, pass=${summary.pass}, fail=${summary.fail}, skipped=${summary.skipped}, cancelled=${summary.cancelled}, todo=${summary.todo}`,
      );
      return 1;
    }
    return 0;
  }
  return opts.allowFailure ? 0 : exitCode;
}

if (import.meta.main) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exitCode = 1;
    });
}
