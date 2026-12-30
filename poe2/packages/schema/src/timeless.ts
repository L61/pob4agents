// SPDX-License-Identifier: GPL-3.0-only
import { z } from "zod";

// Catalog validation, RPC shortlists and the offline solver share the same family limits.
export const TIMELESS_FAMILIES = {
  heroic: { name: "Heroic Tragedy", min: 100, max: 8000, maxOverrides: 0 },
  undying: { name: "Undying Hate", min: 79, max: 30977, maxOverrides: 2 },
} as const;
export type TimelessFamily = keyof typeof TIMELESS_FAMILIES;

const nodeId = z.int().min(1).max(65535);
const namedNode = z.object({ id: nodeId, name: z.string().min(1) });
const original = namedNode.extend({ access: z.enum(["normal", "conditional", "anoint"]) });
const effect = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  stats: z.array(z.string().min(1)).min(1).readonly(),
});
const poolEntry = effect.extend({ weight: z.int().positive() });
const leader = z.object({ leader: z.string().min(1), keystone: effect });
const override = effect.extend({ hash: nodeId });
const socket = z
  .object({
    id: nodeId,
    index: z.int().min(0).max(67),
    hashBase: z.int().min(0).max(0xffffffff),
    notables: z.array(original).min(1).readonly(),
    keystones: z.array(namedNode).readonly(),
  })
  .refine((s) => new Set(s.notables.map((n) => n.id)).size === s.notables.length);

export const TimelessCatalogSchema = z
  .object({
    source: z.string().regex(/^[a-f0-9]{40}$/),
    treeVersion: z.literal("1_0"),
    treeSha256: z.string().regex(/^[a-f0-9]{64}$/),
    revision: z.literal(1),
    sockets: z.array(socket).length(60).readonly(),
    heroic: z.object({
      name: z.literal(TIMELESS_FAMILIES.heroic.name),
      type: z.literal(6),
      min: z.literal(TIMELESS_FAMILIES.heroic.min),
      max: z.literal(TIMELESS_FAMILIES.heroic.max),
      pool: z.array(poolEntry).length(37).readonly(),
      conquerors: z.array(leader).length(3).readonly(),
    }),
    undying: z.object({
      name: z.literal(TIMELESS_FAMILIES.undying.name),
      type: z.literal(7),
      min: z.literal(TIMELESS_FAMILIES.undying.min),
      max: z.literal(TIMELESS_FAMILIES.undying.max),
      pool: z.array(poolEntry).length(29).readonly(),
      conquerors: z.array(leader).length(5).readonly(),
    }),
    overrides: z.array(override).length(25).readonly(),
  })
  .refine(
    (t) =>
      new Set(t.sockets.map((s) => s.id)).size === t.sockets.length &&
      new Set(t.sockets.map((s) => s.index)).size === t.sockets.length,
  );

export type TimelessCatalog = z.infer<typeof TimelessCatalogSchema>;
export type TimelessSocket = TimelessCatalog["sockets"][number];
export type TimelessEffect = z.infer<typeof effect>;

// Explicit shortlist for a single engine request. Offline search has no such limit.
function rankRequest<F extends TimelessFamily>(family: F) {
  const { name, min, max, maxOverrides } = TIMELESS_FAMILIES[family];
  const range = `${name} seed must be an integer in [${min}, ${max}]`;
  const overrideLimit = maxOverrides
    ? `${name} allows at most ${maxOverrides} desecrated notable overrides`
    : "Only Undying Hate accepts desecrated notable overrides";
  const seed = z.int().min(min, range).max(max, range);
  const label = z.string().trim().min(1).max(160);
  return z.strictObject({
    family: z.literal(family),
    socketId: nodeId,
    conqueror: z.string().trim().min(1).max(64),
    overrides: z.array(label).max(maxOverrides, overrideLimit).readonly(),
    seeds: z
      .array(seed)
      .min(1)
      .max(256)
      .refine((seeds) => new Set(seeds).size === seeds.length, "Seeds must be distinct")
      .readonly(),
    metric: z.enum(["dps", "ehp"]),
  });
}

export const TimelessRankInputSchema = z
  .discriminatedUnion("family", [rankRequest("heroic"), rankRequest("undying")])
  .brand<"TimelessRankRequest">();
export type TimelessRankInput = z.input<typeof TimelessRankInputSchema>;
export type TimelessRankRequest = z.output<typeof TimelessRankInputSchema>;

const stats = z.object({
  dps: z.number().optional(),
  ehp: z.number().optional(),
  tribute: z.number().optional(),
});
export const TimelessBatchSchema = z.object({
  dpsKey: z.enum(["FullDPS", "CombinedDPS", "TotalDPS"]),
  baseline: stats,
  replacedItem: z.string().optional(),
  allocatedNotables: z.array(nodeId),
  rows: z.array(stats.extend({ seed: nodeId, reason: z.string().optional() })),
});
export type TimelessBatch = z.infer<typeof TimelessBatchSchema>;
