// SPDX-License-Identifier: GPL-3.0-only

import crypto from "node:crypto";
import { runExtremePipeline } from "@pob4agents/analyzer";
import type { Poe2DbPageLang } from "@pob4agents/build-import";
import { AppError, EXIT_CODES, nonBlankString, parseChangelogLang } from "@pob4agents/core";
import { normalizeSlotName } from "@pob4agents/lua-bridge";
import type { DaemonRpcHost } from "../types.js";
import { requireBridgePool } from "./engine.js";
import { runKeepingRev, wrapBridgeClientAsAnalyzerWorker } from "./worker_bridge.js";

function parseOptionalLang(raw: unknown): Poe2DbPageLang | undefined {
  if (typeof raw !== "string") {
    return undefined;
  }
  return parseChangelogLang(raw) ?? undefined;
}

export function registerExtremeRpcHandler(host: DaemonRpcHost): void {
  host.registerRpcHandler("extreme", async (params) => {
    const directSource = nonBlankString(params.source);
    const directSourceLabel = nonBlankString(params.source_label);
    const apply = params.apply === true;
    const applyTier = params.apply_tier ?? undefined;
    const exportFormats = params.export_formats?.length
      ? [...new Set(params.export_formats)]
      : undefined;
    const allocates = params.inject_allocates?.filter((value) => value.trim().length > 0);
    const offline = params.offline ?? (host.offline ? true : undefined);
    const realm = params.realm ?? undefined;
    const lang = parseOptionalLang(params.lang);

    if (offline === true && exportFormats !== undefined && exportFormats.includes("poe2db")) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "Cannot use '--export-format poe2db' while offline mode is active; poe2db sharing requires an outbound network request.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }

    const explicitTarget = nonBlankString(params.target);
    const ephemeralRequested = params.ephemeral_slot === true;
    if (explicitTarget !== undefined && ephemeralRequested) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "Cannot combine an explicit 'target' slot with 'ephemeral_slot=true'; omit 'target' for ephemeral execution or omit 'ephemeral_slot' to target an explicit slot.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    if (
      directSource !== undefined &&
      apply &&
      (explicitTarget === undefined || ephemeralRequested)
    ) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "Combining a direct build 'source' with 'apply=true' requires an explicit 'target' slot so the default 'main' slot is never overwritten unexpectedly.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }

    const useEphemeralSlot = directSource !== undefined && !apply && explicitTarget === undefined;
    const target = useEphemeralSlot
      ? normalizeSlotName(`extreme-tmp-${crypto.randomBytes(4).toString("hex")}`)
      : normalizeSlotName(explicitTarget);

    const profile = params.profile ?? undefined;
    const userOverrides = params.user_overrides ?? undefined;

    try {
      if (directSource !== undefined) {
        await host.loadIntoSlot({
          target,
          source: directSource,
          ...(directSourceLabel !== undefined ? { sourceLabel: directSourceLabel } : {}),
          ...(offline === true ? { offline: true } : {}),
        });
      }

      const rec = host.requireLoadedSlot(target);
      const pool = requireBridgePool(host);

      return await pool.runOnSlot(target, async (client) => {
        await host.ensureSlotRehydrated(target, client);
        const worker = wrapBridgeClientAsAnalyzerWorker(
          client,
          rec,
          host.engineDir,
          () => host.persistSlotsRecovery(),
          pool.getElasticReadonlyPool(),
        );
        const execute = () =>
          runExtremePipeline(worker, {
            targetSlot: target,
            profile,
            budgetDiv: params.budget_div ?? undefined,
            overcap: params.overcap ?? undefined,
            chaosFloor: params.chaos_floor ?? undefined,
            maxRounds: params.max_rounds ?? undefined,
            maxSeconds: params.max_seconds ?? undefined,
            injectAllocates: allocates?.length ? allocates : undefined,
            userOverrides,
            allowInGameUnverified: params.allow_in_game_unverified ?? undefined,
            outDir: nonBlankString(params.out_dir),
            exportFormats,
            full: params.full === true,
            apply,
            applyTier,
            realm,
            lang,
            env: host.getEnv(),
            offline,
            redTextAck: nonBlankString(params.red_text_ack),
            autonomous: params.autonomous === true,
            slotState: rec,
            engineDir: host.engineDir,
            assetsDir: host.assetsDir,
          });
        const output = apply ? await execute() : await runKeepingRev(rec, execute);
        return Object.fromEntries(Object.entries(output));
      });
    } finally {
      if (useEphemeralSlot) {
        await host.dropSlot?.(target).catch(() => null);
      }
    }
  });
}
