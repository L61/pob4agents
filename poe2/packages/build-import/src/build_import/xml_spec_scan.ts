// SPDX-License-Identifier: GPL-3.0-only

import {
  activeXmlSpecIndex,
  readXmlAttr,
  scanXmlOpenTags,
  scanXmlTagBlocks,
  stripXmlComments,
} from "@pob4agents/game-data";

/**
 * Attributes of the active `<Spec>`: the `<Tree activeSpec>`-th of all specs
 * in the tree (the first when out of range), as PoB and the oracle pick it.
 */
export function findActiveSpecAttrs(xmlText: string): string | undefined {
  const xml = stripXmlComments(xmlText);
  const tree = scanXmlTagBlocks(xml, "Tree", { caseInsensitive: true })[0];
  if (tree === undefined) {
    return undefined;
  }
  if (tree.selfClosing) {
    return "";
  }
  const specs = scanXmlOpenTags(tree.inner, "Spec", { caseInsensitive: true }).map((t) =>
    t.selfClosing ? `${t.header}/` : t.header,
  );
  return specs[activeXmlSpecIndex(tree.header, specs.length)] ?? "";
}

/** Sorted passive node ids of the active spec. */
export function extractActiveSpecNodeIds(xmlText: string): number[] {
  if (!xmlText.includes("<Spec")) {
    return [];
  }
  const activeAttrs = findActiveSpecAttrs(xmlText);
  let chosen = "";
  if (activeAttrs !== undefined) {
    chosen = readXmlAttr(activeAttrs, "nodes") ?? "";
  } else {
    for (const spec of scanXmlOpenTags(stripXmlComments(xmlText), "Spec", {
      caseInsensitive: true,
    })) {
      const nodes = readXmlAttr(spec.header, "nodes");
      if (nodes !== undefined) {
        chosen = nodes;
        break;
      }
    }
  }
  const seen = new Set<number>();
  const numRe = /\d+/g;
  let nm = numRe.exec(chosen);
  while (nm !== null) {
    seen.add(Number.parseInt(nm[0], 10));
    nm = numRe.exec(chosen);
  }
  return [...seen].sort((a, b) => a - b);
}
