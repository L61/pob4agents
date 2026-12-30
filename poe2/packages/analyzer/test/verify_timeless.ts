// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { loadTimelessCatalog } from "@pob4agents/game-store";
import { createTimelessRoller } from "@pob4agents/solvers";

// Optional exhaustive check. Hashes cover the concatenated uncompressed payloads
// (no headers) from PoB2 PR #3194 at the commit pinned in tools/data-pipeline.
// Nothing from the reference tables is fetched or needed at test time.
const catalog = loadTimelessCatalog();
const expected = {
  heroic: "51e3163dfc3c3f6b9be6831b90c4268aab13311139f1526f7b8084b913ffe65f",
  undying: "8ffce4d066c8ce646b4dd06c306f36edbdd6ca40d00b9fffcbd099635b7add23",
  overrides: "d274cb404cb4cd48a8914fb6b8904b3f1a2e77a872c67f071ae5c31c4c9c425d",
};
let total = 0;
for (const kind of ["heroic", "undying", "overrides"] as const) {
  const family = kind === "heroic" ? "heroic" : "undying";
  const { min, max } = catalog[family];
  const seedCount = max - min + 1;
  let count = 0;
  const hash = createHash("sha256");
  for (const { id: socketId, notables } of catalog.sockets) {
    const roller = createTimelessRoller(catalog, { family, socketId });
    const hidden = Uint16Array.from({ length: seedCount }, (_, i) => roller.hidden(min + i));
    if (kind === "overrides") {
      // TJO1 stores one zero-based position per first override in each seed row.
      const lines = catalog.overrides.map(({ id }) =>
        createTimelessRoller(catalog, { family, socketId, overrides: [id] }),
      );
      const data = new Uint8Array(seedCount * lines.length);
      let cursor = 0;
      for (const value of hidden) {
        for (const line of lines) {
          const [position] = line.positions(value);
          if (position === undefined) throw new Error("Missing first override");
          data[cursor++] = position;
        }
      }
      hash.update(data);
      count += data.length;
    } else {
      // TJL2 stores one-based pool indexes by original node ID, then by seed.
      for (const id of notables.map((n) => n.id).sort((a, b) => a - b)) {
        hash.update(Uint8Array.from(hidden, (value) => roller.rollIndex(id, value) + 1));
        count += seedCount;
      }
    }
  }
  assert.equal(hash.digest("hex"), expected[kind], kind);
  console.log(kind, count, "OK");
  total += count;
}
assert.equal(total, 70_598_500);
console.log(total, "verified");
