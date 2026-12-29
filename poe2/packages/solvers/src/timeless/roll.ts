// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, echoArg, foldHan } from "@pob4agents/core";
import {
  TIMELESS_FAMILIES,
  type TimelessCatalog,
  type TimelessFamily,
  type TimelessSocket,
} from "@pob4agents/schema";
import { TimelessRandom } from "./random.js";

export function invalidTimeless(message: string): never {
  throw new AppError("POE2-INVALID-ARGS", "InvalidArgs", message, {
    exitCode: EXIT_CODES.INVALID_ARGS,
  });
}

export function timelessKey(s: string): string {
  return foldHan(s.trim())
    .toLowerCase()
    .replace(/[\s-]+/g, " ");
}

export function resolveTimelessFamily(value: string): TimelessFamily {
  const key = timelessKey(value);
  if (["heroic", "heroic tragedy", "英雄的悲歌", "英勇悲剧", "英雄悲剧", "6"].includes(key))
    return "heroic";
  if (["undying", "undying hate", "不朽之恨", "不朽恨意", "永生之恨", "7"].includes(key))
    return "undying";
  return invalidTimeless(`Unknown jewel '${echoArg(value)}'. Use heroic or undying.`);
}

export interface TimelessOptions {
  readonly family: TimelessFamily;
  readonly socketId: number;
  readonly conqueror?: string | undefined;
  /** In item order. These overwrite rolled notables, never enter the base pool. */
  readonly overrides?: readonly string[] | undefined;
}

type Override = TimelessCatalog["overrides"][number];

// Same eight leader options as the bundled CN and TW Trade2 snapshots.
const localizedLeaders = new Map<string, string>();
for (const [en, cn, tw] of [
  ["Vorana", "沃拉娜", "沃拉娜"],
  ["Medved", "梅德维德", "梅德偉"],
  ["Olroth", "欧罗什", "奧爾羅斯"],
  ["Amanamu", "阿曼娜姆", "阿姆納姆"],
  ["Kulemak", "库勒马克", "骷髏馬克"],
  ["Kurgal", "古加尔", "柯戈"],
  ["Tecrod", "特克罗", "特克羅德"],
  ["Ulaman", "乌拉曼", "烏拉曼"],
] as const) {
  for (const name of [en, cn, tw]) localizedLeaders.set(timelessKey(name), en);
}

function resolveOverrides(
  catalog: TimelessCatalog,
  options: TimelessOptions,
  socket: TimelessSocket,
) {
  const labels = options.overrides ?? [];
  const { maxOverrides } = TIMELESS_FAMILIES[options.family];
  if (labels.length && !maxOverrides)
    invalidTimeless("Only Undying Hate accepts desecrated notable overrides.");
  if (labels.length > Math.min(maxOverrides, socket.notables.length))
    invalidTimeless("Too many desecrated notable overrides for this socket.");
  return labels.map((label) => {
    const key = timelessKey(label);
    const effect = catalog.overrides.find((n) =>
      [n.name, n.id, String(n.hash)].some((x) => timelessKey(x) === key),
    );
    if (!effect) return invalidTimeless(`Unknown desecrated notable '${echoArg(label)}'.`);
    return effect;
  });
}

// Placement uses the original, distance-ordered candidate list, even when search
// is restricted to allocated nodes. Only the first override draws a random word.
export function overridePositions(
  socket: TimelessSocket,
  hidden: number,
  overrides: readonly Override[],
  rng: TimelessRandom,
): number[] {
  const first = overrides[0];
  if (!first) return [];
  const n = socket.notables.length;
  const near = socket.notables[0],
    far = socket.notables[n - 1];
  if (!near || !far) return invalidTimeless("Empty override candidate list.");
  const hash = (socket.hashBase + first.hash) >>> 0;
  rng.reset(hash, hidden, near.id & 1 ? far.id : socket.id);
  const start = rng.below(n);
  const second = overrides[1];
  if (!second || n < 2) return [start];
  const offset = n === 2 ? 1 : 1 + (((hash + second.hash) >>> 0) % (n - 2));
  return [start, (start + offset) % n];
}

export function createTimelessRoller(catalog: TimelessCatalog, options: TimelessOptions) {
  const family = catalog[options.family];
  const socket = catalog.sockets.find((s) => s.id === options.socketId);
  if (!socket)
    return invalidTimeless(
      "Expected a radius jewel socket ID on tree 1_0. See 'pob2 timeless list'.",
    );
  const selected = options.conqueror;
  const conqueror =
    selected === undefined
      ? undefined
      : family.conquerors.find((c) => c.leader === localizedLeaders.get(timelessKey(selected)));
  if (selected !== undefined && !conqueror) {
    const names = family.conquerors.map((c) => c.leader).join(", ");
    invalidTimeless(`Invalid conqueror for ${family.name}. Expected ${names}.`);
  }
  const overrides = resolveOverrides(catalog, options, socket);
  const { index: socketIndex, notables: originals, keystones: originalKeystones } = socket;
  const rng = new TimelessRandom();
  let sum = 0;
  const draws = family.pool.map((n) => {
    sum += n.weight;
    return { weight: n.weight, total: sum, limit: 2 ** 32 - (2 ** 32 % sum) };
  });

  function hidden(seed: number): number {
    if (!Number.isInteger(seed) || seed < family.min || seed > family.max) {
      return invalidTimeless(
        `${family.name} seed must be an integer in [${family.min}, ${family.max}].`,
      );
    }
    rng.reset(seed, family.type, catalog.revision, socketIndex);
    return (rng.word() & 0xffff) ^ 0x8000;
  }
  function rollIndex(nodeId: number, value: number): number {
    rng.reset(nodeId, value, 12345);
    rng.below(101);
    let chosen = 0;
    let index = 0;
    for (const draw of draws) {
      if (rng.below(draw.total, draw.limit) < draw.weight) chosen = index;
      index++;
    }
    return chosen;
  }

  const positions = (value: number) => overridePositions(socket, value, overrides, rng);
  const effects = [...family.pool, ...overrides];
  function finalIndex(position: number, value: number, placed: readonly number[]): number {
    const override = placed.indexOf(position);
    if (override !== -1) return family.pool.length + override;
    const original = originals[position];
    if (!original) return invalidTimeless("Invalid notable position.");
    return rollIndex(original.id, value);
  }
  function predict(seed: number) {
    const value = hidden(seed);
    const placed = positions(value);
    const inactiveOverrides: { nodeId: number; name: string; overrideLine: number }[] = [];
    const notables = originals.flatMap((node, i) => {
      const overrideIndex = placed.indexOf(i);
      if (node.access === "anoint") {
        const effect = overrides[overrideIndex];
        if (effect)
          inactiveOverrides.push({
            nodeId: node.id,
            name: effect.name,
            overrideLine: overrideIndex + 1,
          });
        return [];
      }
      const index = rollIndex(node.id, value);
      const base = family.pool[index];
      if (!base) return invalidTimeless("Invalid base roll.");
      const replacement = overrides[overrideIndex] ?? base;
      return [
        {
          nodeId: node.id,
          original: node.name,
          access: node.access,
          replacement: replacement.name,
          id: replacement.id,
          stats: replacement.stats,
          ...(overrideIndex >= 0
            ? { overwritten: base.name, overrideLine: overrideIndex + 1 }
            : {}),
        },
      ];
    });
    const keystones = originalKeystones.map((n) => ({
      nodeId: n.id,
      original: n.name,
      replacement: conqueror?.keystone.name ?? null,
      stats: conqueror?.keystone.stats ?? [],
    }));
    return { seed, hidden: value, notables, keystones, inactiveOverrides };
  }
  return {
    family,
    socket,
    conqueror,
    overrides,
    effects,
    hidden,
    rollIndex,
    positions,
    finalIndex,
    predict,
  };
}

export type TimelessRoller = ReturnType<typeof createTimelessRoller>;
export type TimelessPrediction = ReturnType<TimelessRoller["predict"]>;
