// SPDX-License-Identifier: GPL-3.0-only
import { scanXmlTagBlocks } from "./xml_tag_scan.js";
import { readXmlAttr } from "./xml_text.js";

interface SetContainer {
  readonly header: string;
  readonly inner: string;
}

interface SetRegion {
  readonly body: string;
  /** Start of the body relative to the container's inner XML. */
  readonly offset: number;
}

type SetKind = "ItemSet" | "SkillSet" | "ConfigSet";

/**
 * Flat exports have no set wrappers. For inspection, fall back to the first set
 * when the saved selection is stale. Writes must not redirect to a different set.
 */
export function selectXmlSet(
  container: SetContainer,
  kind: SetKind,
  options?: { readonly id?: string | number | null; readonly forEdit?: false },
): SetRegion;
export function selectXmlSet(
  container: SetContainer,
  kind: SetKind,
  options: { readonly forEdit: true },
): SetRegion | null;
export function selectXmlSet(
  container: SetContainer,
  kind: SetKind,
  options?: { readonly id?: string | number | null; readonly forEdit?: boolean },
): SetRegion | null {
  const sets = scanXmlTagBlocks(container.inner, kind, { caseInsensitive: true });
  const first = sets[0];
  if (first === undefined) return { body: container.inner, offset: 0 };
  const active = String(options?.id ?? readXmlAttr(container.header, `active${kind}`) ?? "").trim();
  const matches = sets.filter((set) => readXmlAttr(set.header, "id")?.trim() === (active || "1"));
  if (options?.forEdit && (matches.length > 1 || (active && matches.length === 0))) return null;
  const chosen = matches[0] ?? first;
  return { body: chosen.inner, offset: chosen.start + chosen.openTag.length };
}

/** Tree specs use a one-based position, unlike the id-based sets above. */
export function activeXmlSpecIndex(treeHeader: string, count: number): number {
  const raw = readXmlAttr(treeHeader, "activeSpec")?.trim() ?? "";
  const pos = /^\d+$/.test(raw) ? Number(raw) : 1;
  return pos >= 1 && pos <= count ? pos - 1 : 0;
}
