// SPDX-License-Identifier: GPL-3.0-only
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const ENGINE_TIERS = ["engine", "engine-data", "lua"];

/** Literal case tags work on every Node 26 release, including before node:test tag filters. */
export function tierPattern(tier) {
  return `^\\[(?:${tier ?? ENGINE_TIERS.join("|")})\\] `;
}

/** Inventory case declarations, never suite names, helper variables or engine paths. */
export function caseCounts(source) {
  const counts = { unit: 0, engine: 0, "engine-data": 0, lua: 0 };
  // Include modifiers even when every case in a file is skipped or pending.
  const calls =
    /^[ \t]*(?:await\s+)?(?:it|test)\s*(?:\.\s*(?:skip|todo|only)\s*)?\(\s*(?:["'`]\[(engine|engine-data|lua)\] )?/gm;
  for (const match of source.matchAll(calls)) counts[match[1] ?? "unit"] += 1;
  return counts;
}

export function liveCount(counts, tier) {
  if (tier !== undefined) return counts[tier];
  return ENGINE_TIERS.reduce((n, name) => n + counts[name], 0);
}

export function testArgs(mode = "unit") {
  const preload = pathToFileURL(path.resolve(import.meta.dirname, "../test-home.mjs"));
  if (mode !== "unit") preload.searchParams.set("tier", mode);
  return ["--import", preload.href, "--test"];
}

function main() {
  const files = [];
  for (const name of fs.readdirSync("test").sort()) {
    if (!name.endsWith(".test.ts")) continue;
    const counts = caseCounts(fs.readFileSync(path.join("test", name), "utf8"));
    // Node counts an entirely filtered file as a passing test. Omit it before launching.
    if (counts.unit === 0 && liveCount(counts) > 0) continue;
    files.push(path.join("dist", "test", name.replace(/\.ts$/, ".js")));
  }
  if (files.length === 0) throw new Error("No unit test files found.");
  const result = spawnSync(
    process.execPath,
    [...testArgs(), `--test-skip-pattern=${tierPattern()}`, ...process.argv.slice(2), ...files],
    { stdio: "inherit" },
  );
  if (result.error) throw result.error;
  return result.status ?? 1;
}

if (import.meta.main) process.exitCode = main();
