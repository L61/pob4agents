// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { it } from "node:test";
import { createBridgeClientWorkerAdapter, rankTimelessSeeds } from "@pob4agents/analyzer";
import { xmlToShareCode } from "@pob4agents/core";
import { loadTimelessCatalog } from "@pob4agents/game-store";
import { BridgeClient, isValidEngineDir } from "@pob4agents/lua-bridge";
import { canonicalizePob2XmlDocument } from "../src/xml_canonical.js";

// Built from tree route --class Witch --shared 21984,7782. Both 4810 and
// 7782 are allocated. Seed 468 gives Survival Plan twice, seed 331 War Tactics twice.
const witch = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2>
<Build level="90" targetVersion="0_1" className="Witch" ascendClassName="None" mainSocketGroup="1"/>
<Tree activeSpec="1">
  <Spec treeVersion="1_0" classId="1" ascendClassId="0" nodes="3251,4059,4203,4810,7782,8569,8938,9485,10382,21984,25557,41029,42736,44871,46034,48736,48805,49046,54447,56216,60685,61905"/>
</Tree>
<Skills activeSkillSet="1"><SkillSet id="1">
  <Skill enabled="true" mainActiveSkill="1"><Gem nameSpec="Spark" level="20" quality="20" enabled="true"/></Skill>
</SkillSet></Skills>
<Items activeItemSet="1"><ItemSet id="1"/></Items>
<Config activeConfigSet="1"><ConfigSet id="1" title="Default">
  <Input name="enemyPhysicalDamage" number="1000"/>
</ConfigSet></Config>
</PathOfBuilding2>`;

const liveEngineDir = process.env.POB2_ENGINE_DIR ?? process.env.POB2_ROOT ?? "";
it("[engine] uses real PoB2 stats for differing seeds and restores the build", async (t) => {
  if (!liveEngineDir || !isValidEngineDir(liveEngineDir)) {
    t.skip("Set POB2_ENGINE_DIR to an installed PoB2 engine to verify the live ranking.");
    return;
  }
  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-timeless-"));
  const client = new BridgeClient({ engineDir: liveEngineDir, runtimeDir, slotName: "timeless" });
  try {
    await client.call("import_code", { code: xmlToShareCode(witch), mode: "replace" });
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
  } finally {
    await client.close();
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  }
});
