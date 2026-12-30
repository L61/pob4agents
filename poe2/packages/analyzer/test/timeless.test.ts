// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { describe, it } from "node:test";
import { createTransportWorkerAdapter, rankTimelessSeeds } from "@pob4agents/analyzer";
import { AppError, type BridgeTransport, isRecord, isUnknownArray, ok } from "@pob4agents/core";
import { loadTimelessCatalog } from "@pob4agents/game-store";
import { loadBundledOrEngineTreeLua, parseJewelSlotsFromLua } from "@pob4agents/lua-bridge";
import type { TimelessFamily, TimelessRankInput } from "@pob4agents/schema";
import { createTimelessRoller, searchTimelessSeeds } from "@pob4agents/solvers";
import { createStatefulMockBridge } from "./mock_bridge.js";

const catalog = loadTimelessCatalog();

function roller(family: TimelessFamily, socketId: number, overrides: readonly string[] = []) {
  return createTimelessRoller(catalog, { family, socketId, overrides });
}

describe("PoE2 1_0 Timeless Jewel reference records", () => {
  it("preserves the original table row even across unusable slots", () => {
    const tree = loadBundledOrEngineTreeLua({ preferBundled: true });
    assert.ok(tree);
    assert.equal(createHash("sha256").update(tree.text).digest("hex"), catalog.treeSha256);
    const slots = parseJewelSlotsFromLua(tree.text);
    assert.equal(slots.size, 68);
    for (const s of catalog.sockets) assert.equal(slots.get(s.index), s.id);
    assert.equal(catalog.sockets.length, 60);
    assert.throws(() => roller("heroic", 11184), AppError);
    assert.equal(
      catalog.undying.pool.some((p) => p.id === "abyss_notable_22"),
      false,
    );
  });

  // Digests taken directly from the three #3194 tables (bytes at first, second,
  // middle and last seed for every socket). Independent of the runtime generator.
  it("matches 11,000 upstream rolls across all sockets and all 25 override effects", () => {
    const base = { heroic: createHash("sha256"), undying: createHash("sha256") };
    const overrides = createHash("sha256");
    for (const socket of catalog.sockets) {
      const sorted = socket.notables.map((n) => n.id).sort((a, b) => a - b);
      for (const family of ["heroic", "undying"] as const) {
        const r = roller(family, socket.id);
        const { min, max } = r.family;
        for (const seed of [min, min + 1, (min + max) / 2, max]) {
          const h = r.hidden(seed);
          base[family].update(Uint8Array.from(sorted, (n) => r.rollIndex(n, h) + 1));
          if (family === "undying") {
            const positions = catalog.overrides.map((effect) => {
              const [pos] = roller(family, socket.id, [effect.id]).positions(h);
              assert.notEqual(pos, undefined);
              return pos ?? 255;
            });
            overrides.update(Uint8Array.from(positions));
          }
        }
      }
    }
    assert.equal(
      base.heroic.digest("hex"),
      "9400281c01f2a1fbde729a80e80dac40afa5b19442b7e4063fce33b31c85a128",
    );
    assert.equal(
      base.undying.digest("hex"),
      "dea06d6a75a6c0667eb5d101a6986de6560d8a75f7c669a8b890055572fd2748",
    );
    assert.equal(
      overrides.digest("hex"),
      "88e588c170ddd4b278ec4e9a6a293bea40f1af24f147e1c77cdc3d4e07f73c22",
    );
  });

  it("replays the six signed break values of the same jewel, and an observed replacement", () => {
    for (const [id, expected] of [
      [26725, 12545],
      [60735, 32675],
      [61834, -21986],
      [7960, -7487],
      [55190, -32132],
      [26196, 3179],
    ] as const) {
      assert.equal(roller("heroic", id).hidden(5998), expected & 65535);
    }
    const r = roller("heroic", 60735);
    assert.equal(
      r.predict(5998).notables.find((n) => n.nodeId === 61104)?.replacement,
      "Natural Energies",
    );
    // At weight 20,250 the word 4,294,964,915 must be rejected. Modulo gives Natural Energies.
    assert.equal(
      r.predict(1336).notables.find((n) => n.nodeId === 63585)?.replacement,
      "Survival Plan",
    );
  });

  it("keeps seed collisions, validates bounds and isolates the keystone", () => {
    const a = createTimelessRoller(catalog, {
      family: "heroic",
      socketId: 26725,
      conqueror: "Vorana",
    }).predict(100);
    const b = createTimelessRoller(catalog, {
      family: "heroic",
      socketId: 26725,
      conqueror: "Olroth",
    }).predict(100);
    assert.deepEqual(a.notables, b.notables);
    assert.equal(a.keystones[0]?.replacement, "Black Scythe Training");
    assert.equal(b.keystones[0]?.replacement, "Knightly Tenets");
    const r = roller("heroic", 21984);
    assert.equal(r.hidden(210), 63066);
    assert.deepEqual(r.predict(210).notables, r.predict(659).notables);
    const result = searchTimelessSeeds(r, {
      want: r.predict(210).notables.map((n) => `${n.nodeId}=${n.replacement}`),
    });
    assert.deepEqual(
      result.results.map((x) => x.seed),
      [210, 659],
    );
    for (const v of [0, 99, 8001, 1.25, Number.NaN]) assert.throws(() => r.predict(v), AppError);
    for (const v of [78, 30978]) assert.throws(() => roller("undying", 21984).predict(v), AppError);
  });

  it("replays 12 in-game Undying Hate records including line order, changing socket and signed values", () => {
    // vaisest/timeless_luts.py, 1.0.1 OVERRIDE_RECORDS. Targets are original graph IDs.
    const records: readonly (readonly [
      number,
      number,
      number,
      string,
      number,
      string?,
      number?,
    ])[] = [
      [60735, 20173, 29315, "Certain Hand", 9472, "Unburdened Shadow", 51213],
      [60735, 15242, 9986, "Kingslayer", 63086],
      [60735, 13908, -1992, "Kingslayer", 51213],
      [60735, 18204, 19337, "Enduring Threats", 27761],
      [60735, 27832, -11101, "Terse Curses", 19442, "Heightened Shadows", 36630],
      [60735, 15340, -5703, "Twisted Steel", 61104, "Unburdened Shadow", 9472],
      [60735, 15658, 18592, "Kingslayer", 36630],
      [60735, 7717, -25904, "Unsavored Feast", 55],
      [61834, 7717, 29476, "Unsavored Feast", 27417],
      [46882, 15340, -6661, "Twisted Steel", 32858, "Unburdened Shadow", 712],
      [32763, 15340, 2660, "Twisted Steel", 47270, "Unburdened Shadow", 42045],
      [21984, 15340, 20852, "Twisted Steel", 33229, "Unburdened Shadow", 55568],
    ];
    for (const [socket, seed, signed, line1, node1, line2, node2] of records) {
      const p = roller("undying", socket, line2 ? [line1, line2] : [line1]).predict(seed);
      assert.equal(p.hidden, signed & 65535);
      assert.equal(p.notables.find((n) => n.overrideLine === 1)?.nodeId, node1);
      assert.equal(p.notables.find((n) => n.overrideLine === 2)?.nodeId, node2);
    }
  });

  it("counts the entire seed range even when only the first override matches are returned", () => {
    const r = roller("undying", 60735, ["Certain Hand", "Unburdened Shadow"]);
    const result = searchTimelessSeeds(r, { want: ["9472=Certain Hand"], limit: 5 });
    assert.equal(result.totalMatches, 1947);
    assert.equal(result.totalSeeds, 30899);
    assert.equal(result.truncated, true);
    assert.equal(result.results.length, 5);
    for (const row of result.results) {
      assert.deepEqual(row.matchedNodes, [{ nodeId: 9472, replacement: "Certain Hand" }]);
      assert.equal(r.predict(row.seed).notables.find((n) => n.nodeId === 9472)?.overrideLine, 1);
    }
    const all = searchTimelessSeeds(r, { want: ["Certain Hand"], limit: 2 });
    assert.equal(all.totalMatches, 30899);
    assert.deepEqual(
      all.results.map((row) => row.seed),
      [79, 80],
    );
  });

  it("keeps blighted candidates in placement order but excludes them from usable hits", () => {
    const r = roller("undying", 41263, ["Spiritkeeper"]);
    assert.deepEqual(r.predict(95).inactiveOverrides, [
      { nodeId: 39568, name: "Spiritkeeper", overrideLine: 1 },
    ]);
    assert.ok(!r.predict(95).notables.some((n) => n.nodeId === 39568));
    assert.throws(
      () => searchTimelessSeeds(r, { want: ["Spiritkeeper"], nodeIds: [39568] }),
      AppError,
    );
    const pair = roller("undying", 63132, ["Spiritkeeper", "Certain Hand"]).predict(79);
    assert.equal(pair.notables.length, 2);
    assert.deepEqual(
      pair.notables.map((n) => n.overrideLine),
      [1, 2],
    );
    const oracle = roller("heroic", 34483);
    assert.throws(
      () => searchTimelessSeeds(oracle, { want: ["48549=War of Attrition"] }),
      AppError,
    );
    assert.ok(
      searchTimelessSeeds(oracle, {
        nodeIds: [48549],
        want: ["48549=War of Attrition"],
        limit: 7901,
      }).results.some((n) => n.seed === 6790),
    );
  });
});

const request: TimelessRankInput = {
  family: "heroic",
  socketId: 21984,
  seeds: [6790, 210],
  conqueror: "Medved",
  overrides: [],
  metric: "dps",
};
function trial(result: Record<string, unknown>) {
  const m = createStatefulMockBridge({ treeVersion: "1_0" });
  const before = structuredClone(m.getState());
  const captured: Record<string, unknown>[] = [];
  const transport: BridgeTransport = {
    ...m.transport,
    async request(req) {
      if (req.method !== "eval_timeless") return m.transport.request(req);
      captured.push({ ...req.params });
      m.getState().stats.Tribute = 88;
      if (result.fail) throw new Error("trial failed");
      return ok({ id: req.id, result, durationMs: 1 });
    },
  };
  const worker = createTransportWorkerAdapter(transport, {
    caps: { timelessRank: true, cowSnapshot: true, clearDerivedCache: true },
  });
  return {
    worker,
    captured,
    check() {
      assert.ok(m.calls.some((call) => call.method === "cow_restore"));
      assert.deepEqual(m.getState(), before);
    },
  };
}
const baseline = {
  dpsKey: "CombinedDPS",
  baseline: { dps: 75, ehp: 200 },
  allocatedNotables: [7782],
};
describe("Timeless ranking through the engine port", () => {
  it("uses comparable engine deltas and restores on success", async () => {
    const t = trial({
      ...baseline,
      rows: [
        { seed: 6790, dps: 100, ehp: 180 },
        { seed: 210, dps: 80, ehp: 220 },
      ],
    });
    const dps = await rankTimelessSeeds(t.worker, catalog, request);
    t.check();
    assert.equal(dps.verified, true);
    assert.equal(dps.results[0]?.deltaDps, 25);
    assert.equal(dps.results[0]?.deltaEhp, -20);
    assert.equal(dps.results[0]?.notables[0]?.replacement, "Sensible Precautions");
    const candidates = t.captured[0]?.candidates;
    assert.ok(isUnknownArray(candidates) && isRecord(candidates[0]));
    assert.match(String(candidates[0].itemText), /6790 songworthy deeds by the line of Medved/);
    const ehp = await rankTimelessSeeds(t.worker, catalog, { ...request, metric: "ehp" });
    t.check();
    assert.equal(ehp.results[0]?.seed, 210);
  });
  it("excludes missing metrics and never returns a bogus zero score", async () => {
    const t = trial({
      ...baseline,
      rows: [
        { seed: 6790, reason: "unparsed" },
        { seed: 210, dps: 20 },
      ],
    });
    const out = await rankTimelessSeeds(t.worker, catalog, request);
    assert.deepEqual(out.excluded, [{ seed: 6790, reason: "unparsed" }]);
    assert.equal(out.complete, false);
    assert.equal(out.results[0]?.deltaEhp, null);
    t.check();
  });
  it("fails on misaligned, unsupported and failed trials after restoring", async () => {
    for (const result of [
      { ...baseline, rows: [] },
      { unsupported: "Allocate this socket" },
      { fail: true },
    ]) {
      const t = trial(result);
      await assert.rejects(rankTimelessSeeds(t.worker, catalog, request));
      t.check();
    }
  });
});
