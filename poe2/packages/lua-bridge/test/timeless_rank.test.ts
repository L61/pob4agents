// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { it } from "node:test";
import { isValidEngineDir } from "@pob4agents/lua-bridge";
import { runLuajitHarness } from "./live_engine_lua_harness.js";

// Exercise the real kernel with a small deterministic calculator. Deliberately
// use a WS3 node and a selected attribute that must survive every candidate.
const script = String.raw`
local socket={ id=12, type="Socket" }
local function node(id, kind, name, mode)
  return { id=id, type=kind, dn=name, sd={name}, allocMode=mode, modList={name} }
end
local nodes={
  [21]=node(21,"Notable","Original",3),
  [22]=node(22,"Normal","Strength",0),
  [23]=node(23,"Normal","Normal",0),
  [24]=node(24,"Keystone","Keystone",0),
  [25]=node(25,"Notable","Not allocated",0)
}
socket.nodesInRadius={[4]=nodes}
local leg={
  {id="abyss_notable_1",dn="Base",sd={"base line"}},
  {id="abyss_keystone_1",dn="Flesh",sd={"keystone line"}},
  {id="abyss_small_tribute",dn="Tribute",sd={"+5 to Tribute"}}
}
local tree={jewelSlots={100,12},legion={nodes=leg}}
function tree:ProcessStats(n)
  n.modList={unpack(n.sd)}
  n.unknown=n.sd[1]=="red"
end
local spec={tree=tree,treeVersion="1_0",allocNodes={[12]=socket,[21]=nodes[21],[22]=nodes[22],[23]=nodes[23],[24]=nodes[24]}}
function spec:ReconnectNodeToClassStart(n) n.checked=true end
local slot={slotName="Jewel 12",selItemId=1}
local itemsTab={sockets={[12]=slot},items={{name="Old Jewel"}}}
function itemsTab:IsItemValidForSlot(item,name) return name=="Jewel 12" end
local build={spec=spec,itemsTab=itemsTab,calcsTab={}}
local calls=0
function build.calcsTab:GetMiscCalculator()
  return function(ov,full)
    assert(full and ov.repSlotName=="Jewel 12")
    local seen={}
    for n in pairs(ov.addNodes) do
      local orig=nodes[n.id]
      assert(n~=orig and n.allocMode==orig.allocMode and ov.removeNodes[orig])
      assert(n.sd~=orig.sd and n.modList~=orig.modList)
      seen[n.id]=n
    end
    assert(not seen[25] and seen[21].allocMode==3)
    assert(seen[24].dn=="Flesh" and seen[23].checked and seen[23].sd[1]=="+5 to Tribute")
    assert(seen[22].checked and seen[22].sd[1]=="Strength" and seen[22].sd[2]=="+3 to Tribute")
    calls=calls+1
    if calls==3 then error("calculator failure") end
    return { FullDPS=seen[21].dn=="Base" and 80 or 90,TotalEHP=12,Tribute=8}
  end,{FullDPS=100,CombinedDPS=50,TotalEHP=15}
end
package.loaded.pob_host={
  get_build=function() return build end,
  json_obj=function(t) return t end,
  with_batch_gc=function(f) return f(function() end) end,
  make_obj=function(kind,text)
    assert(kind=="Item")
    return {jewelRadiusIndex=4,jewelData={conqueredBy={id=tonumber(text),conqueror={type="abyss",id=1}}}}
  end
}
local run=require("timeless_rank").rpc_handlers.eval_timeless
local function candidate(seed,effect)
  return {seed=seed,itemText=tostring(seed),replacements={effect,"abyss_notable_1"}}
end
local p={socketId=12,socketIndex=1,treeVersion="1_0",nodeIds={21,25},keystoneId="abyss_keystone_1",
  overrides={{id="override",name="Overridden",stats={"override line"}},{id="red",name="Red",stats={"red"}}},
  candidates={candidate(79,"abyss_notable_1"),candidate(80,"override"),candidate(81,"red"),candidate(82,"override")}}
local response=run(p)
assert(response.baseline.dps==100 and response.replacedItem=="Old Jewel")
assert(response.rows[1].dps==80 and response.rows[2].dps==90 and response.rows[2].tribute==8)
assert(response.rows[3].reason:find("Unmodelled") and response.rows[4].reason:find("calculator failure"))
assert(#response.allocatedNotables==1 and response.allocatedNotables[1]==21)
assert(spec.allocNodes[21]==nodes[21] and nodes[21].dn=="Original" and not nodes[21].conqueredBy)
assert(#nodes[22].sd==1 and not nodes[22].checked and #leg[1].sd==1 and slot.selItemId==1)
itemsTab.items[1].jewelData={conqueredBy={}}
assert(run(p).unsupported:find("Historic"))
itemsTab.items[1].jewelData=nil
nodes[21].isGrantedPassive=true
assert(run(p).unsupported:find("item%-granted"))
nodes[21].isGrantedPassive=nil
build.calcsTab.mainEnv={grantedPassives={[21]=true}}
assert(run(p).unsupported:find("item%-granted"))
build.calcsTab.mainEnv=nil
p.socketIndex=2
assert(run(p).unsupported:find("tree"))
p.socketIndex=1
p.nodeIds={21}
assert(run(p).unsupported:find("radius"))
io.stdout:write(dkjson.encode({calls=calls}),"\n")
`;

const engineDir = process.env.POB2_ENGINE_DIR ?? process.env.POB2_ROOT ?? "";
it("[lua] evaluates only shadow nodes, preserves weapon set and attribute choices and rejects stale data", (t) => {
  if (!engineDir || !isValidEngineDir(engineDir)) {
    t.skip("Set POB2_ENGINE_DIR to an installed PoB2 engine with the Lua harness runtime.");
    return;
  }
  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-rank-"));
  try {
    assert.equal(runLuajitHarness(engineDir, runtimeDir, "timeless", script).calls, 3);
  } finally {
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  }
});
