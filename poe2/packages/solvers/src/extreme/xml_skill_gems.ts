// SPDX-License-Identifier: GPL-3.0-only

import {
  readXmlTagAttr,
  scanXmlOpenTags,
  scanXmlTagBlocks,
  setTagAttribute,
} from "@pob4agents/game-data";

export const MAX_SUPPORTS_PER_ACTIVE_GROUP = 5;
const MAX_GEMS_PER_ACTIVE_GROUP = MAX_SUPPORTS_PER_ACTIVE_GROUP + 1;

export interface ParsedGemTagSpan {
  readonly index: number;
  readonly start: number;
  readonly end: number;
  readonly attrs: string;
  readonly nameSpec: string;
  readonly gemId: string;
  readonly skillId: string;
  readonly variantId: string;
  readonly enabled: boolean;
  readonly isSupport: boolean;
}

export interface ParsedSkillBlockSpan {
  readonly start: number;
  readonly end: number;
  readonly bodyStart: number;
  readonly bodyEnd: number;
  readonly selfClosing: boolean;
  readonly groupIndex: number;
  readonly attrs: string;
  readonly body: string;
}

export interface SupportGemXmlSpec {
  readonly nameSpec: string;
  readonly gemId?: string | undefined;
  readonly skillId?: string | undefined;
  readonly level?: number | undefined;
  readonly quality?: number | undefined;
}

export function readXmlAttrLinear(attrs: string, attrName: string): string {
  return readXmlTagAttr(attrs, attrName) ?? "";
}

function escapeXmlAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function decodeBasicXmlEntities(text: string): string {
  return text
    .replaceAll("&apos;", "'")
    .replaceAll("&quot;", '"')
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function looksLikeSupportGem(gemId: string, skillId: string, variantId: string): boolean {
  const gLow = gemId.toLowerCase();
  const sLow = skillId.toLowerCase();
  const vLow = variantId.toLowerCase();
  if (gLow.includes("/supportgem") || gLow.includes("supportgem")) {
    return true;
  }
  if (sLow.startsWith("support")) {
    return true;
  }
  if (vLow.endsWith("support") || vLow.includes("support")) {
    return true;
  }
  return false;
}

const CASE_INSENSITIVE = { caseInsensitive: true } as const;

/** Keep offsets in the original XML. A missing or ambiguous selected set must never edit another set. */
function activeSkills(xml: string): { body: string; offset: number } | null {
  const skills = scanXmlTagBlocks(xml, "Skills", CASE_INSENSITIVE)[0];
  const body = skills?.inner ?? xml;
  const offset = skills === undefined ? 0 : skills.start + skills.openTag.length;
  const sets = scanXmlTagBlocks(body, "SkillSet", CASE_INSENSITIVE);
  if (sets.length === 0) return { body, offset };
  const activeId = readXmlAttrLinear(skills?.header ?? "", "activeSkillSet").trim();
  const matches = sets.filter(
    (set) => readXmlAttrLinear(set.header, "id").trim() === (activeId || "1"),
  );
  if (matches.length > 1) return null;
  const chosen = matches[0] ?? (activeId ? undefined : sets[0]);
  if (chosen === undefined) return null;
  return { body: chosen.inner, offset: offset + chosen.start + chosen.openTag.length };
}

export function scanSkillBlockSpansLinear(
  xml: string,
  options?: { readonly activeSkillSetOnly?: boolean | undefined },
): readonly ParsedSkillBlockSpan[] {
  const region =
    options?.activeSkillSetOnly === false ? { body: xml, offset: 0 } : activeSkills(xml);
  if (region === null) return [];
  return scanXmlTagBlocks(region.body, "Skill", CASE_INSENSITIVE).map((block, i) => ({
    start: region.offset + block.start,
    end: region.offset + block.end,
    bodyStart: region.offset + block.start + block.openTag.length,
    bodyEnd: region.offset + block.end - block.closeTag.length,
    selfClosing: block.selfClosing,
    groupIndex: i + 1,
    attrs: block.header,
    body: block.inner,
  }));
}

export function scanGemTagsInSkillBody(body: string): readonly ParsedGemTagSpan[] {
  return scanXmlTagBlocks(body, "Gem", CASE_INSENSITIVE).map((block, i) => {
    const attrs = block.header;
    const nameSpec = decodeBasicXmlEntities(readXmlAttrLinear(attrs, "nameSpec")).trim();
    const gemId = readXmlAttrLinear(attrs, "gemId").trim();
    const skillId = readXmlAttrLinear(attrs, "skillId").trim();
    const variantId = readXmlAttrLinear(attrs, "variantId").trim();
    const enabled = readXmlAttrLinear(attrs, "enabled").trim().toLowerCase() !== "false";
    const hasMetadata = gemId.length > 0 || skillId.length > 0 || variantId.length > 0;
    return {
      index: i + 1,
      start: block.start,
      end: block.end,
      attrs,
      nameSpec,
      gemId,
      skillId,
      variantId,
      enabled,
      isSupport: hasMetadata ? looksLikeSupportGem(gemId, skillId, variantId) : i > 0,
    };
  });
}

function buildSupportGemTag(gem: SupportGemXmlSpec): string {
  const attrs: string[] = [
    `count="1"`,
    `nameSpec="${escapeXmlAttr(gem.nameSpec.trim())}"`,
    ...(gem.gemId !== undefined && gem.gemId.length > 0
      ? [`gemId="${escapeXmlAttr(gem.gemId)}"`]
      : []),
    ...(gem.skillId !== undefined && gem.skillId.length > 0
      ? [`skillId="${escapeXmlAttr(gem.skillId)}"`]
      : []),
    `level="${Math.trunc(gem.level ?? 20)}"`,
    `quality="${Math.trunc(gem.quality ?? 20)}"`,
    `enabled="true"`,
    `enableGlobal1="true"`,
    `enableGlobal2="true"`,
  ];
  return `<Gem ${attrs.join(" ")}/>`;
}

/**
 * Pure linear XML helper to append a support `<Gem .../>` inside a specific 1-based `<Skill>`
 * group in the active `<SkillSet>`, strictly enforcing PoE2's 5-support (6-gem) hard cap across
 * all `<Gem>` entries (including disabled gems).
 */
export function insertSupportGemIntoSkillGroupXml(
  xml: string,
  groupIndex: number,
  gem: SupportGemXmlSpec,
): { readonly xml: string; readonly inserted: boolean } {
  const blocks = scanSkillBlockSpansLinear(xml, { activeSkillSetOnly: true });
  const target = blocks[groupIndex - 1];
  if (target === undefined || target.selfClosing) {
    return { xml, inserted: false };
  }
  const existingGems = scanGemTagsInSkillBody(target.body);
  const targetNameLow = gem.nameSpec.trim().toLowerCase();
  if (existingGems.some((g) => g.nameSpec.toLowerCase() === targetNameLow)) {
    return { xml, inserted: false };
  }
  const totalSupportCount = existingGems.filter((g) => g.isSupport).length;
  if (
    totalSupportCount >= MAX_SUPPORTS_PER_ACTIVE_GROUP ||
    existingGems.length >= MAX_GEMS_PER_ACTIVE_GROUP
  ) {
    return { xml, inserted: false };
  }
  const insertAt = target.bodyEnd;
  const gemTag = `\n\t\t\t\t${buildSupportGemTag(gem)}\n\t\t\t`;
  return {
    xml: `${xml.slice(0, insertAt)}${gemTag}${xml.slice(insertAt)}`,
    inserted: true,
  };
}

/**
 * Pure linear XML helper to replace an existing support `<Gem .../>` in-place inside a 1-based
 * `<Skill>` group of the active `<SkillSet>` so full 5-support (6-link) groups never exceed 6
 * total gems. Refuses to write if `expectedReplaceName` does not match any support in the group.
 */
export function replaceSupportGemInSkillGroupXml(
  xml: string,
  groupIndex: number,
  replaceGemIndex: number,
  gem: SupportGemXmlSpec,
  expectedReplaceName?: string,
): { readonly xml: string; readonly replaced: boolean } {
  const blocks = scanSkillBlockSpansLinear(xml, { activeSkillSetOnly: true });
  const target = blocks[groupIndex - 1];
  if (target === undefined || target.selfClosing) {
    return { xml, replaced: false };
  }
  const existingGems = scanGemTagsInSkillBody(target.body);
  const newNameLow = gem.nameSpec.trim().toLowerCase();
  if (existingGems.some((g) => g.nameSpec.toLowerCase() === newNameLow)) {
    return { xml, replaced: false };
  }
  let targetGem: ParsedGemTagSpan | undefined = existingGems[replaceGemIndex - 1];
  const expectedTrimmed = expectedReplaceName?.trim() ?? "";
  if (expectedTrimmed.length > 0) {
    const expectedLow = expectedTrimmed.toLowerCase();
    const indexMatches =
      targetGem?.isSupport === true && targetGem.nameSpec.toLowerCase() === expectedLow;
    if (!indexMatches) {
      targetGem = existingGems.find((g) => g.isSupport && g.nameSpec.toLowerCase() === expectedLow);
    }
  }
  if (targetGem === undefined || !targetGem.isSupport) {
    return { xml, replaced: false };
  }
  const absStart = target.bodyStart + targetGem.start;
  const absEnd = target.bodyStart + targetGem.end;
  return {
    xml: `${xml.slice(0, absStart)}${buildSupportGemTag(gem)}${xml.slice(absEnd)}`,
    replaced: true,
  };
}

/**
 * Pure linear O(n) helper to update `mainSocketGroup="N"` on `<Build ...>` in shadow XML.
 */
export function updateBuildMainSocketGroupXml(xml: string, groupIndex: number): string {
  if (!Number.isSafeInteger(groupIndex) || groupIndex < 1) return xml;
  const tag = scanXmlOpenTags(xml, "Build", CASE_INSENSITIVE)[0];
  if (tag === undefined) return xml;
  const updated = setTagAttribute(tag.full, "mainSocketGroup", String(groupIndex));
  return xml.slice(0, tag.start) + updated + xml.slice(tag.end);
}
