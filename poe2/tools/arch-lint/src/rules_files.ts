// SPDX-License-Identifier: GPL-3.0-only
import path from "node:path";
import type { ExtractedImport } from "./rules_ast.js";
import { stronglyConnected } from "./rules_folders.js";
import type { ArchViolation, WorkspacePackage } from "./types.js";

/** Map emitted NodeNext specifiers back to the files that actually exist in this workspace. */
function resolveSource(
  files: ReadonlySet<string>,
  ws: WorkspacePackage,
  file: string,
  specifier: string,
): string | undefined {
  const src = `${ws.relDir}/src/`;
  let target: string;
  if (specifier.startsWith(".")) {
    target = path.posix.join(path.posix.dirname(file), specifier);
  } else if (specifier === ws.name || specifier.startsWith(`${ws.name}/`)) {
    target = path.posix.join(src, specifier.slice(ws.name.length + 1) || "index");
  } else {
    return undefined;
  }
  if (!target.startsWith(src)) return undefined;
  const stem = target.replace(/\.(?:[cm]?js|jsx)$/, "");
  const suffixes = target.endsWith(".mjs")
    ? [".mts"]
    : target.endsWith(".cjs")
      ? [".cts"]
      : [".ts", ".tsx", "/index.ts", "/index.tsx"];
  return [target, ...suffixes.map((ext) => stem + ext)].find((name) => files.has(name));
}

/** Static file cycles include src/index.ts and same-folder edges that a folder graph cannot see. */
export class FileGraph {
  private readonly graph = new Map<string, Set<string>>();
  private readonly sites = new Map<string, ExtractedImport>();
  constructor(private readonly files: ReadonlySet<string>) {}

  addImports(ws: WorkspacePackage, file: string, imports: readonly ExtractedImport[]): void {
    if (!file.startsWith(`${ws.relDir}/src/`) || file.endsWith(".d.ts")) return;
    for (const imp of imports) {
      if (!imp.eager) continue;
      const target = resolveSource(this.files, ws, file, imp.specifier);
      if (target === undefined) continue;
      let outgoing = this.graph.get(file);
      if (!outgoing) {
        outgoing = new Set();
        this.graph.set(file, outgoing);
      }
      const key = `${file}\0${target}`;
      if (!outgoing.has(target)) this.sites.set(key, imp);
      outgoing.add(target);
    }
  }

  check(): ArchViolation[] {
    const violations: ArchViolation[] = [];
    for (const component of stronglyConnected(this.graph)) {
      const members = new Set(component);
      for (const file of component) {
        for (const target of this.graph.get(file) ?? []) {
          if (!members.has(target)) continue;
          const site = this.sites.get(`${file}\0${target}`);
          if (site === undefined) continue;
          violations.push({
            rule: "file-cycles",
            file,
            line: site.line,
            message: `Runtime import '${site.specifier}' resolves to ${target} and participates in a cycle.`,
            fix: "Import a leaf module directly or extract shared definitions. Use import type for types.",
          });
        }
      }
    }
    return violations;
  }
}
