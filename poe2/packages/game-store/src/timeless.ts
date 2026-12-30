// SPDX-License-Identifier: GPL-3.0-only
import path from "node:path";
import { AppError, EXIT_CODES } from "@pob4agents/core";
import { locatePoe2Assets } from "@pob4agents/lua-bridge";
import { type TimelessCatalog, TimelessCatalogSchema } from "@pob4agents/schema";
import { readCachedJsonFileSync } from "./gz_json_cache.js";

export function loadTimelessCatalog(
  options: Parameters<typeof locatePoe2Assets>[0] = {},
): TimelessCatalog {
  const { dataDir } = locatePoe2Assets(options);
  try {
    const raw = readCachedJsonFileSync(path.join(dataDir, "timeless_1_0.json.gz"), {
      maxOutputLength: 512 * 1024,
    });
    return TimelessCatalogSchema.parse(raw);
  } catch (cause) {
    throw new AppError(
      "POE2-SCHEMA-INVARIANT",
      "SchemaValidationError",
      "Missing or invalid 1.0 Timeless Jewel data. Reinstall the matching PoE2 assets.",
      { exitCode: EXIT_CODES.ENGINE_UNAVAILABLE, cause },
    );
  }
}
