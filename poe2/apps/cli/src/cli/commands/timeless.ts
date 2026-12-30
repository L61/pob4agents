// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, echoArg, isRecord, isUnknownArray } from "@pob4agents/core";
import { loadTimelessCatalog } from "@pob4agents/game-store";
import {
  buildTimelessJewelQuery,
  isTimelessConqueror,
  loadTrade2MetaBundle,
} from "@pob4agents/market";
import {
  type TimelessCatalog,
  type TimelessFamily,
  TimelessRankInputSchema,
  type TimelessSocket,
} from "@pob4agents/schema";
import {
  createTimelessRoller,
  resolveTimelessFamily,
  searchTimelessSeeds,
  type TimelessRoller,
} from "@pob4agents/solvers";
import { callDaemon } from "../../daemon/index.js";
import {
  type ParsedSubFlags,
  parseIntFlag,
  parseSubFlags,
  requireNonBlankFlag,
  resolveTargetSlot,
} from "../args.js";
import { isZhDisplayLang, resolveDisplayLang } from "../display_lang.js";
import { emitCommandOutput } from "../output.js";
import type { CliCommandContext, CliCommandRegistry } from "../types.js";
import { registerCommandFromSpec } from "./command_specs.js";
import { parseTrade2RealmFlag } from "./trade/helpers.js";

function invalid(message: string): never {
  throw new AppError("POE2-INVALID-ARGS", "InvalidArgs", message);
}

function requiredInt(raw: string | undefined, flag: "--nodes" | "--socket" | "--seed" | "--seeds") {
  const bounds = flag === "--nodes" || flag === "--socket" ? { min: 1, max: 65535 } : undefined;
  return parseIntFlag(raw, flag, bounds) ?? invalid(`Missing ${flag}.`);
}

function readFlags(action: string, args: readonly string[]) {
  if (action === "list")
    return parseSubFlags(args, { strings: ["--socket"], positionals: 1 }, "timeless list");
  const strings = ["--socket", "--conqueror", "--realm", "--league"];
  const multiples = ["--override"];
  if (action === "predict") strings.push("--seed");
  else if (action === "search") {
    strings.push("--nodes", "--limit");
    multiples.push("--want");
  } else if (action === "rank") strings.push("--seeds", "--target", "--metric");
  else invalid(`Unknown timeless action '${echoArg(action)}'. Use list, predict, search or rank.`);
  return parseSubFlags(
    args,
    { strings, multiples, booleans: ["--trade"], positionals: 1 },
    `timeless ${action}`,
  );
}

const accessText = (access: string, zh: boolean) => {
  if (access === "anoint") return zh ? " [仅涂油]" : " [anoint only]";
  if (access === "conditional") return zh ? " [条件解锁]" : " [conditional]";
  return "";
};

function listCatalog(
  ctx: CliCommandContext,
  catalog: TimelessCatalog,
  parsed: ParsedSubFlags,
  zh: boolean,
) {
  const key = parsed.positionals[0];
  const selected = key ? resolveTimelessFamily(key) : undefined;
  const families: TimelessFamily[] = selected ? [selected] : ["heroic", "undying"];
  const socketId = parseIntFlag(parsed.strings.get("--socket"), "--socket", { min: 1, max: 65535 });
  const sockets = catalog.sockets.filter((s) => socketId === undefined || s.id === socketId);
  if (!sockets.length) invalid("Not a radius jewel socket on tree 1_0.");
  const lines = [zh ? "史实珠宝 · 天赋树 1_0" : "Timeless Jewels · tree 1_0"];
  const jewels = families.map((f) => {
    const family = catalog[f];
    lines.push(`${family.name} (${family.min}–${family.max})`);
    for (const c of family.conquerors) lines.push(`  ${c.leader} → ${c.keystone.name}`);
    lines.push(family.pool.map((n) => n.name).join(" · "));
    if (f === "undying")
      lines.push(
        (zh ? "亵渎覆盖 · " : "Overrides · ") + catalog.overrides.map((n) => n.name).join(" · "),
      );
    return { ...family, ...(f === "undying" ? { overrides: catalog.overrides } : {}) };
  });
  lines.push(zh ? "插槽 ID · 可直接选择的大点数" : "Socket ID · regular notables");
  function summary(s: TimelessSocket) {
    const count = s.notables.filter((n) => n.access === "normal").length;
    const keystones = s.keystones.map((n) => n.name).join(", ");
    lines.push(`#${s.id} · ${count}${keystones ? ` · ${keystones}` : ""}`);
    if (socketId !== undefined)
      for (const n of s.notables) lines.push(`  #${n.id} ${n.name}${accessText(n.access, zh)}`);
    return {
      socketId: s.id,
      socketIndex: s.index,
      regularNotables: count,
      keystones: s.keystones,
      ...(socketId !== undefined ? { notables: s.notables } : {}),
    };
  }
  return emitCommandOutput(
    ctx,
    { treeVersion: catalog.treeVersion, jewels, sockets: sockets.map(summary) },
    lines.join("\n"),
  );
}

async function tradeLinks(ctx: CliCommandContext, roller: TimelessRoller, flags: ParsedSubFlags) {
  const realm = parseTrade2RealmFlag(flags.strings.get("--realm"));
  const league = requireNonBlankFlag(flags.strings.get("--league"), "--league");
  if (!flags.booleans.has("--trade")) {
    if (league || flags.strings.has("--realm")) invalid("Use --trade with --realm or --league.");
    return undefined;
  }
  const leader = roller.conqueror?.leader;
  if (!leader || !isTimelessConqueror(leader)) invalid("Trade links require --conqueror.");
  const meta = await loadTrade2MetaBundle(realm, {
    offline: true,
    fixtureDir: ctx.options.metaDir,
    assetsDir: ctx.options.assetsDir,
    env: ctx.env,
    cwd: ctx.cwd,
  });
  const knownStatIds = new Set(meta.statTextById.keys());
  return (seed: number) => {
    const result = buildTimelessJewelQuery(leader, {
      realm,
      league: league ?? meta.league,
      seed,
      knownStatIds,
    });
    const filter = result.queryPayload.query.stats?.[0]?.filters[0];
    if (
      result.fellBackToUniqueNameOnly ||
      !filter ||
      !knownStatIds.has(filter.id) ||
      filter.value?.min !== seed ||
      filter.value?.max !== seed
    )
      invalid("Missing Trade2 seed filter. Update the Trade2 metadata.");
    return result.tradeUrl;
  };
}

async function handleTimeless(ctx: CliCommandContext) {
  const [action = "list", ...args] = ctx.subArgs;
  const parsed = readFlags(action, args);
  const flags = parsed.strings;
  const zh = isZhDisplayLang(resolveDisplayLang(ctx));
  const catalog = loadTimelessCatalog({ assetsDir: ctx.options.assetsDir, env: ctx.env });
  if (action === "list") return listCatalog(ctx, catalog, parsed, zh);
  const family = resolveTimelessFamily(parsed.positionals[0] ?? "");
  const socketId = requiredInt(flags.get("--socket"), "--socket");
  const overrides = parsed.multiples.get("--override") ?? [];
  const roller = createTimelessRoller(catalog, {
    family,
    socketId,
    conqueror: flags.get("--conqueror"),
    overrides,
  });
  const { socket, conqueror } = roller;
  const trade = await tradeLinks(ctx, roller, parsed);
  const warnings: string[] = [];
  if (trade && family === "undying")
    warnings.push(
      zh
        ? "交易链接仅筛选征服者和编号。购买前核对亵渎词缀及顺序。"
        : "Trade filters only the leader and seed. Check desecrated mods and their order.",
    );
  const header = {
    treeVersion: catalog.treeVersion,
    jewel: roller.family.name,
    socketId,
    socketIndex: socket.index,
    conqueror: conqueror?.leader ?? null,
    overrides: roller.overrides.map((n) => n.name),
    warnings,
  };
  const lines = [`${header.jewel} · #${socketId} · ${conqueror?.leader ?? "—"}`, ...warnings];
  if (action === "predict") {
    const seed = requiredInt(flags.get("--seed"), "--seed");
    const pred = roller.predict(seed);
    for (const o of pred.inactiveOverrides) {
      const note = zh
        ? "覆盖落在仅涂油节点，不计入收益"
        : "Override on an anoint-only node, not counted";
      lines.push(`${note} #${o.nodeId} · ${o.name}`);
    }
    lines.push(`${zh ? "编号" : "Seed"} ${seed} · ${zh ? "隐藏值" : "hidden"} ${pred.hidden}`);
    for (const n of pred.notables) {
      const overwritten = n.overwritten ? `${n.overwritten} → ` : "";
      lines.push(
        `#${n.nodeId} ${n.original}${accessText(n.access, zh)} → ${overwritten}${n.replacement}`,
      );
      lines.push(`  ${n.stats.join(" · ")}`);
    }
    for (const k of pred.keystones)
      lines.push(`#${k.nodeId} ${k.original} → ${k.replacement ?? "--conqueror ?"}`);
    const tradeUrl = trade?.(seed);
    if (tradeUrl) lines.push(tradeUrl);
    return emitCommandOutput(ctx, { ...header, ...pred, tradeUrl }, lines.join("\n"));
  }
  if (action === "rank") {
    if (!conqueror) invalid("Ranking requires --conqueror.");
    const raw = flags.get("--seeds") ?? invalid("Ranking requires --seeds <csv>.");
    const input = TimelessRankInputSchema.safeParse({
      family,
      socketId,
      conqueror: conqueror.leader,
      seeds: raw.split(",").map((value) => requiredInt(value, "--seeds")),
      overrides,
      metric: flags.get("--metric") ?? "dps",
    });
    if (!input.success) {
      const issue = input.error.issues[0];
      if (issue?.path[0] === "seeds" && issue.path.length > 1) invalid(`${issue.message}.`);
      invalid("Use 1–256 distinct seeds and --metric dps or ehp.");
    }
    const target = resolveTargetSlot(flags.get("--target"), ctx.env);
    const res = await callDaemon(
      "timeless_rank",
      {
        target,
        request: input.data,
        red_text_ack: ctx.flags.redTextAck,
        autonomous: ctx.flags.autonomous,
      },
      {
        runtimeDir: ctx.runtimeDir,
        env: ctx.env,
        platform: ctx.options.platform,
        timeoutMs: 150_000,
      },
    );
    const rows = res.results;
    if (!isUnknownArray(rows) || !rows.length || res.verified !== true || res.applied !== false)
      throw new AppError("POE2-BRIDGE-ERROR", "BridgeError", "Missing ranked seeds.", {
        exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
      });
    const label = zh ? "引擎试算，未修改构筑" : "Engine trial, build unchanged";
    lines.push(`${label} · ${target} · ${input.data.metric} · ${String(res.dpsKey)}`);
    const extra = isUnknownArray(res.warnings)
      ? res.warnings.filter((w): w is string => typeof w === "string")
      : [];
    if (res.restoreFallback) {
      extra.push(
        zh ? "已通过重新导入恢复并核对构筑。" : "Build restored by reimport and verified.",
      );
    }
    warnings.push(...extra);
    lines.push(...extra);
    if (isRecord(res.baseline)) {
      const { dps, ehp } = res.baseline;
      lines.push(`${zh ? "基准" : "Baseline"} · DPS ${dps ?? "—"} · EHP ${ehp ?? "—"}`);
    }
    if (res.replacedItem)
      lines.push((zh ? "替换原珠宝 · " : "Replacing · ") + String(res.replacedItem));
    const results = rows.map((row) => {
      if (!isRecord(row) || typeof row.seed !== "number")
        throw new AppError("POE2-BRIDGE-ERROR", "BridgeError", "Malformed ranked seed.", {
          exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
        });
      const tradeUrl = trade?.(row.seed);
      const dps = `DPS ${row.dps ?? "—"} (Δ ${row.deltaDps ?? "—"})`;
      const ehp = `EHP ${row.ehp ?? "—"} (Δ ${row.deltaEhp ?? "—"})`;
      lines.push(`${row.seed} · ${dps} · ${ehp}`);
      if (tradeUrl) lines.push(tradeUrl);
      return { ...row, tradeUrl };
    });
    if (isUnknownArray(res.excluded)) {
      for (const row of res.excluded) {
        if (isRecord(row)) lines.push(`${zh ? "已排除" : "Excluded"} ${row.seed} · ${row.reason}`);
      }
    }
    return emitCommandOutput(ctx, { ...res, ...header, results }, lines.join("\n"));
  }
  const rawNodes = flags.get("--nodes");
  const search = searchTimelessSeeds(roller, {
    want: parsed.multiples.get("--want") ?? [],
    nodeIds: rawNodes?.split(",").map((value) => requiredInt(value, "--nodes")),
    limit: parseIntFlag(flags.get("--limit"), "--limit", { min: 1 }),
  });
  lines.push(
    zh
      ? `匹配 ${search.totalMatches} / ${search.totalSeeds}，显示 ${search.results.length} 组。`
      : `${search.totalMatches} / ${search.totalSeeds} matched, showing ${search.results.length}.`,
  );
  const results = search.results.map((row) => {
    const tradeUrl = trade?.(row.seed);
    lines.push(
      `${row.seed} · ${row.matchedNodes.map((n) => `#${n.nodeId} ${n.replacement}`).join(" · ")}`,
    );
    if (tradeUrl) lines.push(tradeUrl);
    return { ...row, tradeUrl };
  });
  return emitCommandOutput(ctx, { ...header, ...search, results }, lines.join("\n"));
}

export function registerTimelessCommand(registry: CliCommandRegistry): void {
  registerCommandFromSpec(registry, "timeless", handleTimeless);
}
