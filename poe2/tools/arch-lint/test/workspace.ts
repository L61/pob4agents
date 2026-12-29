// SPDX-License-Identifier: GPL-3.0-only
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function withTempWorkspace(
  files: Readonly<Record<string, string>>,
  fn: (rootDir: string) => void,
): void {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob4agents-arch-lint-"));
  try {
    for (const [relPath, content] of Object.entries(files)) {
      const fullPath = path.join(rootDir, relPath);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      fs.writeFileSync(fullPath, content, "utf8");
    }
    fn(rootDir);
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
}

export function makeManifest(
  name: string,
  deps: Readonly<Record<string, string>> = {},
  devDeps: Readonly<Record<string, string>> = {},
): string {
  return `${JSON.stringify({ name, version: "0.1.0", dependencies: deps, devDependencies: devDeps }, null, 2)}\n`;
}
