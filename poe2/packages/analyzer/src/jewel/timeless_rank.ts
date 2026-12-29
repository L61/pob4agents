// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, readNonBlankString } from "@pob4agents/core";
import { BuildTransaction, captureDigest, type EngineMethodParams } from "@pob4agents/lua-bridge";
import {
  type TimelessBatch,
  TimelessBatchSchema,
  type TimelessCatalog,
  type TimelessRankInput,
  TimelessRankInputSchema,
  type TimelessRankRequest,
} from "@pob4agents/schema";
import { createTimelessRoller, type TimelessRoller } from "@pob4agents/solvers";
import type { AnalyzerWorker } from "../worker_adapter.js";
import { canonicalizePob2XmlDocument } from "../xml_canonical.js";

function engineError(message: string): never {
  throw new AppError("POE2-BRIDGE-ERROR", "BridgeError", message, {
    exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
  });
}

// All displayed strings come from the pinned catalog. Desecrated notables are
// applied by the kernel after rolling, not parsed as free-form item modifiers.
function jewelText(roller: TimelessRoller, leader: string, seed: number) {
  return [
    "Rarity: UNIQUE",
    roller.family.name,
    "Timeless Jewel",
    "Limited to: 1 Historic",
    "Radius: Very Large",
    "Implicits: 0",
    ...(roller.family.type === 6
      ? [
          `Remembrancing ${seed} songworthy deeds by the line of ${leader}`,
          "Passives in radius are Conquered by the Kalguur",
        ]
      : [
          `Glorifying the defilement of ${seed} souls in tribute to ${leader}`,
          "Passives in radius are Conquered by the Abyssals",
        ]),
    "Historic",
  ].join("\n");
}

function delta(after: number | undefined, before: number | undefined) {
  return after === undefined || before === undefined ? null : after - before;
}

function rankRows(batch: TimelessBatch, request: TimelessRankInput, roller: TimelessRoller) {
  const { baseline, allocatedNotables, rows } = batch;
  const { metric, seeds } = request;
  if (rows.length !== seeds.length || rows.some((row, i) => row.seed !== seeds[i]))
    engineError("Incomplete or misaligned Timeless Jewel results.");
  if (baseline[metric] === undefined)
    engineError(`Engine did not report finite baseline ${metric}.`);
  const selected = new Set(allocatedNotables);
  if (
    selected.size !== allocatedNotables.length ||
    allocatedNotables.some(
      (id) => !roller.socket.notables.some((n) => n.id === id && n.access !== "anoint"),
    )
  ) {
    engineError("Timeless Jewel results reference unexpected allocated nodes.");
  }
  const excluded: Array<{ seed: number; reason: string }> = [];
  const results = rows.flatMap((row) => {
    const score = row[metric];
    if (row.reason || score === undefined) {
      excluded.push({ seed: row.seed, reason: row.reason ?? `No finite ${metric}` });
      return [];
    }
    const notables = roller.predict(row.seed).notables.filter((n) => selected.has(n.nodeId));
    return [
      {
        ...row,
        score,
        deltaDps: delta(row.dps, baseline.dps),
        deltaEhp: delta(row.ehp, baseline.ehp),
        notables,
      },
    ];
  });
  if (!results.length)
    engineError(`No rankable Timeless Jewel candidates. ${excluded[0]?.reason ?? ""}`);
  results.sort((a, b) => b.score - a.score || a.seed - b.seed);
  return {
    metric,
    dpsKey: batch.dpsKey,
    baseline,
    allocatedNotables,
    replacedItem: batch.replacedItem ?? null,
    totalSeeds: seeds.length,
    complete: !excluded.length,
    excluded,
    results,
  };
}

export async function rankTimelessSeeds(
  worker: AnalyzerWorker,
  catalog: TimelessCatalog,
  input: TimelessRankInput,
) {
  const parsed = TimelessRankInputSchema.safeParse(input);
  if (!parsed.success)
    throw new AppError(
      "POE2-INVALID-ARGS",
      "InvalidArgs",
      "Invalid Timeless Jewel ranking request.",
    );
  return prepareTimelessRank(catalog, parsed.data)(worker);
}

/** Resolve a validated shortlist against the catalog before taking a build slot lock. */
export function prepareTimelessRank(catalog: TimelessCatalog, request: TimelessRankRequest) {
  const roller = createTimelessRoller(catalog, request);
  const { conqueror, socket } = roller;
  if (!conqueror)
    throw new AppError("POE2-INVALID-ARGS", "InvalidArgs", "Ranking requires a conqueror.");
  // PassiveTree excludes blighted nodes from nodesInRadius. They are still part
  // of the game's desecration placement order, so only filter after prediction.
  const nodeIds = socket.notables.filter((n) => n.access !== "anoint").map((n) => n.id);
  return async (worker: AnalyzerWorker) => {
    if (!worker.getCaps().timelessRank)
      engineError("This engine runner does not support Timeless Jewel ranking.");
    const { detail, restoreFallback } = await evaluateBatch(worker, {
      treeVersion: catalog.treeVersion,
      socketId: socket.id,
      socketIndex: socket.index,
      nodeIds,
      keystoneId: conqueror.keystone.id,
      overrides: roller.overrides,
      candidates: request.seeds.map((seed) => ({
        seed,
        itemText: jewelText(roller, conqueror.leader, seed),
        replacements: roller.predict(seed).notables.map((n) => n.id),
      })),
    });
    const unsupported = readNonBlankString(detail, "unsupported");
    if (unsupported) throw new AppError("POE2-INVALID-ARGS", "InvalidArgs", unsupported);
    const batch = TimelessBatchSchema.safeParse(detail);
    if (!batch.success) engineError("Malformed Timeless Jewel results from the engine.");
    return {
      source: "PoB2",
      applied: false,
      verified: true,
      restoreFallback,
      ...rankRows(batch.data, request, roller),
    };
  };
}

async function buildXml(worker: AnalyzerWorker) {
  const xml = readNonBlankString(await worker.call("save_xml", {}), "xml");
  if (!xml) engineError("Timeless Jewel ranking requires a readable build XML export.");
  return xml;
}

async function evaluateBatch(worker: AnalyzerWorker, params: EngineMethodParams["eval_timeless"]) {
  const before = await captureDigest(worker);
  const originalXml = await buildXml(worker);
  const tx = new BuildTransaction(worker);
  await tx.begin(before);
  // A failed evaluation can also fail to roll back. Never expose the trial
  // through export or a later read. The slot rehydrates from its committed code.
  async function restore() {
    try {
      const check = await tx.rollbackVerified(before);
      if (!check.verified) engineError("Timeless Jewel trial could not verify the restored build.");
      // Equal stats alone cannot detect a changed inactive weapon set, item or note.
      const restoredXml = await buildXml(worker);
      if (
        restoredXml !== originalXml &&
        canonicalizePob2XmlDocument(restoredXml) !== canonicalizePob2XmlDocument(originalXml)
      ) {
        engineError("Timeless Jewel trial changed the restored build XML.");
      }
      return check.fallback;
    } catch (error) {
      worker.hasLoadedBuild = false;
      throw error;
    }
  }

  let detail: Record<string, unknown>;
  let restoreFallback: string | undefined;
  try {
    detail = await worker.call("eval_timeless", params, 120_000);
  } finally {
    restoreFallback = await restore();
  }
  return { detail, restoreFallback };
}
