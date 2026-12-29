// SPDX-License-Identifier: GPL-3.0-only

import { rankBuildSupports, validateConfigOverridesRecord } from "@pob4agents/analyzer";
import { AppError, EXIT_CODES, nonBlankString } from "@pob4agents/core";
import type { DaemonRpcRegistrar } from "../types.js";
import type { AblateGatedRunner } from "./ablate.js";

export function registerSkillsSupportsHandler(
  host: DaemonRpcRegistrar,
  runGated: AblateGatedRunner,
  options: {
    readonly engineDir?: string | undefined;
    readonly assetsDir?: string | undefined;
  } = {},
): void {
  host.registerRpcHandler("skills_supports", async (params) => {
    const lineage = params.lineage === true;
    const noLineage = params.no_lineage === true;
    if (lineage && noLineage) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "Options '--lineage' and '--no-lineage' are mutually exclusive.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const part = params.part?.trim();
    const onlyPart = params.only_part?.trim();
    const excludePart = params.exclude_part?.trim();
    const requireType = params.require_type?.trim();
    const onlyRequire = params.only_require?.trim();
    const family = params.family?.trim();
    const allParts = params.all_parts === true;
    if (onlyPart !== undefined && allParts) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        "Options '--only-part' and '--all-parts' are mutually exclusive.",
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }

    const rank = params.rank ?? "dps";
    const realm = params.realm ?? undefined;
    const ack = params.red_text_ack?.trim();
    const autonomous = params.autonomous === true;
    const configOverrides = validateConfigOverridesRecord(params.config_overrides, "--config", {
      allowCustomMods: false,
    });
    const target = nonBlankString(params.target);
    const group = params.group ?? undefined;
    const replace = params.replace ?? undefined;
    const tier = params.tier ?? undefined;
    const top = params.top ?? undefined;
    const maxCandidates = params.max_candidates ?? undefined;
    const gemLevel = params.gem_level ?? undefined;
    const gemQuality = params.gem_quality ?? undefined;
    const includeUnobtainable = params.include_unobtainable === true;
    const includeRage = params.include_rage === true;

    return runGated(target, { ack, autonomous }, async (worker) =>
      Object.fromEntries(
        Object.entries(
          await rankBuildSupports(worker, {
            group,
            replace,
            part,
            onlyPart,
            allParts,
            excludePart,
            requireType,
            onlyRequire,
            lineage: lineage ? true : noLineage ? false : undefined,
            tier,
            family,
            includeUnobtainable,
            ...(includeRage ? { includeRage: true } : {}),
            rank,
            top,
            maxCandidates,
            gemLevel,
            gemQuality,
            realm,
            ...(configOverrides !== undefined ? { configOverrides } : {}),
            engineDir: options.engineDir,
            assetsDir: options.assetsDir,
          }),
        ),
      ),
    );
  });
}
