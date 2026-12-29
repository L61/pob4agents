// SPDX-License-Identifier: GPL-3.0-only

import {
  enforceSlotRedTextGate,
  ensureCodeAndXml,
  ensureSlotRedTextGate,
  exportBuildFromWorker,
  parseBuildInfoFromXml,
  parseWeaponSetIndex,
  stampRedTextGateDecision,
  stripWeaponSetFromBuildXml,
} from "@pob4agents/analyzer";
import { AppError, EXIT_CODES, GAME_ID, nonBlankString, xmlToShareCode } from "@pob4agents/core";
import { validateBuildXml } from "@pob4agents/game-data";
import { cleanPointsRecord, normalizeSlotName } from "@pob4agents/lua-bridge";
import type { DaemonRpcOutput } from "@pob4agents/schema";
import type { DaemonRpcHost } from "../types.js";
import { runAnalyzerOnSlot } from "./slot_worker.js";
import { commitTreeEdit } from "./tree_commit.js";

export async function handleTreeWeaponSetClearRpc(
  host: DaemonRpcHost,
  params: Readonly<DaemonRpcOutput<"tree_optimize">>,
): Promise<Record<string, unknown>> {
  const target = normalizeSlotName(nonBlankString(params.target));
  const rawWsNum = params.weaponSet ?? undefined;
  const rawWsStr = rawWsNum !== undefined ? String(Math.trunc(rawWsNum)) : "";
  const weaponSet = parseWeaponSetIndex(rawWsStr, "weaponSet");
  const apply = params.apply === true;
  const ack = nonBlankString(params.red_text_ack);
  const autonomous = params.autonomous === true;

  return runAnalyzerOnSlot(host, target, async (worker, client, rec) => {
    const gateRev = rec.rev;
    const gate = await ensureSlotRedTextGate(rec, worker);
    const decision = enforceSlotRedTextGate(rec, gate, { ack, autonomous, expectedRev: gateRev });

    const exported = await exportBuildFromWorker(client, {
      includeXml: true,
      fallbackCodeOrXml: rec.committedCode ?? "",
    });
    const sourceXml =
      exported.xml !== undefined && exported.xml.length > 0
        ? exported.xml
        : ensureCodeAndXml(exported.code).xml;

    const stripped = stripWeaponSetFromBuildXml(sourceXml, weaponSet);
    if (!stripped.changed) {
      throw new AppError(
        "POE2-NO-OP",
        "NoOp",
        `Weapon Set ${weaponSet} has no allocated passive nodes to clear (POE2-NO-OP).`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }

    if (!apply) {
      const payload = {
        ok: true,
        game: GAME_ID,
        mode: "weapon-set-clear",
        target,
        weaponSet,
        applied: false,
        dryRun: true,
        removedNodeCount: stripped.removedNodeIds.length,
        removedNodeIds: stripped.removedNodeIds,
        removedAttributeOverrideIds: stripped.removedAttributeOverrideIds,
        removedSocketNodeIds: stripped.removedSocketNodeIds,
        rev: rec.rev,
      };
      return stampRedTextGateDecision(payload, decision);
    }

    validateBuildXml(stripped.xml, { expectedGame: "poe2", sourceHint: "tree_weapon_set_clear" });
    const nextCode = xmlToShareCode(stripped.xml);

    // Downstream engine-first ordering: never mutate slot memory or undo stack before import succeeds.
    await client.call("import_code", { code: nextCode, mode: "replace" }, 35_000);
    const freshInfo = await client.call("get_build_info", {}).catch(() => ({}));
    const mergedBuildInfo: Record<string, unknown> = {
      ...parseBuildInfoFromXml(stripped.xml),
      ...freshInfo,
    };

    const beforeCode = exported.code.length > 0 ? exported.code : rec.committedCode;
    const postDecision = await commitTreeEdit(host, rec, client, worker, {
      beforeCode,
      code: nextCode,
      buildInfo: mergedBuildInfo,
      gate,
      ack,
      autonomous,
    });

    const payload = {
      ok: true,
      game: GAME_ID,
      mode: "weapon-set-clear",
      target,
      weaponSet,
      applied: true,
      dryRun: false,
      removedNodeCount: stripped.removedNodeIds.length,
      removedNodeIds: stripped.removedNodeIds,
      removedAttributeOverrideIds: stripped.removedAttributeOverrideIds,
      removedSocketNodeIds: stripped.removedSocketNodeIds,
      points: cleanPointsRecord(mergedBuildInfo.points),
      rev: rec.rev,
      undoDepth: rec.undoStack.length,
      redoDepth: rec.redoStack.length,
    };
    return stampRedTextGateDecision(payload, postDecision);
  });
}
