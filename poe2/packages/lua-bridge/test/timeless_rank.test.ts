// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { it, type TestContext } from "node:test";
import { isValidEngineDir } from "@pob4agents/lua-bridge";
import { runLuajitHarness } from "./live_engine_lua_harness.js";

// Exercise the real kernel with a small deterministic calculator. Deliberately
// use a WS3 node and a selected attribute that must survive every candidate.
const setup = `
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
local byId={
  override={id="override",dn="Overridden",sd={"override line"}},
  red={id="red",dn="Red",sd={"red"}}
}
for _,nd in ipairs(leg) do byId[nd.id]=nd end
local tree={jewelSlots={100,12},legion={nodes=leg,nodesById=byId,overrideIdsByName={overridden="override",red="red"}}}
-- Positions 31 and 32 are anoint-only and must never affect these trials.
data={
  readLUT=function(seed,sock,id,kind)
    assert(sock==12 and (id==21 or id==25) and kind==7)
    return "abyss_notable_1"
  end,
  readOverrideLUT=function(seed,sock,a,b,kind)
    assert(sock==12 and a=="override" and b=="red" and kind==7)
    if seed==79 then return 31,32 end
    if seed==81 then return 31,21 end
    return 21,31
  end
}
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
    return {jewelRadiusIndex=4,jewelData={conqueredBy={id=tonumber(text),conqueror={type="abyss",id=1}},
      conqueredNotableOverrides={"Overridden","Red"}}}
  end
}
local run=require("timeless_rank").rpc_handlers.eval_timeless
local function candidate(seed,effect)
  return {seed=seed,itemText=tostring(seed),replacements={effect,"abyss_notable_1"}}
end
local p={socketId=12,socketIndex=1,treeVersion="1_0",nodeIds={21,25},anointNodeIds={31,32},keystoneId="abyss_keystone_1",
  overrideIds={"override","red"},
  candidates={candidate(79,"abyss_notable_1"),candidate(80,"override"),candidate(81,"red"),candidate(82,"override")}}
`;

const script = String.raw`
local response=run(p)
assert(response.baseline.dps==100 and response.replacedItem=="Old Jewel")
assert(response.rows[1].dps==80 and response.rows[2].dps==90 and response.rows[2].tribute==8)
assert(response.rows[3].reason:find("Unmodelled") and response.rows[4].reason:find("calculator failure"))
assert(#response.allocatedNotables==1 and response.allocatedNotables[1]==21)
assert(spec.allocNodes[21]==nodes[21] and nodes[21].dn=="Original" and not nodes[21].conqueredBy)
assert(#nodes[22].sd==1 and not nodes[22].checked and #leg[1].sd==1 and slot.selItemId==1)
p.candidates={candidate(80,"override")}
p.candidates[1].replacements[2]="wrong"
assert(run(p).rows[1].reason:find("disagrees with the engine at node #25"))
p.candidates[1].replacements[2]="abyss_notable_1"
p.overrideIds={"red","override"}
assert(run(p).rows[1].reason:find("order differs"))
p.overrideIds={"override","red"}
local read=data.readLUT
data.readLUT=function() return nil end
assert(run(p).rows[1].reason:find("lookup unavailable"))
data.readLUT=nil
assert(run(p).unsupported:find("no compatible"))
data.readLUT=read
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

const anoint = String.raw`
-- The first override of 81 lands on anoint-only 31, the second on ordinary 21.
p.candidates={candidate(80,"override"),candidate(81,"red")}
local absent=run(p)
assert(absent.rows[1].dps==90 and absent.rows[2].reason:find("Unmodelled"))
nodes[31]=node(31,"Notable","Dark Entropy",0)
nodes[31].stringId="DeliriumAnoint_DarkEntropy"
nodes[32]=node(32,"Notable","Hidden",0)
nodes[32].isBlighted=true
local present=run(p)
assert(not present.unsupported,present.unsupported)
assert(present.rows[1].dps==90 and present.rows[2].reason:find("Unmodelled"))
assert(#present.allocatedNotables==1 and present.allocatedNotables[1]==21)
-- Neither a marker alone nor an expected ID alone is enough.
nodes[33]=node(33,"Notable","Unexpected",0)
assert(run(p).unsupported:find("radius"))
nodes[33].stringId="DeliriumAnoint_Other"
assert(run(p).unsupported:find("radius"))
nodes[33]=nil
nodes[31].stringId="ordinary"
assert(run(p).unsupported)
nodes[31].stringId="DeliriumAnoint_DarkEntropy"
nodes[31].type="Normal"
assert(run(p).unsupported)
nodes[31].type="Notable"
spec.allocNodes[31]=nodes[31]
assert(run(p).unsupported)
spec.allocNodes[31]=nil
nodes[25]=nil
assert(run(p).unsupported)
io.stdout:write(dkjson.encode({calls=calls}),"\n")
`;

const engineDir = process.env.POB2_ENGINE_DIR ?? process.env.POB2_ROOT ?? "";
function checkRank(t: TestContext, testScript: string, calls: number) {
  if (!engineDir || !isValidEngineDir(engineDir)) {
    t.skip("Set POB2_ENGINE_DIR to an installed PoB2 engine with the Lua harness runtime.");
    return;
  }
  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-rank-"));
  try {
    assert.equal(
      runLuajitHarness(engineDir, runtimeDir, "timeless", setup + testScript).calls,
      calls,
    );
  } finally {
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  }
}

it("[lua] evaluates only shadow nodes, preserves weapon set and attribute choices and rejects stale data", (t) => {
  checkRank(t, script, 3);
});

it("[lua] accepts known anoint-only notables in or out of radius and rejects unexpected nodes", (t) => {
  checkRank(t, anoint, 2);
});
