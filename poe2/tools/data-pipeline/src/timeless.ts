// SPDX-License-Identifier: GPL-3.0-only
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { POE2_VERY_LARGE_JEWEL_RADIUS_EFFECTIVE } from "@pob4agents/core";
import { resolveDefaultSsotDataDir } from "./assets/emit_ssot.js";
import { stageAndWriteSsotAssets } from "./assets/ssot_staging.js";
import { TOTAL_BUNDLE_BUDGET_BYTES } from "./guards.js";
import {
  isLuaTable,
  type LuaValue,
  luaStringArray,
  orderedLuaTableValues,
  parseLuaReturnTable,
} from "./lua/lua_reader.js";

// PathOfBuildingCommunity/PathOfBuilding-PoE2 #3194, src/Data/TimelessJewelData.
// Read only the TJO1 header. No seed results from the upstream lookup tables ship.
const source = "1a9ef1c4e23e980e0373954262e57c0fb64362bd";
const inputs = {
  "LegionPassives.lua": "a5b1b31ff5cb7746d475abcb895a2e9bce9cadb389f999d56bdf7c683a18efff",
  "UndyingHateOverrides.zip": "ed39a0fcac03dfbd33c6cb99fbaaaeedbd57a9e18dcdb35d56ba239ede88cb47",
};

function read(input: string, filename: keyof typeof inputs): Buffer {
  const data = fs.readFileSync(path.join(input, filename));
  if (createHash("sha256").update(data).digest("hex") !== inputs[filename]) {
    throw new Error(`Unexpected ${filename} (expected raw file from ${source})`);
  }
  return data;
}

function parseHeader(bytes: Buffer) {
  if (
    bytes.toString("ascii", 0, 4) !== "TJO1" ||
    bytes[4] !== 7 ||
    bytes.readUInt16LE(5) !== 79 ||
    bytes.readUInt16LE(7) !== 30977
  ) {
    throw new Error("Unexpected Undying Hate header");
  }
  let cursor = 9;
  const byte = () => bytes.readUInt8(cursor++);
  const word = () => {
    cursor += 2;
    return bytes.readUInt16LE(cursor - 2);
  };
  const overrides = Array.from({ length: byte() }, () => {
    const hash = word();
    const length = byte();
    cursor += length;
    return { hash, id: bytes.toString("utf8", cursor - length, cursor) };
  });
  const slots = Array.from({ length: byte() }, () => {
    const id = word();
    const hashBase = bytes.readUInt32LE(cursor);
    cursor += 4;
    const ids = Array.from({ length: byte() }, word);
    cursor += 4; // compressed payload length
    return { id, hashBase, ids };
  });
  return { overrides, slots };
}

function table(v: LuaValue | undefined) {
  if (!isLuaTable(v)) throw new Error("Expected a Lua data table");
  return v;
}

function number(v: LuaValue | undefined) {
  if (typeof v !== "number" || !Number.isFinite(v)) throw new Error("Expected a number");
  return v;
}

function name(v: LuaValue | undefined) {
  if (typeof v !== "string" || v.length === 0) throw new Error("Expected a name");
  return v;
}

// AlternatePassiveSkills.SpawnWeight, in game table order. A zero-weight entry consumes no draw.
function spawnWeight(id: string) {
  if (id.startsWith("abyss_notable_")) return id === "abyss_notable_22" ? 0 : 100;
  const index = Number(id.slice("kalguur_notable".length));
  if ([3, 13, 33].includes(index)) return 250;
  if ([1, 2, 4, 14, 15, 27, 35].includes(index)) return 1000;
  return 500;
}

function passives(lua: string, header: ReturnType<typeof parseHeader>) {
  const root = parseLuaReturnTable(lua).entries;
  const entries = (key: string) =>
    orderedLuaTableValues(table(root[key])).map((v) => table(v).entries);
  const node = (v: Readonly<Record<string, LuaValue>>) => ({
    id: name(v.id),
    name: name(v.dn),
    stats: luaStringArray(v.sd),
  });
  const nodes = entries("nodes").map(node);
  const overrides = entries("overrides").map((v) => ({ ...node(v), hash: number(v.hash) }));
  if (
    overrides.length !== header.overrides.length ||
    overrides.some(
      ({ id, hash }, i) => id !== header.overrides[i]?.id || hash !== header.overrides[i]?.hash,
    )
  ) {
    throw new Error("Override table disagrees with LegionPassives");
  }
  function family(type: 6 | 7, displayName: string, prefix: string, leaders: string[]) {
    const pool = nodes
      .filter((n) => n.id.startsWith(`${prefix}_notable`))
      .map((n) => ({ ...n, weight: spawnWeight(n.id) }))
      .filter((n) => n.weight > 0);
    const conquerors = leaders.map((leader, i) => {
      const keystone = nodes.find((n) => n.id === `${prefix}_keystone_${i + 1}`);
      if (!keystone) throw new Error(`Missing keystone for ${leader}`);
      return { leader, keystone };
    });
    if (pool.reduce((sum, n) => sum + n.weight, 0) !== (type === 6 ? 21250 : 2900)) {
      throw new Error("Unexpected weight sum");
    }
    return {
      type,
      name: displayName,
      min: type === 6 ? 100 : 79,
      max: type === 6 ? 8000 : 30977,
      pool,
      conquerors,
    };
  }
  return {
    heroic: family(6, "Heroic Tragedy", "kalguur", ["Vorana", "Medved", "Olroth"]),
    undying: family(7, "Undying Hate", "abyss", [
      "Amanamu",
      "Kulemak",
      "Kurgal",
      "Tecrod",
      "Ulaman",
    ]),
    overrides,
  };
}

function sockets(lua: string, header: ReturnType<typeof parseHeader>) {
  const root = parseLuaReturnTable(lua).entries;
  const constants = table(root.constants).entries;
  const radii = table(constants.orbitRadii).entries;
  const angles = table(constants.orbitAnglesByOrbit).entries;
  const groups = table(root.groups).entries;
  const slots = table(root.jewelSlots).entries;
  const nodes = new Map<number, ReturnType<typeof describe>>();
  function describe(n: Readonly<Record<string, LuaValue>>) {
    const group = table(groups[number(n.group)]).entries;
    const orbit = number(n.orbit) + 1;
    const radius = number(radii[orbit]);
    const angle = number(table(angles[orbit]).entries[number(n.orbitIndex) + 1]);
    const access = n.isBlighted ? "anoint" : n.unlockConstraint ? "conditional" : "normal";
    return {
      id: number(n.skill),
      name: name(n.name),
      access,
      x: number(group.x) + Math.sin(angle) * radius,
      y: number(group.y) - Math.cos(angle) * radius,
      socket:
        !!n.isJewelSocket && !n.noRadius && !n.containJewelSocket && n.name !== "Charm Socket",
      notable: n.isNotable === true && !n.isJewelSocket && !n.isKeystone,
      keystone: n.isKeystone === true,
    };
  }
  for (const entry of orderedLuaTableValues(table(root.nodes))) {
    const n = table(entry).entries;
    if (
      !n.group ||
      n.isMastery ||
      n.isOnlyImage ||
      n.isProxy ||
      n.ascendancyName ||
      !(n.isNotable || n.isJewelSocket || n.isKeystone)
    )
      continue;
    const desc = describe(n);
    nodes.set(desc.id, desc);
  }
  const ids = new Map(Object.entries(slots).map(([row, id]) => [number(id), Number(row) - 1]));
  const radiusSquared = POE2_VERY_LARGE_JEWEL_RADIUS_EFFECTIVE ** 2;
  return header.slots.map(({ id, hashBase, ids: candidates }) => {
    const socket = nodes.get(id);
    const index = ids.get(id);
    if (!socket?.socket || index === undefined) throw new Error(`Missing socket ${id}`);
    const nearby = [...nodes.values()].filter(
      (n) => !n.socket && (n.x - socket.x) ** 2 + (n.y - socket.y) ** 2 <= radiusSquared,
    );
    const eligible = new Map(nearby.filter((n) => n.notable).map((n) => [n.id, n]));
    if (eligible.size !== candidates.length) throw new Error(`Radius changed at socket ${id}`);
    // Preserve placement order including hidden nodes. Filter targets only after rolling.
    const notables = candidates.map((nodeId) => {
      const n = eligible.get(nodeId);
      if (!n) throw new Error(`Unexpected notable ${nodeId} in socket ${id}`);
      return { id: n.id, name: n.name, access: n.access };
    });
    const keystones = nearby.filter((n) => n.keystone).map((n) => ({ id: n.id, name: n.name }));
    return { id, index, hashBase, notables, keystones };
  });
}

const input = process.argv[2];
if (!input) throw new Error("Pass the directory containing the pinned upstream data files.");
const dir = resolveDefaultSsotDataDir();
const header = parseHeader(read(input, "UndyingHateOverrides.zip"));
const tree = gunzipSync(fs.readFileSync(path.join(dir, "tree_1_0.lua.gz")));
const payload = {
  source,
  treeVersion: "1_0",
  revision: 1,
  treeSha256: createHash("sha256").update(tree).digest("hex"),
  ...passives(read(input, "LegionPassives.lua").toString("utf8"), header),
  sockets: sockets(tree.toString("utf8"), header),
};
const fileName = "timeless_1_0.json.gz";
const output = stageAndWriteSsotAssets({
  absDataDir: dir,
  stagedPayloads: [{ fileName, destPath: path.join(dir, fileName), payload }],
  budgetBytes: TOTAL_BUNDLE_BUDGET_BYTES,
  budgetLabel: "timeless_1_0",
  write: true,
});
console.log(output);
