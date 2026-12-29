// SPDX-License-Identifier: GPL-3.0-only

import { decodeXmlEntities } from "@pob4agents/build-import";
import { isPrototypePollutionKey, isRecord } from "@pob4agents/core";
import { findXmlOpenTagEnd, parseXmlAttributes, scanXmlTagBlocks } from "@pob4agents/game-data";

export { parseXmlAttributes, removeTagAttribute, setTagAttribute } from "@pob4agents/game-data";

const INT_TOKEN_RE = /\d+/g;

export interface ParsedXmlTreeSpec {
  readonly level: number | null;
  readonly treeVersion: string | null;
  readonly nodes: ReadonlySet<number>;
  readonly ws1: ReadonlySet<number>;
  readonly ws2: ReadonlySet<number>;
  readonly ws3: ReadonlySet<number>;
}

export function parseIntCsvSet(raw: string | undefined): Set<number> {
  const out = new Set<number>();
  if (!raw) {
    return out;
  }
  for (const m of raw.matchAll(INT_TOKEN_RE)) {
    const val = Number.parseInt(m[0], 10);
    if (Number.isFinite(val)) {
      out.add(val);
    }
  }
  return out;
}

export interface XmlTagBlock {
  readonly full: string;
  readonly openTag: string;
  readonly header: string;
  readonly inner: string;
  readonly start: number;
  readonly end: number;
  readonly selfClosing: boolean;
}

export { findXmlOpenTagEnd };

export function findXmlTagBlocks(xml: string, tagName: string): XmlTagBlock[] {
  return scanXmlTagBlocks(xml, tagName).map((block) => ({
    full: block.full,
    openTag: block.openTag,
    header: block.header,
    inner: block.inner,
    start: block.start,
    end: block.end,
    selfClosing: block.selfClosing,
  }));
}

export function findFirstXmlTag(xml: string, tagName: string): XmlTagBlock | null {
  return findXmlTagBlocks(xml, tagName)[0] ?? null;
}

export function extractConfigValuesFromSections(
  configPayload: Readonly<Record<string, unknown>>,
): Map<string, unknown> {
  const out = new Map<string, unknown>();
  const sections = configPayload.sections;
  if (!Array.isArray(sections)) {
    return out;
  }
  for (const sec of sections) {
    if (!isRecord(sec) || !Array.isArray(sec.items)) {
      continue;
    }
    for (const item of sec.items) {
      if (!isRecord(item) || typeof item.var !== "string") {
        continue;
      }
      const varName = item.var.trim();
      if (
        varName.length === 0 ||
        isPrototypePollutionKey(varName) ||
        !Object.hasOwn(item, "value") ||
        item.value === undefined
      ) {
        continue;
      }
      out.set(varName, item.value);
    }
  }
  return out;
}

export function parseActiveConfigSetInputsFromXml(
  xmlText: string,
  activeConfigSetId?: number | string | null,
): Map<string, boolean | number | string> {
  const out = new Map<string, boolean | number | string>();
  if (!xmlText?.includes("<Config")) {
    return out;
  }
  const configBlock = findFirstXmlTag(xmlText, "Config");
  if (configBlock === null) {
    return out;
  }
  const configAttrs = parseXmlAttributes(configBlock.header);
  const targetId =
    activeConfigSetId !== undefined && activeConfigSetId !== null
      ? String(activeConfigSetId).trim()
      : (configAttrs.activeConfigSet ?? "1").trim();

  const configSets = findXmlTagBlocks(configBlock.inner, "ConfigSet");
  const chosenSet =
    configSets.find((cs) => (parseXmlAttributes(cs.header).id ?? "").trim() === targetId) ??
    configSets[0];
  const containerXml = chosenSet !== undefined ? chosenSet.inner : configBlock.inner;

  for (const inp of findXmlTagBlocks(containerXml, "Input")) {
    const attrs = parseXmlAttributes(inp.header);
    const rawName = attrs.name;
    if (rawName === undefined) {
      continue;
    }
    const name = decodeXmlEntities(rawName).trim();
    if (name.length === 0 || isPrototypePollutionKey(name)) {
      continue;
    }
    if (attrs.boolean !== undefined) {
      out.set(name, attrs.boolean.trim().toLowerCase() === "true");
    } else if (attrs.number !== undefined) {
      const rawNum = attrs.number.trim();
      if (rawNum.length > 0) {
        const parsed = Number(rawNum);
        if (Number.isFinite(parsed)) {
          out.set(name, parsed);
        }
      }
    } else if (attrs.string !== undefined) {
      out.set(name, decodeXmlEntities(attrs.string));
    }
  }
  return out;
}

export function parseActiveTreeSpecFromXml(xmlText: string): ParsedXmlTreeSpec {
  const empty: ParsedXmlTreeSpec = {
    level: null,
    treeVersion: null,
    nodes: new Set(),
    ws1: new Set(),
    ws2: new Set(),
    ws3: new Set(),
  };
  if (!xmlText?.trimStart().startsWith("<")) {
    return empty;
  }

  let level: number | null = null;
  const buildBlock = findFirstXmlTag(xmlText, "Build");
  if (buildBlock !== null) {
    const rawLv = (parseXmlAttributes(buildBlock.header).level ?? "").trim();
    if (/^\d+$/.test(rawLv)) {
      level = Number.parseInt(rawLv, 10);
    }
  }

  const treeBlock = findFirstXmlTag(xmlText, "Tree");
  if (treeBlock === null) {
    return { ...empty, level };
  }
  const specs = findXmlTagBlocks(treeBlock.inner, "Spec");
  if (specs.length === 0) {
    return { ...empty, level };
  }

  const rawActive = (parseXmlAttributes(treeBlock.header).activeSpec ?? "1").trim();
  const activeIdx = /^\d+$/.test(rawActive) ? Number.parseInt(rawActive, 10) : 1;
  const chosen = activeIdx >= 1 && activeIdx <= specs.length ? specs[activeIdx - 1] : specs[0];
  if (chosen === undefined) {
    return { ...empty, level };
  }

  const specAttrs = parseXmlAttributes(chosen.header);
  const treeVersion = (specAttrs.treeVersion ?? "").trim() || null;
  const ws1Block = findFirstXmlTag(chosen.inner, "WeaponSet1");
  const ws2Block = findFirstXmlTag(chosen.inner, "WeaponSet2");
  const ws3Block = findFirstXmlTag(chosen.inner, "WeaponSet3");
  const ws1 = parseIntCsvSet(
    ws1Block !== null ? parseXmlAttributes(ws1Block.header).nodes : undefined,
  );
  const ws2 = parseIntCsvSet(
    ws2Block !== null ? parseXmlAttributes(ws2Block.header).nodes : undefined,
  );
  const ws3 = parseIntCsvSet(
    ws3Block !== null ? parseXmlAttributes(ws3Block.header).nodes : undefined,
  );
  const baseNodes = parseIntCsvSet(specAttrs.nodes);

  const allNodes = new Set<number>(baseNodes);
  for (const n of ws1) allNodes.add(n);
  for (const n of ws2) allNodes.add(n);
  for (const n of ws3) allNodes.add(n);

  return { level, treeVersion, nodes: allNodes, ws1, ws2, ws3 };
}
