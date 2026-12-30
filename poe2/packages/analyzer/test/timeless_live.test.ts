// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { it, type TestContext } from "node:test";
import { createBridgeClientWorkerAdapter, rankTimelessSeeds } from "@pob4agents/analyzer";
import { isRecord, xmlToShareCode } from "@pob4agents/core";
import { loadTimelessCatalog } from "@pob4agents/game-store";
import { BridgeClient, isValidEngineDir } from "@pob4agents/lua-bridge";
import { canonicalizePob2XmlDocument } from "../src/xml_canonical.js";

function witchBuild(nodes: string, gemLevel: number) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
<Build level="90" targetVersion="0_1" className="Witch" ascendClassName="None" mainSocketGroup="1"/>
<Tree activeSpec="1">
  <Spec treeVersion="1_0" classId="1" ascendClassId="0" nodes="${nodes}"><Sockets/></Spec>
</Tree>
<Skills activeSkillSet="1"><SkillSet id="1">
  <Skill enabled="true" mainActiveSkill="1"><Gem nameSpec="Spark" level="${gemLevel}" quality="20" enabled="true"/></Skill>
</SkillSet></Skills>
<Items activeItemSet="1"><ItemSet id="1"/></Items>
<Config activeConfigSet="1"><ConfigSet id="1" title="Default">
  <Input name="enemyPhysicalDamage" number="1000"/>
</ConfigSet></Config>
</PathOfBuilding2>`;
}

function equippedWitch(xml: string, socket: number, seed: number) {
  const item = `Rarity: UNIQUE
Heroic Tragedy
Timeless Jewel
Limited to: 1 Historic
Radius: Very Large
Implicits: 0
Remembrancing ${seed} songworthy deeds by the line of Vorana
Passives in radius are Conquered by the Kalguur
Historic`;
  return xml
    .replace("<Sockets/>", `<Sockets><Socket nodeId="${socket}" itemId="1"/></Sockets>`)
    .replace(
      '<ItemSet id="1"/>',
      `<Item id="1">\n${item}\n</Item><ItemSet id="1"><Slot name="Jewel ${socket}" itemId="1"/></ItemSet>`,
    );
}

const liveEngineDir = process.env.POB2_ENGINE_DIR ?? process.env.POB2_ROOT ?? "";
async function withWitch(
  t: TestContext,
  xml: string,
  check: (client: BridgeClient) => Promise<void>,
) {
  if (!liveEngineDir || !isValidEngineDir(liveEngineDir)) {
    t.skip("Set POB2_ENGINE_DIR to an installed PoB2 engine to verify the live ranking.");
    return;
  }
  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-timeless-"));
  const client = new BridgeClient({ engineDir: liveEngineDir, runtimeDir, slotName: "timeless" });
  try {
    await client.call("import_code", { code: xmlToShareCode(xml), mode: "replace" });
    await check(client);
  } finally {
    await client.close();
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  }
}

it("[engine] uses real PoB2 stats for differing seeds and restores the build", async (t) => {
  // tree route --class Witch --shared 21984,7782. Seed 468 gives Survival Plan twice.
  const witch = witchBuild(
    "3251,4059,4203,4810,7782,8569,8938,9485,10382,21984,25557,41029,42736,44871,46034,48736,48805,49046,54447,56216,60685,61905",
    20,
  );
  await withWitch(t, witch, async (client) => {
    const worker = createBridgeClientWorkerAdapter(client, { engineDir: liveEngineDir });
    const snapshot = async () => {
      const tree = await client.call("get_tree_state", {});
      const { xml } = await client.call("save_xml", {});
      assert.ok(typeof xml === "string" && xml.length > 0);
      return { tree, xml: canonicalizePob2XmlDocument(xml) };
    };
    const before = await snapshot();
    const out = await rankTimelessSeeds(worker, loadTimelessCatalog(), {
      family: "heroic",
      conqueror: "Vorana",
      socketId: 21984,
      seeds: [331, 468],
      overrides: [],
      metric: "ehp",
    });
    assert.equal(out.verified, true);
    assert.equal(out.applied, false);
    assert.deepEqual(out.excluded, []);
    assert.deepEqual(out.allocatedNotables, [4810, 7782]);
    assert.equal(out.results[0]?.seed, 468);
    const [best, other] = out.results;
    assert.ok(best && other && best.score > other.score);
    assert.deepEqual(await snapshot(), before);
    const dual = await rankTimelessSeeds(worker, loadTimelessCatalog(), {
      family: "undying",
      conqueror: "Amanamu",
      socketId: 21984,
      seeds: [82],
      overrides: ["Calloused Marrow", "Diabolical Opportunity"],
      metric: "ehp",
    });
    assert.deepEqual(
      dual.results[0]?.notables.map((n) => [n.nodeId, n.replacement, n.overrideLine]),
      [
        [7782, "Calloused Marrow", 1],
        [4810, "Diabolical Opportunity", 2],
      ],
    );
    assert.deepEqual(await snapshot(), before);
    // Independently load each jewel through the equipped-item path. A second
    // application of the same notable would preserve rank order but skew EHP.
    for (const row of out.results) {
      await client.call("import_code", {
        code: xmlToShareCode(equippedWitch(witch, 21984, row.seed)),
        mode: "replace",
      });
      const { stats: equipped } = await client.call("get_stats", {});
      assert.ok(isRecord(equipped) && row.dps !== undefined && row.ehp !== undefined);
      assert.equal(row.ehp, equipped.TotalEHP);
      assert.equal(row.dps, equipped[out.dpsKey]);
    }
  });
});

it("[engine] ranks socket 47055 with anoint-only Dark Entropy and matches equipped seed 6823", async (t) => {
  const witch = witchBuild(
    "4059,4203,5186,5335,6800,8569,9485,10382,14446,17602,25557,32438,41029,42736,44871,46034,47055,48736,49046,54447,56216,58022,59798,60685,61403",
    1,
  );
  await withWitch(t, witch, async (client) => {
    const before = await client.call("save_xml", {});
    const worker = createBridgeClientWorkerAdapter(client, { engineDir: liveEngineDir });
    const out = await rankTimelessSeeds(worker, loadTimelessCatalog(), {
      family: "heroic",
      conqueror: "Vorana",
      socketId: 47055,
      seeds: [6823],
      overrides: [],
      metric: "ehp",
    });
    const row = out.results[0];
    assert.ok(out.verified && !out.applied && out.complete && row && row.dps !== undefined);
    assert.deepEqual(out.allocatedNotables, [5335]);
    assert.equal(row.notables[0]?.replacement, "Survival Plan");
    assert.ok(out.baseline.ehp !== undefined && row.score > out.baseline.ehp);
    // Line 1 lands on Dark Entropy (20495). Line 2 must keep its position.
    const dual = await rankTimelessSeeds(worker, loadTimelessCatalog(), {
      family: "undying",
      conqueror: "Amanamu",
      socketId: 47055,
      seeds: [80],
      overrides: ["Ephemeral Contact", "Grim Grit"],
      metric: "ehp",
    });
    assert.deepEqual(
      dual.results[0]?.notables.map((n) => [n.nodeId, n.replacement, n.overrideLine]),
      [[5335, "Grim Grit", 2]],
    );
    assert.deepEqual(await client.call("save_xml", {}), before);
    await client.call("import_code", {
      code: xmlToShareCode(equippedWitch(witch, 47055, 6823)),
      mode: "replace",
    });
    const { stats } = await client.call("get_stats", {});
    assert.ok(isRecord(stats));
    assert.equal(row.score, stats.TotalEHP);
    assert.equal(row.dps, stats[out.dpsKey]);
  });
});
