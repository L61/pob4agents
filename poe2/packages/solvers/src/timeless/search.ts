// SPDX-License-Identifier: GPL-3.0-only
import { echoArg } from "@pob4agents/core";
import { invalidTimeless, type TimelessRoller, timelessKey } from "./roll.js";

export interface TimelessSearch {
  /** A repeated name requires distinct hits. "123=Name" pins one hit to that node. */
  readonly want: readonly string[];
  /** Explicit focus, e.g. nodes actually allocated by an Oracle. */
  readonly nodeIds?: readonly number[] | undefined;
  readonly limit?: number | undefined;
}

export interface TimelessMatch {
  readonly seed: number;
  readonly hidden: number;
  readonly hits: number;
  readonly matchedNodes: readonly { nodeId: number; replacement: string }[];
}

function focusPositions(roller: TimelessRoller, nodeIds: readonly number[] | undefined) {
  const nodes = roller.socket.notables;
  if (!nodeIds) return nodes.flatMap((n, i) => (n.access === "normal" ? [i] : []));
  const ids = new Set(nodeIds);
  if (!ids.size || ids.size !== nodeIds.length)
    invalidTimeless("Specify a non-empty list of distinct original node IDs.");
  return nodeIds.map((id) => {
    const position = nodes.findIndex((n) => n.id === id);
    if (position < 0 || nodes[position]?.access === "anoint")
      invalidTimeless(`Node ${id} is not a selectable notable in this socket.`);
    return position;
  });
}

function compileFilters(
  roller: TimelessRoller,
  options: TimelessSearch,
  positions: readonly number[],
) {
  if (!options.want.length) invalidTimeless("Specify at least one replacement notable.");
  const nodes = roller.socket.notables;
  const pinned = new Map<number, string>();
  const counts = new Map<string, number>();
  for (const term of options.want) {
    const fixed = /^(\d+)\s*=(.+)$/.exec(term.trim());
    const name = timelessKey(fixed?.[2] ?? term);
    const effect = roller.effects.find(
      (e) => timelessKey(e.name) === name || timelessKey(e.id) === name,
    );
    if (!effect)
      invalidTimeless(
        `Unknown or inactive replacement '${echoArg(term)}'. See 'pob2 timeless list'.`,
      );
    if (fixed) {
      const position = nodes.findIndex((n) => n.id === Number(fixed[1]));
      if (!positions.includes(position))
        invalidTimeless(`Pinned node is outside the selected notables: ${fixed[1]}`);
      if (pinned.has(position)) invalidTimeless("Only one replacement may be pinned per node.");
      pinned.set(position, effect.id);
    }
    counts.set(effect.id, (counts.get(effect.id) ?? 0) + 1);
  }
  const requested = [...counts.keys()];
  return {
    pinned,
    required: [...counts.values()],
    buckets: roller.effects.map((e) => requested.indexOf(e.id)),
  };
}

export function searchTimelessSeeds(roller: TimelessRoller, options: TimelessSearch) {
  const { family, socket, effects } = roller;
  const limit = options.limit ?? 20;
  const seedCount = family.max - family.min + 1;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > seedCount)
    invalidTimeless(`Limit must be between 1 and ${seedCount}.`);
  const positions = focusPositions(roller, options.nodeIds);
  const { pinned, required, buckets } = compileFilters(roller, options, positions);
  const tally = new Uint16Array(required.length);
  const onlyOverrides = !buckets.slice(0, family.pool.length).some((index) => index >= 0);
  // Each hit count receives seeds in ascending order. Later seeds in a full
  // group can only affect the total, never the requested page of matches.
  const byHits: TimelessMatch[][] = Array.from({ length: positions.length + 1 }, () => []);
  let totalMatches = 0;
  // Pin checks first. Rolling a node is independent of traversal order.
  const order = [...pinned.keys(), ...positions.filter((i) => !pinned.has(i))];
  const byPosition = new Int32Array(socket.notables.length);
  if (options.want.length <= positions.length) {
    seeds: for (let seed = family.min; seed <= family.max; seed++) {
      const hidden = roller.hidden(seed);
      const placed = roller.positions(hidden);
      tally.fill(0);
      let hits = 0;
      for (const i of order) {
        const index =
          onlyOverrides && !placed.includes(i) ? -1 : roller.finalIndex(i, hidden, placed);
        const pin = pinned.get(i);
        if (pin !== undefined && effects[index]?.id !== pin) continue seeds;
        byPosition[i] = index;
        const bucket = buckets[index] ?? -1;
        if (bucket >= 0) {
          tally[bucket] = (tally[bucket] ?? 0) + 1;
          hits++;
        }
      }
      for (let i = 0; i < required.length; i++) {
        if ((tally[i] ?? 0) < (required[i] ?? 0)) continue seeds;
      }
      totalMatches++;
      const group = byHits[hits];
      if (!group || group.length >= limit) continue;
      const matchedNodes = positions.flatMap((i) => {
        const n = socket.notables[i];
        const index = byPosition[i] ?? -1;
        const e = effects[index];
        return n && e && (buckets[index] ?? -1) >= 0 ? [{ nodeId: n.id, replacement: e.name }] : [];
      });
      group.push({ seed, hidden, hits, matchedNodes });
    }
  }
  return {
    consideredNodeIds: positions.flatMap((i) => socket.notables[i]?.id ?? []),
    totalSeeds: seedCount,
    totalMatches,
    truncated: totalMatches > limit,
    results: byHits.reverse().flat().slice(0, limit),
  };
}
