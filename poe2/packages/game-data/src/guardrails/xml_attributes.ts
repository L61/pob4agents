// SPDX-License-Identifier: GPL-3.0-only
import { isPrototypePollutionKey } from "@pob4agents/core";

const BARE_AMP_RE = /&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/g;

interface XmlAttributeSpan {
  readonly key: string;
  readonly value: string;
  readonly leadingWsStart: number;
  readonly quoteStart: number;
  readonly attrEnd: number;
}

function isXmlAttrNameStart(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95;
}

function isXmlAttrNameCont(code: number): boolean {
  return (
    isXmlAttrNameStart(code) ||
    (code >= 48 && code <= 57) ||
    code === 58 ||
    code === 45 ||
    code === 46
  );
}

export function scanXmlAttributeSpans(text: string): XmlAttributeSpan[] {
  const spans: XmlAttributeSpan[] = [];
  const len = text.length;
  let i = 0;
  let endLimit = len;

  if (text.startsWith("<")) {
    i = 1;
    while (
      i < len &&
      !/\s/.test(text.charAt(i)) &&
      text.charAt(i) !== ">" &&
      text.charAt(i) !== "/"
    ) {
      i += 1;
    }
    if (text.endsWith("/>")) {
      endLimit = len - 2;
    } else if (text.endsWith(">")) {
      endLimit = len - 1;
    }
  }

  while (i < endLimit) {
    const wsStart = i;
    while (i < endLimit && /\s/.test(text.charAt(i))) {
      i += 1;
    }
    if (i >= endLimit) {
      break;
    }
    if (!isXmlAttrNameStart(text.charCodeAt(i))) {
      i += 1;
      continue;
    }
    const keyStart = i;
    i += 1;
    while (i < endLimit && isXmlAttrNameCont(text.charCodeAt(i))) {
      i += 1;
    }
    const keyEnd = i;
    let j = i;
    while (j < endLimit && /\s/.test(text.charAt(j))) {
      j += 1;
    }
    if (j >= endLimit || text.charCodeAt(j) !== 61) {
      i = j;
      continue;
    }
    j += 1;
    while (j < endLimit && /\s/.test(text.charAt(j))) {
      j += 1;
    }
    if (j >= endLimit) {
      i = j;
      continue;
    }
    const quoteCode = text.charCodeAt(j);
    if (quoteCode !== 34 && quoteCode !== 39) {
      i = j;
      continue;
    }
    const quoteChar = quoteCode === 34 ? '"' : "'";
    const qEnd = text.indexOf(quoteChar, j + 1);
    if (qEnd < 0 || qEnd >= endLimit) {
      break;
    }
    spans.push({
      key: text.slice(keyStart, keyEnd),
      value: text.slice(j + 1, qEnd),
      leadingWsStart: wsStart,
      quoteStart: j,
      attrEnd: qEnd + 1,
    });
    i = qEnd + 1;
  }
  return spans;
}

export function parseXmlAttributes(openTagHeader: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  Object.setPrototypeOf(attrs, null);
  for (const span of scanXmlAttributeSpans(openTagHeader)) {
    if (!isPrototypePollutionKey(span.key)) {
      attrs[span.key] = span.value;
    }
  }
  return attrs;
}

/** Raw, undecoded value. Matching attribute names inside quoted text are ignored. */
export function readXmlTagAttr(header: string, targetName: string): string | undefined {
  const name = targetName.toLowerCase();
  return scanXmlAttributeSpans(header).find((span) => span.key.toLowerCase() === name)?.value;
}

function escapeXmlAttrForDoubleQuotes(raw: string): string {
  return raw
    .replace(BARE_AMP_RE, "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

export function setTagAttribute(openTag: string, attrName: string, attrValue: string): string {
  const encoded = escapeXmlAttrForDoubleQuotes(attrValue);
  for (const span of scanXmlAttributeSpans(openTag)) {
    if (span.key.toLowerCase() === attrName.toLowerCase()) {
      return `${openTag.slice(0, span.quoteStart)}"${encoded}"${openTag.slice(span.attrEnd)}`;
    }
  }
  const closePos = openTag.endsWith("/>") ? openTag.length - 2 : openTag.length - 1;
  return `${openTag.slice(0, closePos)} ${attrName}="${encoded}"${openTag.slice(closePos)}`;
}

export function removeTagAttribute(openTag: string, attrName: string): string {
  for (const span of scanXmlAttributeSpans(openTag)) {
    if (span.key.toLowerCase() === attrName.toLowerCase()) {
      return `${openTag.slice(0, span.leadingWsStart)}${openTag.slice(span.attrEnd)}`;
    }
  }
  return openTag;
}
