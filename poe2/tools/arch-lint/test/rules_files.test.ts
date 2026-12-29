// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runArchLint } from "../src/runner.js";
import { makeManifest, withTempWorkspace } from "./workspace.js";

function cycleSites(files: Readonly<Record<string, string>>): string[] {
  const prefix = "packages/market/src/";
  const sites: string[] = [];
  withTempWorkspace(
    {
      "packages/market/package.json": makeManifest("@pob4agents/market"),
      ...Object.fromEntries(Object.entries(files).map(([file, text]) => [prefix + file, text])),
    },
    (root) => {
      const report = runArchLint(root);
      assert.deepEqual(
        report.violations.filter((v) => v.rule === "type-safety"),
        [],
      );
      for (const finding of report.violations.filter((v) => v.rule === "file-cycles")) {
        sites.push(`${finding.file.slice(prefix.length)}:${finding.line}`);
      }
    },
  );
  return sites;
}

describe("file-cycles", () => {
  it("finds same-folder runtime cycles through named re-exports and mixed imports", () => {
    assert.deepEqual(
      cycleSites({
        "group/rules.ts": 'export const rule = 1;\nexport { inspect } from "./xml.js";',
        "group/xml.ts":
          'import { type Constraint, rule } from "./rules.js";\nexport const inspect = () => rule;',
      }),
      ["group/rules.ts:2", "group/xml.ts:1"],
    );
  });

  it("checks root barrels, directory indexes and direct self-imports", () => {
    assert.deepEqual(
      cycleSites({
        "index.ts": 'export * from "./sub";',
        "sub/index.ts": 'import "../index.js";',
        "self.ts": 'import "./self.js";',
        "other.ts": 'import type { Helper } from "./self.js";',
      }),
      ["index.ts:1", "self.ts:1", "sub/index.ts:1"],
    );
  });

  it("keeps type-only edges, lazy imports and test code out of the runtime graph", () => {
    assert.deepEqual(
      cycleSites({
        "a.ts": 'import "./b.js";\nimport "./b.test.js";',
        "b.ts": [
          'import type { T } from "./a.js";',
          'import { type U } from "./a.js";',
          'export type { T } from "./a.js";',
          'export { type U } from "./a.js";',
          'export const lazy = () => import("./a.js");',
          'export function later() { return require("./a.js"); }',
        ].join("\n"),
        "b.test.ts": 'import "./a.js";',
      }),
      [],
    );
  });

  it("tracks a top-level require without confusing other workspaces", () => {
    assert.deepEqual(
      cycleSites({
        "first.ts": 'const entry = require("./second.js");',
        "second.ts": 'import "./first.js";',
      }),
      ["first.ts:1", "second.ts:1"],
    );
  });
});

it("charges the same byte budget for LF and CRLF and counts UTF-8 bytes", () => {
  const comment = `//${"界".repeat(7900)}`;
  const lines = [comment, ...Array.from({ length: 170 }, () => "")];
  withTempWorkspace(
    {
      "packages/core/package.json": makeManifest("@pob4agents/core"),
      "packages/core/src/lf.ts": lines.join("\n"),
      "packages/core/src/crlf.ts": lines.join("\r\n"),
      "packages/core/src/exact.ts": [comment, ...Array.from({ length: 149 }, () => "")].join(
        "\r\n",
      ),
    },
    (root) => {
      const hits = runArchLint(root).violations.filter((v) => v.rule === "code-budget");
      assert.deepEqual(
        hits.map((v) => v.file),
        ["packages/core/src/crlf.ts", "packages/core/src/lf.ts"],
      );
      for (const hit of hits) assert.match(hit.message, /24042 bytes with CRLF/);
    },
  );
});
