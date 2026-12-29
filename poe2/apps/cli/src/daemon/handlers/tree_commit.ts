// SPDX-License-Identifier: GPL-3.0-only
import {
  type AnalyzerWorker,
  evaluateRedTextGate,
  markSlotRedTextProbeDegraded,
  type RedTextGateDecision,
  recordSlotRedTextAck,
  refreshSlotRedTextGate,
} from "@pob4agents/analyzer";
import type { BridgeClient } from "@pob4agents/lua-bridge";
import type { RedTextGateSummary } from "@pob4agents/schema";
import { commitSlotSnapshot } from "../slot_state.js";
import type { DaemonRpcHost, DaemonSlotRecord } from "../types.js";

/** Both tree actions import their candidate first and report the gate of the accepted build. */
export async function commitTreeEdit(
  host: DaemonRpcHost,
  rec: DaemonSlotRecord,
  client: BridgeClient,
  worker: AnalyzerWorker,
  edit: {
    readonly beforeCode: string | null;
    readonly code: string;
    readonly buildInfo: Record<string, unknown>;
    readonly gate: RedTextGateSummary;
    readonly ack: string | undefined;
    readonly autonomous: boolean;
  },
): Promise<RedTextGateDecision> {
  commitSlotSnapshot(
    rec,
    { code: edit.code, sourceLabel: rec.sourceLabel, buildInfo: edit.buildInfo },
    { kind: "edit", beforeCode: edit.beforeCode },
    {
      client,
      replicas: host.getBridgePool()?.getElasticReadonlyPool(),
      persist: () => host.persistSlotsRecovery(),
    },
  );
  recordSlotRedTextAck(rec, edit.gate, edit.ack);
  const nextGate = await refreshSlotRedTextGate(rec, worker).catch(() => {
    markSlotRedTextProbeDegraded(rec);
    return { required: false, coreCount: 0, gateKey: null };
  });
  return evaluateRedTextGate(rec, nextGate, {
    ack: edit.ack,
    autonomous: edit.autonomous,
    expectedRev: rec.rev,
  });
}
