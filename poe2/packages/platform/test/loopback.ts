// SPDX-License-Identifier: GPL-3.0-only
import { once } from "node:events";
import type { Server } from "node:net";

/** Resolve a bound TCP port or propagate the listen error to the test or setup hook. */
export async function listenLoopback(server: Server): Promise<number> {
  await once(server.listen(0, "127.0.0.1"), "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP port");
  return address.port;
}
