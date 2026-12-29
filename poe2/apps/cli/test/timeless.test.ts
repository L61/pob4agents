// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { AppError, isRecord, isUnknownArray } from "@pob4agents/core";
import { decodeTrade2Shortlink, loadTrade2MetaBundle } from "@pob4agents/market";
import { DaemonManager } from "@pob4agents/pob2-cli";
import { captureCli } from "./support/cli.js";

async function run(args: readonly string[], status = 0) {
  const result = await captureCli(["timeless", ...args, "--offline", "--json"]);
  assert.equal(result.code, status, result.stdout + result.stderr);
  const value: unknown = JSON.parse(result.stdout);
  assert.ok(isRecord(value));
  assert.equal(value.game, "poe2");
  assert.equal(value.ok, status === 0);
  return value;
}

describe("pob2 timeless", () => {
  it("discovers slot IDs, family-specific pools and 25 distinct overrides", async () => {
    const data = await run(["list", "不朽恨意", "--socket", "60735"]);
    assert.ok(isUnknownArray(data.jewels) && isRecord(data.jewels[0]));
    const [jewel] = data.jewels;
    assert.equal(jewel.name, "Undying Hate");
    assert.ok(isUnknownArray(jewel.pool) && jewel.pool.length === 29);
    assert.ok(isUnknownArray(jewel.overrides) && jewel.overrides.length === 25);
    assert.ok(isUnknownArray(data.sockets) && isRecord(data.sockets[0]));
    assert.equal(data.sockets[0].socketIndex, 4);
    assert.ok(isUnknownArray(data.sockets[0].notables) && data.sockets[0].notables.length === 16);
  });

  it("matches the six seed-6790 outcomes and preserves JSON field projection", async () => {
    const args = ["predict", "英雄的悲歌", "--socket", "21984", "--seed", "6790"];
    const data = await run(args);
    assert.equal(data.hidden, 17962);
    assert.equal(data.socketIndex, 20);
    assert.ok(isUnknownArray(data.notables));
    assert.deepEqual(
      Object.fromEntries(data.notables.filter(isRecord).map((n) => [n.nodeId, n.replacement])),
      {
        4810: "Survival Plan",
        7782: "Sensible Precautions",
        26563: "Steel Bastion",
        33229: "Spider's Lesson",
        35564: "Born of Middengard",
        55568: "Firedancer",
      },
    );
    const projection = await run([...args, "--fields", "seed,hidden"]);
    assert.equal(projection.hidden, 17962);
    assert.equal(projection.notables, undefined);
    const human = await captureCli(["timeless", ...args], {
      env: { POB2_LANG: "zh-CN", POB2_OFFLINE: "1" },
    });
    assert.match(human.stdout, /7782.*Sensible Precautions/);
    assert.match(human.stdout, /17962/);
  });

  it("ranks exact counts, pins original graph IDs and keeps unique hit requirements", async () => {
    const query = [
      "search",
      "heroic",
      "--socket",
      "21984",
      "--want",
      "Natural Energies",
      "--want",
      "Natural Energies",
    ];
    const result = await run([...query, "--limit", "1"]);
    assert.equal(result.totalSeeds, 7901);
    assert.equal(result.totalMatches, 251);
    assert.equal(result.truncated, true);
    assert.ok(
      isUnknownArray(result.results) && result.results.length === 1 && isRecord(result.results[0]),
    );
    assert.equal(result.results[0].seed, 663);
    assert.equal(result.results[0].hits, 3);
    const none = await run([...query, "--nodes", "7782"]);
    assert.equal(none.totalMatches, 0);
    const pin = await run([
      "search",
      "heroic",
      "--socket",
      "60735",
      "--nodes",
      "61104,27761",
      "--want",
      "61104=Natural Energies",
      "--want",
      "kalguur_notable35",
      "--limit",
      "25",
    ]);
    assert.equal(pin.totalMatches, 24);
    assert.ok(
      isUnknownArray(pin.results) && pin.results.some((r) => isRecord(r) && r.seed === 5998),
    );
  });

  it("keeps override order and produces only exact, securable Trade2 links in each realm", async () => {
    for (const [realm, host] of [
      ["cn", "poe.game.qq.com"],
      ["tw", "pathofexile.tw"],
      ["intl", "pathofexile.com"],
    ] as const) {
      const data = await run([
        "predict",
        "undying",
        "--socket",
        "60735",
        "--seed",
        "20173",
        "--conqueror",
        "amanamu",
        "--override",
        "Certain Hand",
        "--override",
        "Unburdened Shadow",
        "--trade",
        "--realm",
        realm,
      ]);
      assert.ok(isUnknownArray(data.notables));
      const nodes = data.notables.filter(isRecord);
      assert.equal(nodes.find((n) => n.overrideLine === 1)?.nodeId, 9472);
      assert.equal(nodes.find((n) => n.overrideLine === 2)?.nodeId, 51213);
      assert.equal(data.hidden, 29315);
      assert.ok(isUnknownArray(data.warnings) && data.warnings.length > 0);
      assert.ok(typeof data.tradeUrl === "string");
      assert.ok(new URL(data.tradeUrl).hostname.endsWith(host));
      const { query } = decodeTrade2Shortlink(data.tradeUrl);
      assert.equal(query.status.option, "securable");
      assert.equal(query.stats?.[0]?.filters[0]?.id, "explicit.stat_3418580811|24");
      assert.deepEqual(query.stats?.[0]?.filters[0]?.value, { min: 20173, max: 20173 });
    }
  });

  it("resolves all eight leaders against each realm's exact Trade2 option and printed seed", async () => {
    for (const [realm, names] of [
      ["intl", ["Vorana", "Medved", "Olroth", "Amanamu", "Kulemak", "Kurgal", "Tecrod", "Ulaman"]],
      [
        "cn",
        ["沃拉娜", "梅德维德", "欧罗什", "阿曼娜姆", "库勒马克", "古加尔", "特克罗", "乌拉曼"],
      ],
      [
        "tw",
        ["沃拉娜", "梅德偉", "奧爾羅斯", "阿姆納姆", "骷髏馬克", "柯戈", "特克羅德", "烏拉曼"],
      ],
    ] as const) {
      const meta = await loadTrade2MetaBundle(realm, { offline: true });
      for (const [i, name] of names.entries()) {
        const seed = i < 3 ? 8000 : 30977;
        const data = await run([
          "predict",
          i < 3 ? "heroic" : "undying",
          "--socket",
          "21984",
          "--seed",
          String(seed),
          "--conqueror",
          name,
          "--trade",
          "--realm",
          realm,
        ]);
        assert.ok(typeof data.tradeUrl === "string");
        const { query } = decodeTrade2Shortlink(data.tradeUrl);
        const filter = query.stats?.[0]?.filters[0];
        assert.equal(filter?.id, `explicit.stat_3418580811|${21 + i}`);
        assert.deepEqual(filter?.value, { min: seed, max: seed });
        assert.ok(filter && meta.statTextById.get(filter.id)?.includes(name));
        assert.equal(query.status.option, "securable");
      }
    }
  });

  it("checks the rank RPC payload before opening a slot and requires a loaded build", async (t) => {
    const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-timeless-rpc-"));
    const manager = new DaemonManager({
      token: "t".repeat(64),
      runtimeDir,
      engineDir: runtimeDir,
      offline: true,
      env: { POB2_RUNTIME_DIR: runtimeDir },
    });
    try {
      const request = {
        family: "heroic",
        socketId: 21984,
        conqueror: "Vorana",
        seeds: [331, 468],
        metric: "dps",
        overrides: [],
      };
      const slotLookup = t.mock.method(manager, "hasLoadedSlot");
      for (const params of [
        { request, apply: true },
        { request: { ...request, apply: true } },
        { request: { ...request, seeds: [331, 331] } },
        { request: { ...request, seeds: [] } },
        { request: { ...request, seeds: [99] } },
        { request: { ...request, seeds: [8001] } },
        { request: { ...request, family: "undying", conqueror: "Amanamu", seeds: [30978] } },
        { request: { ...request, overrides: ["Certain Hand"] } },
        { request: { ...request, metric: "bad" } },
      ]) {
        await assert.rejects(
          manager.dispatch("timeless_rank", params),
          (err: unknown) =>
            err instanceof AppError &&
            err.code === "POE2-INVALID-ARGS" &&
            err.message.includes("timeless_rank"),
        );
      }
      for (const bad of [
        { socketId: 11184 },
        { conqueror: "Amanamu" },
        { family: "undying", conqueror: "Amanamu", overrides: ["unknown notable"] },
      ]) {
        await assert.rejects(
          manager.dispatch("timeless_rank", { request: { ...request, ...bad } }),
          (err: unknown) => err instanceof AppError && err.code === "POE2-INVALID-ARGS",
        );
      }
      assert.equal(slotLookup.mock.callCount(), 0);
      await assert.rejects(
        manager.dispatch("timeless_rank", { target: "compare", request }),
        /compare.*no build loaded/,
      );
    } finally {
      await manager.shutdownAll();
      fs.rmSync(runtimeDir, { recursive: true, force: true });
    }
  });

  it("reports the family range for seeds outside the node ID range", async () => {
    for (const [family, leader, bounds] of [
      ["heroic", "Vorana", "[100, 8000]"],
      ["undying", "Amanamu", "[79, 30977]"],
    ] as const) {
      const args = [family, "--socket", "21984", "--conqueror", leader];
      for (const argv of [
        ["rank", ...args, "--seeds", "331,0"],
        ["predict", ...args, "--seed", "65536"],
      ]) {
        const res = await run(argv, 1);
        assert.equal(res.code, "POE2-INVALID-ARGS");
        assert.ok(String(res.error).includes(bounds), String(res.error));
      }
    }
  });

  it("refuses illegal sockets, seeds, families, target effects and live arguments before starting a daemon", async () => {
    const base = ["predict", "heroic", "--socket", "21984", "--seed", "100"];
    const search = ["search", "undying", "--socket", "21984"];
    const rank = ["rank", "heroic", "--socket", "21984", "--conqueror", "Medved"];
    for (const argv of [
      ["list", "--socket", "11184"],
      ["predict", "unknown"],
      ["predict", "heroic", "--seed", "3"],
      [...base, "--conqueror", "Kurgal"],
      [...base, "--trade"],
      [...base, "--override", "Spiritkeeper"],
      [...base, "--realm", "intl"],
      [...base, "--seed", "8001"],
      [...search, "--want", "Buried Animosity"],
      [...search, "--want", "Spiritkeeper"],
      [...search, "--want", "Hollow Bones", "--nodes", "12"],
      [...search, "--want", "Hollow Bones", "--nodes", "7782,7782"],
      [...search, "--want", "Hollow Bones", "--limit", "0"],
      [...search, "--want", "7782=Hollow Bones", "--want", "7782=Creature of Magic"],
      [...search, "--want", "Hollow Bones", "--override", "bad"],
      [...rank, "--seeds", "100,100"],
      [...rank, "--seeds", "100,3"],
      [...rank, "--seeds", "8001"],
      [...rank, "--seeds", "100", "--apply"],
      [...rank, "--seeds", "100", "--override", "Certain Hand"],
      ["rank", "undying", "--socket", "21984", "--conqueror", "Amanamu", "--seeds", "30978"],
      [...rank, "--seeds", "100", "--metric", "fake"],
    ]) {
      const res = await run(argv, 1);
      assert.equal(res.code, "POE2-INVALID-ARGS", argv.join(" "));
    }
  });
});
