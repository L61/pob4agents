// SPDX-License-Identifier: GPL-3.0-only
import { readXmlTagAttr } from "./xml_attributes.js";

/** XML 1.0 `Char`: tab, LF, CR and U+0020..U+10FFFF without surrogates, U+FFFE and U+FFFF. */
function isXmlChar(cp: number): boolean {
  return (
    cp === 0x9 ||
    cp === 0xa ||
    cp === 0xd ||
    (cp >= 0x20 && cp <= 0xd7ff) ||
    (cp >= 0xe000 && cp <= 0xfffd) ||
    (cp >= 0x10000 && cp <= 0x10ffff)
  );
}

/**
 * Strip illegal XML 1.0 control characters (`\x00-\x08`, `\x0B`, `\x0C`, `\x0E-\x1F`, `\uFFFE`,
 * `\uFFFF`) and unpaired UTF-16 surrogates while preserving valid astral surrogate pairs.
 * Single linear O(N) pass with zero allocations when the input is already clean.
 */
export function stripIllegalXmlChars(value: string): string {
  let out = "";
  let chunkStart = 0;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 < value.length) {
        const next = value.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          i += 1;
          continue;
        }
      }
      out += value.slice(chunkStart, i);
      chunkStart = i + 1;
      continue;
    }
    if (!isXmlChar(code)) {
      out += value.slice(chunkStart, i);
      chunkStart = i + 1;
    }
  }
  if (chunkStart === 0) {
    return value;
  }
  return out + value.slice(chunkStart);
}

/**
 * Sanitize illegal XML 1.0 characters / lone surrogates and escape all five XML entities
 * (`& < > " '`), matching PoB2 `lua/xml.lua` `encodeContent` / `decodeContent`.
 */
export function escapeXmlText(value: string): string {
  return stripIllegalXmlChars(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

/** Format a double-quoted XML attribute value sanitized for PoB2 `lua/xml.lua`. */
export function pob2XmlAttr(value: string): string {
  return `"${escapeXmlText(value)}"`;
}

function fromCodePointOr(cp: number, fallback: string): string {
  return Number.isInteger(cp) && isXmlChar(cp) ? String.fromCodePoint(cp) : fallback;
}

/**
 * Decode the five named XML entities and numeric character references in one pass. A reference
 * to a character XML forbids (NUL, controls, surrogates, beyond U+10FFFF) stays as written.
 */
export function decodeXmlEntities(text: string): string {
  if (!text.includes("&")) {
    return text;
  }
  return text.replace(
    /&(apos|quot|lt|gt|amp|#\d+|#[xX][0-9a-fA-F]+);/g,
    (full, entity: string): string => {
      switch (entity) {
        case "apos":
          return "'";
        case "quot":
          return '"';
        case "lt":
          return "<";
        case "gt":
          return ">";
        case "amp":
          return "&";
        default:
          return entity.startsWith("#x") || entity.startsWith("#X")
            ? fromCodePointOr(Number.parseInt(entity.slice(2), 16), full)
            : fromCodePointOr(Number.parseInt(entity.slice(1), 10), full);
      }
    },
  );
}

/** The decoded value of attribute `name` in a tag's attribute text, if present. */
export function readXmlAttr(attrs: string, name: string): string | undefined {
  const raw = readXmlTagAttr(attrs, name);
  return raw === undefined ? undefined : decodeXmlEntities(raw);
}

function stripXmlCommentsOnce(text: string): string {
  let out = "";
  let cursor = 0;
  let removed = false;
  while (cursor < text.length) {
    const open = text.indexOf("<!--", cursor);
    if (open < 0) {
      out += text.slice(cursor);
      break;
    }
    const close = text.indexOf("-->", open + 4);
    if (close < 0) {
      // An earlier removal can re-form an opener that consumes this apparent tail.
      out += text.slice(cursor);
      break;
    }
    out += text.slice(cursor, open);
    cursor = close + 3;
    removed = true;
  }
  return removed ? out : text;
}

function collapseDeepXmlCommentSplices(text: string): string {
  const out: number[] = [];
  let openPos = -1;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    out.push(ch);
    const n = out.length;
    if (openPos === -1) {
      if (ch === 45 && n >= 4 && out[n - 4] === 60 && out[n - 3] === 33 && out[n - 2] === 45) {
        openPos = n - 4;
      }
    } else if (ch === 62 && n - openPos >= 7 && out[n - 3] === 45 && out[n - 2] === 45) {
      out.length = openPos;
      openPos = -1;
    }
  }
  if (openPos >= 0) out.length = openPos;
  let result = "";
  const chunkSize = 8192;
  for (let start = 0; start < out.length; start += chunkSize) {
    result += String.fromCharCode(...out.slice(start, start + chunkSize));
  }
  return result;
}

export function stripXmlComments(xml: string): string {
  let cur = xml;
  for (let pass = 0; pass < 8; pass += 1) {
    if (!cur.includes("<!--")) {
      return cur;
    }
    const next = stripXmlCommentsOnce(cur);
    if (next === cur) {
      return cur.slice(0, cur.indexOf("<!--"));
    }
    cur = next;
  }
  return cur.includes("<!--") ? collapseDeepXmlCommentSplices(cur) : cur;
}
