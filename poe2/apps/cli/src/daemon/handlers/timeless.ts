// SPDX-License-Identifier: GPL-3.0-only
import { prepareTimelessRank } from "@pob4agents/analyzer";
import { nonBlankString } from "@pob4agents/core";
import { loadTimelessCatalog } from "@pob4agents/game-store";
import type { DaemonRpcHost } from "../types.js";
import type { AblateGatedRunner } from "./ablate.js";

export function registerTimelessHandler(host: DaemonRpcHost, runGated: AblateGatedRunner): void {
  host.registerRpcHandler("timeless_rank", (params) =>
    runGated(
      nonBlankString(params.target),
      {
        ack: nonBlankString(params.red_text_ack),
        autonomous: params.autonomous === true,
      },
      prepareTimelessRank(
        loadTimelessCatalog({ assetsDir: host.assetsDir, env: host.getEnv() }),
        params.request,
      ),
    ),
  );
}
