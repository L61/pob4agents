// SPDX-License-Identifier: GPL-3.0-only
import type { AnalyzerWorker } from "@pob4agents/analyzer";
import { type BridgeClient, normalizeSlotName } from "@pob4agents/lua-bridge";
import type { DaemonRpcHost, DaemonSlotRecord } from "../types.js";
import { requireBridgePool } from "./engine.js";
import { wrapBridgeClientAsAnalyzerWorker } from "./worker_bridge.js";

/** The record, worker, history and response revision all belong to the same locked build. */
export async function runAnalyzerOnSlot<T extends object>(
  host: DaemonRpcHost,
  rawTarget: string | undefined,
  run: (worker: AnalyzerWorker, client: BridgeClient, rec: DaemonSlotRecord) => Promise<T>,
): Promise<Record<string, unknown>> {
  const target = normalizeSlotName(rawTarget);
  // Reject an unknown slot before asking the pool to allocate a worker.
  if (!host.hasLoadedSlot(target)) host.requireLoadedSlot(target);
  const pool = requireBridgePool(host);
  return pool.runOnSlot(target, async (client) => {
    const rec = host.requireLoadedSlot(target);
    await host.ensureSlotRehydrated(target, client);
    const worker = wrapBridgeClientAsAnalyzerWorker(
      client,
      rec,
      host.engineDir,
      () => host.persistSlotsRecovery(),
      pool.getElasticReadonlyPool(),
    );
    const result = await run(worker, client, rec);
    return Object.fromEntries(Object.entries(result));
  });
}
