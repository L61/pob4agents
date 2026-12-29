// SPDX-License-Identifier: GPL-3.0-only

import {
  type AnalyzerWorker,
  applySlotSoftBannerFolding,
  buildSummary,
  diagnoseBuild,
  type ExportedBuildData,
  enforceSlotRedTextGate,
  ensureCodeAndXml,
  ensureSlotRedTextGate,
  evaluateRedTextGate,
  evaluateSetSwitch,
  exportBuildFromWorker,
  extractBuildNotes,
  extractNotesFromXmlFallback,
  inspectAllocatedTree,
  inspectBuildConfig,
  inspectBuildSets,
  inspectEquippedItems,
  inspectSkillGroups,
  JEWEL_RADIUS_SIZES,
  markSlotRedTextProbeDegraded,
  normalizeJewelRadiusTierKey,
  parseDiagnoseIncludeSections,
  RED_TEXT_PROBE_DEGRADED_PREFIX,
  refreshSlotRedTextGate,
  runDeepAudit,
  runWhatIf,
  runWhatIfVariants,
  SPECIAL_JEWEL_FAMILIES,
  type SpecialJewelFamily,
  scanSpecialJewelRadar,
  stampRedTextGateDecision,
  updateSlotRedTextGate,
} from "@pob4agents/analyzer";
import { AppError, EXIT_CODES, GAME_ID, isRecord, nonBlankString } from "@pob4agents/core";
import { normalizeSlotName } from "@pob4agents/lua-bridge";
import type { DaemonRpcOutput } from "@pob4agents/schema";
import type { DaemonRpcHost } from "../types.js";
import { registerAblateHandler } from "./ablate.js";
import { registerCompareDiffRpcHandlers } from "./compare_diff.js";
import { registerItemEvalHandlers } from "./item_eval.js";
import { registerSkillsSupportsHandler } from "./skills_supports.js";
import { runAnalyzerOnSlot } from "./slot_worker.js";
import { registerTimelessHandler } from "./timeless.js";
import { handleTreeApplyRpc } from "./tree_apply.js";
import { handleTreeOptimizeRpc } from "./tree_optimize.js";

const TIMELESS_FAMILY_TOKENS: ReadonlySet<string> = new Set([
  "timeless",
  "timeless jewel",
  "undying hate",
  "heroic tragedy",
  "uh",
  "ht",
]);

function parseJewelFamilies(raw: unknown): readonly SpecialJewelFamily[] | undefined {
  if (!Array.isArray(raw)) {
    return undefined;
  }
  const allowed = new Set<string>(SPECIAL_JEWEL_FAMILIES);
  const out: SpecialJewelFamily[] = [];
  let sawTimelessToken = false;
  for (const item of raw) {
    if (typeof item !== "string") {
      continue;
    }
    const low = item.trim().toLowerCase().replaceAll("_", " ");
    if (TIMELESS_FAMILY_TOKENS.has(low)) {
      sawTimelessToken = true;
      continue;
    }
    const hit = SPECIAL_JEWEL_FAMILIES.find((f) => f.toLowerCase() === low);
    if (hit !== undefined && allowed.has(hit)) {
      out.push(hit);
    }
  }
  if (out.length > 0) return out;
  return sawTimelessToken ? [] : undefined;
}

export function parseRadiusTier(
  raw: string | undefined,
): keyof typeof JEWEL_RADIUS_SIZES | undefined {
  if (raw === undefined || raw.trim().length === 0) {
    return undefined;
  }
  const norm = normalizeJewelRadiusTierKey(raw);
  if (Object.hasOwn(JEWEL_RADIUS_SIZES, norm)) {
    return norm;
  }
  const safeInput = raw
    .replace(/[\r\n\u2028\u2029]+/g, " ")
    .trim()
    .slice(0, 64);
  throw new AppError(
    "POE2-INVALID-ARGS",
    "InvalidArgs",
    `Unknown jewel radius tier '${safeInput}'. Valid tiers: ${Object.keys(JEWEL_RADIUS_SIZES).join(", ")}.`,
    { exitCode: EXIT_CODES.INVALID_ARGS },
  );
}

async function handleExportRpc(
  host: DaemonRpcHost,
  params: Readonly<DaemonRpcOutput<"export">>,
): Promise<Record<string, unknown>> {
  const target = normalizeSlotName(nonBlankString(params.target));
  const includeXml = params.include_xml === true || nonBlankString(params.format) === "xml";
  const pool = host.getBridgePool();

  let exported: ExportedBuildData | null = null;
  if (pool?.hasSlot(target)) {
    exported = await pool.runOnSlot(target, async (client) => {
      const rec = host.requireLoadedSlot(target);
      if (rec.committedCode !== null && !client.hasLoadedBuild && rec.pendingRehydrate !== true) {
        return null;
      }
      await host.ensureSlotRehydrated(target, client);
      if (!client.hasLoadedBuild) {
        return null;
      }
      return exportBuildFromWorker(client, {
        includeXml,
        fallbackCodeOrXml: rec.committedCode ?? "",
      });
    });
  }

  if (exported === null) {
    const rec = host.requireLoadedSlot(target);
    const pair = ensureCodeAndXml(rec.committedCode ?? "");
    exported = includeXml ? { code: pair.code, xml: pair.xml } : { code: pair.code };
  }

  return {
    ok: true,
    game: GAME_ID,
    target,
    format: includeXml ? "xml" : "code",
    code: exported.code,
    ...(includeXml && exported.xml !== undefined ? { xml: exported.xml } : {}),
  };
}

function registerMutationAndItemRpcHandlers(host: DaemonRpcHost): void {
  host.registerRpcHandler("sets", async (params) =>
    runAnalyzerOnSlot(host, nonBlankString(params.target), (worker) => inspectBuildSets(worker)),
  );

  host.registerRpcHandler("switch_set", async (params) => {
    const target = normalizeSlotName(nonBlankString(params.target));
    const commit = params.commit === true || params.apply === true;
    const ack = nonBlankString(params.red_text_ack);
    const autonomous = params.autonomous === true;
    const itemSetId = params.item_set_id ?? undefined;
    const skillSetId = params.skill_set_id ?? undefined;
    const specId = params.spec_id ?? undefined;
    const configSetId = params.config_set_id ?? undefined;
    return runAnalyzerOnSlot(host, target, async (worker, _client, rec) => {
      const gateRev = rec.rev;
      const gate = await ensureSlotRedTextGate(rec, worker);
      const decision = enforceSlotRedTextGate(rec, gate, { ack, autonomous, expectedRev: gateRev });
      const out = await evaluateSetSwitch(
        worker,
        {
          ...(itemSetId !== undefined ? { itemSetId } : {}),
          ...(skillSetId !== undefined ? { skillSetId } : {}),
          ...(specId !== undefined ? { specId } : {}),
          ...(configSetId !== undefined ? { configSetId } : {}),
        },
        { commit, target },
      );
      const stamped = stampRedTextGateDecision({ ...out, rev: rec.rev }, decision);
      if (commit) {
        await refreshSlotRedTextGate(rec, worker).catch(() => markSlotRedTextProbeDegraded(rec));
      }
      return stamped;
    });
  });

  host.registerRpcHandler("what_if", async (params) => {
    const target = normalizeSlotName(nonBlankString(params.target));
    const apply = params.apply === true;
    const full = params.full === true;
    const ack = nonBlankString(params.red_text_ack);
    const autonomous = params.autonomous === true;
    const rawVariants = params.variants;
    if (Array.isArray(rawVariants)) {
      const variants = rawVariants.filter((item): item is Record<string, unknown> =>
        isRecord(item),
      );
      return runAnalyzerOnSlot(host, target, async (worker, _client, rec) => {
        const gateRev = rec.rev;
        const gate = await ensureSlotRedTextGate(rec, worker);
        const decision = enforceSlotRedTextGate(rec, gate, {
          ack,
          autonomous,
          expectedRev: gateRev,
        });
        const out = await runWhatIfVariants(worker, variants, { target, full });
        return stampRedTextGateDecision({ ...out, rev: rec.rev }, decision);
      });
    }
    const {
      target: _ignoredTarget,
      apply: _ignoredApply,
      full: _ignoredFull,
      red_text_ack: _ignoredAck,
      autonomous: _ignoredAutonomous,
      ...spec
    } = params;
    return runAnalyzerOnSlot(host, target, async (worker, client, rec) => {
      const gateRev = rec.rev;
      const gate = await ensureSlotRedTextGate(rec, worker);
      const decision = enforceSlotRedTextGate(rec, gate, { ack, autonomous, expectedRev: gateRev });
      const out = await runWhatIf(worker, spec, { apply, full, target });
      const stamped = stampRedTextGateDecision({ ...out, rev: rec.rev }, decision);
      if (apply) {
        const freshInfo = await worker.call("get_build_info", {}).catch(() => null);
        if (isRecord(freshInfo)) {
          rec.buildInfo = freshInfo;
          if (rec.committedCode !== null && rec.committedCode.length > 0) {
            client.recordLoadedBuild(rec.committedCode, freshInfo);
          }
          host.persistSlotsRecovery();
        }
        await refreshSlotRedTextGate(rec, worker).catch(() => markSlotRedTextProbeDegraded(rec));
      }
      return stamped;
    });
  });

  registerItemEvalHandlers(host, (rawTarget, run) => runAnalyzerOnSlot(host, rawTarget, run), {
    assetsDir: host.assetsDir,
    getEnv: () => host.getEnv(),
  });
}

function registerInspectAndTreeRpcHandlers(
  host: DaemonRpcHost,
  runGated: (
    rawTarget: string | undefined,
    gateOpts: { readonly ack?: string | undefined; readonly autonomous?: boolean | undefined },
    run: (worker: AnalyzerWorker) => Promise<Record<string, unknown>>,
  ) => Promise<Record<string, unknown>>,
): void {
  host.registerRpcHandler("items", async (params) =>
    runAnalyzerOnSlot(host, nonBlankString(params.target), (worker) =>
      inspectEquippedItems(worker, {
        slot: nonBlankString(params.slot),
        includeRaw: params.include_raw ?? undefined,
        full: params.full === true,
        squire: params.squire === true,
      }),
    ),
  );

  host.registerRpcHandler("skills", async (params) =>
    runAnalyzerOnSlot(host, nonBlankString(params.target), (worker) =>
      inspectSkillGroups(worker, {
        full: params.full === true,
      }),
    ),
  );

  const configHandler = async (
    params: Readonly<DaemonRpcOutput<"config">>,
  ): Promise<Record<string, unknown>> => {
    const target = normalizeSlotName(nonBlankString(params.target));
    const full = params.full === true;
    return runAnalyzerOnSlot(host, target, async (worker, _client, rec) => {
      const res = await inspectBuildConfig(worker, { full });
      return {
        ...res,
        rev: rec.rev,
        ...(isRecord(res.raw) && typeof res.raw.rev === "number"
          ? { raw: { ...res.raw, rev: rec.rev } }
          : {}),
      };
    });
  };
  host.registerRpcHandler("config", configHandler);
  host.registerRpcHandler("config_list", configHandler);

  host.registerRpcHandler("tree", async (params) =>
    runAnalyzerOnSlot(host, nonBlankString(params.target), (worker) =>
      inspectAllocatedTree(worker, {
        full: params.full === true,
      }),
    ),
  );

  host.registerRpcHandler("tree_jewel_radar", async (params) =>
    runGated(
      nonBlankString(params.target),
      {
        ack: nonBlankString(params.red_text_ack),
        autonomous: params.autonomous === true,
      },
      async (worker) =>
        Object.fromEntries(
          Object.entries(
            await scanSpecialJewelRadar(worker, {
              families: parseJewelFamilies(params.families),
              radiusTier: parseRadiusTier(nonBlankString(params.radiusTier)),
              topStage2: params.topStage2 ?? undefined,
              includeTimelessQuery: params.includeTimelessQuery ?? undefined,
              mainSkillName: nonBlankString(params.mainSkillName),
              engineDir: host.engineDir,
            }),
          ),
        ),
    ),
  );

  host.registerRpcHandler("tree_optimize", async (params) =>
    handleTreeOptimizeRpc(host, params, runAnalyzerOnSlot),
  );
  host.registerRpcHandler("tree_apply", async (params) => handleTreeApplyRpc(host, params));
}

export function registerAnalysisRpcHandlers(host: DaemonRpcHost): void {
  host.registerRpcHandler("export", (params) => handleExportRpc(host, params));

  host.registerRpcHandler("notes", async (params) => {
    const target = normalizeSlotName(nonBlankString(params.target));
    const pool = host.getBridgePool();
    if (pool !== null) {
      return runAnalyzerOnSlot(host, target, (worker) => extractBuildNotes(worker));
    }
    const { xml } = ensureCodeAndXml(host.requireLoadedSlot(target).committedCode ?? "");
    return { ok: true, game: GAME_ID, ...extractNotesFromXmlFallback(xml) };
  });

  host.registerRpcHandler("summary", async (params) => {
    const target = normalizeSlotName(nonBlankString(params.target));
    const full = params.full === true;
    return runAnalyzerOnSlot(host, target, async (worker, _client, rec) => ({
      ...(await buildSummary(worker, { full })),
      rev: rec.rev,
    }));
  });

  host.registerRpcHandler("audit", async (params) => {
    const target = normalizeSlotName(nonBlankString(params.target));
    const ack = nonBlankString(params.red_text_ack);
    const autonomous = params.autonomous === true;
    return runAnalyzerOnSlot(host, target, async (worker, _client, rec) => {
      const res = await runDeepAudit(worker, {
        overcapTarget: params.overcap ?? undefined,
        chaosFloor: params.chaos_floor ?? undefined,
        engineDir: host.engineDir,
        allRed: params.all_red ?? undefined,
        target,
      });
      const probeDegraded = res.warnings.some((w) => w.startsWith(RED_TEXT_PROBE_DEGRADED_PREFIX));
      if (probeDegraded) {
        markSlotRedTextProbeDegraded(rec);
      } else {
        updateSlotRedTextGate(rec, res.redTextGate, res.unsupportedMods.coreSuspects);
      }
      const decision = evaluateRedTextGate(rec, res.redTextGate, { ack, autonomous });
      const consumeSoftBanner = params.consume_soft_banner !== false;
      const foldedSummary = applySlotSoftBannerFolding(rec, decision.summary, rec.committedCode, {
        consumeSoftBanner,
      });
      const warnings =
        decision.state === "AUTONOMOUS" && decision.warning !== null
          ? [...res.warnings, decision.warning]
          : res.warnings;
      return { ...res, redTextGate: foldedSummary, warnings };
    });
  });

  host.registerRpcHandler("diagnose", async (params) => {
    const target = normalizeSlotName(nonBlankString(params.target));
    const source =
      nonBlankString(params.source) ?? nonBlankString(params.xml) ?? nonBlankString(params.code);
    if (source !== undefined) {
      const offline = params.offline ?? (host.offline ? true : undefined);
      await host.loadIntoSlot({
        target,
        source,
        sourceLabel: nonBlankString(params.sourceLabel),
        ...(offline !== undefined ? { offline } : {}),
      });
    }
    const includeNodePower = params.node_power ?? undefined;
    const include = params.include ? parseDiagnoseIncludeSections(params.include) : undefined;
    const ack = nonBlankString(params.red_text_ack);
    const autonomous = params.autonomous === true;
    return runAnalyzerOnSlot(host, target, async (worker, _client, rec) => {
      const res = await diagnoseBuild(worker, {
        overcapTarget: params.overcap ?? undefined,
        chaosFloor: params.chaos_floor ?? undefined,
        includeNodePower,
        engineDir: host.engineDir,
        allRed: params.all_red ?? undefined,
        full: params.full === true,
        ...(include !== undefined && include.length > 0 ? { include } : {}),
        target,
      });
      const probeDegraded = res.audit.warnings.some((w) =>
        w.startsWith(RED_TEXT_PROBE_DEGRADED_PREFIX),
      );
      if (probeDegraded) {
        markSlotRedTextProbeDegraded(rec);
      } else {
        updateSlotRedTextGate(rec, res.redTextGate, res.audit.unsupportedMods.coreSuspects);
      }
      const decision = evaluateRedTextGate(rec, res.redTextGate, { ack, autonomous });
      const consumeSoftBanner = params.consume_soft_banner !== false;
      const foldedSummary = applySlotSoftBannerFolding(rec, decision.summary, rec.committedCode, {
        consumeSoftBanner,
      });
      const baseWarnings = res.warnings ?? [];
      const extraWarn =
        (decision.state === "AUTONOMOUS" ||
          (includeNodePower === true && decision.state === "BLOCKED")) &&
        decision.warning !== null &&
        !baseWarnings.includes(decision.warning)
          ? [decision.warning]
          : [];
      return {
        ...res,
        redTextGate: foldedSummary,
        audit: { ...res.audit, redTextGate: foldedSummary },
        ...(extraWarn.length > 0 ? { warnings: [...baseWarnings, ...extraWarn] } : {}),
      };
    });
  });

  registerCompareDiffRpcHandlers(host);

  const runGated = (
    rawTarget: string | undefined,
    gateOpts: { readonly ack?: string | undefined; readonly autonomous?: boolean | undefined },
    run: (worker: AnalyzerWorker) => Promise<Record<string, unknown>>,
  ): Promise<Record<string, unknown>> => {
    const target = normalizeSlotName(rawTarget);
    return runAnalyzerOnSlot(host, target, async (worker, _client, rec) => {
      const gateRev = rec.rev;
      const gate = await ensureSlotRedTextGate(rec, worker);
      const decision = enforceSlotRedTextGate(rec, gate, {
        ack: gateOpts.ack,
        autonomous: gateOpts.autonomous,
        expectedRev: gateRev,
      });
      const out = await run(worker);
      return stampRedTextGateDecision({ ...out, rev: rec.rev }, decision);
    });
  };

  registerInspectAndTreeRpcHandlers(host, runGated);
  registerMutationAndItemRpcHandlers(host);
  registerAblateHandler(host, runGated);
  registerTimelessHandler(host, runGated);
  registerSkillsSupportsHandler(host, runGated, {
    engineDir: host.engineDir,
    assetsDir: host.assetsDir,
  });
}
