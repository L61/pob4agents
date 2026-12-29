// SPDX-License-Identifier: GPL-3.0-only
import {
  type AnalyzerWorker,
  createBridgeClientWorkerAdapter,
  type SlotHistoryAdapter,
} from "@pob4agents/analyzer";
import { readOptionalString } from "@pob4agents/core";
import type {
  BridgeClient,
  ElasticBuildSnapshotProvider,
  ElasticReadonlyPool,
} from "@pob4agents/lua-bridge";
import { commitSlotSnapshot, type SlotCommitEffects } from "../slot_state.js";
import type { DaemonSlotRecord } from "../types.js";

function createSlotHistoryBridge(
  rec: DaemonSlotRecord,
  effects: SlotCommitEffects,
): SlotHistoryAdapter {
  return {
    slotName: rec.slotName,
    recordCommit(beforeCode, afterCode) {
      commitSlotSnapshot(
        rec,
        { code: afterCode ?? "", sourceLabel: rec.sourceLabel, buildInfo: rec.buildInfo },
        { kind: "edit", beforeCode },
        effects,
      );
    },
    getDepths() {
      return {
        undoDepth: rec.undoStack.length,
        redoDepth: rec.redoStack.length,
      };
    },
    getRevision() {
      return rec.rev;
    },
  };
}

export function createSlotElasticSnapshotProvider(
  client: BridgeClient,
  rec: DaemonSlotRecord,
): ElasticBuildSnapshotProvider {
  return async () => {
    const locale = client.getLocale();
    if (
      client.isCleanSinceRecord() &&
      rec.committedCode !== null &&
      rec.committedCode.length > 0 &&
      client.lastGoodCode === rec.committedCode
    ) {
      return {
        slotName: rec.slotName,
        buildRevision: rec.rev,
        code: rec.committedCode,
        ...(locale !== undefined ? { locale } : {}),
      };
    }
    const exported = await client.call("export_code", {}, 15_000).catch(() => null);
    const liveCode = exported !== null ? readOptionalString(exported, "code") : undefined;
    if (liveCode !== undefined && liveCode.length > 0) {
      return {
        slotName: rec.slotName,
        buildRevision: rec.rev,
        code: liveCode,
        ...(locale !== undefined ? { locale } : {}),
      };
    }
    if (rec.committedCode !== null && rec.committedCode.length > 0) {
      return {
        slotName: rec.slotName,
        buildRevision: rec.rev,
        code: rec.committedCode,
        ...(locale !== undefined ? { locale } : {}),
      };
    }
    return null;
  };
}

export function wrapBridgeClientAsAnalyzerWorker(
  client: BridgeClient,
  rec: DaemonSlotRecord,
  engineDir: string,
  persist: () => void,
  elasticPool?: ElasticReadonlyPool | null,
): AnalyzerWorker {
  const effectivePool = elasticPool ?? null;
  return createBridgeClientWorkerAdapter(client, {
    engineDir,
    slotHistory: createSlotHistoryBridge(rec, { client, replicas: effectivePool, persist }),
    ...(effectivePool !== null
      ? {
          elasticPool: effectivePool,
          snapshotProvider: createSlotElasticSnapshotProvider(client, rec),
        }
      : {}),
  });
}
