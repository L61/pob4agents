// SPDX-License-Identifier: GPL-3.0-only
import { AppError, EXIT_CODES, echoArg } from "@pob4agents/core";
import {
  DAEMON_RPC_PARAMS,
  type DaemonRpcAction,
  isDaemonRpcAction,
  parseDaemonRpcParams,
} from "@pob4agents/schema";
import type { DaemonRpcHandler, DaemonRpcRegistrar } from "./types.js";

type RawHandler = (input: unknown) => Promise<Record<string, unknown>>;

/** Bind validation to registration so every invocation sees the output of its own schema. */
export class DaemonRpcRegistry implements DaemonRpcRegistrar {
  private readonly handlers = new Map<DaemonRpcAction, RawHandler>();

  registerRpcHandler<A extends DaemonRpcAction>(action: A, handler: DaemonRpcHandler<A>): void {
    this.handlers.set(action, async (input) => {
      const checked = parseDaemonRpcParams(action, input);
      if (!checked.success) {
        const issue = checked.error.issues[0];
        const where =
          issue === undefined || issue.path.length === 0 ? "" : `${issue.path.join(".")}: `;
        throw new AppError(
          "POE2-INVALID-ARGS",
          "InvalidArgs",
          `Invalid params for daemon RPC action '${action}': ${where}${issue?.message ?? "invalid"}.`,
          { exitCode: EXIT_CODES.INVALID_ARGS },
        );
      }
      return handler(checked.data);
    });
  }

  registeredActions(): DaemonRpcAction[] {
    return [...this.handlers.keys()];
  }

  assertComplete(): void {
    const unhandled = Object.keys(DAEMON_RPC_PARAMS).filter(
      (action) => !isDaemonRpcAction(action) || !this.handlers.has(action),
    );
    if (unhandled.length > 0) {
      throw new Error(`Daemon RPC actions without a handler: ${unhandled.join(", ")}.`);
    }
  }

  async dispatch(action: string, input: unknown): Promise<Record<string, unknown>> {
    if (!isDaemonRpcAction(action)) {
      throw new AppError(
        "POE2-INVALID-ARGS",
        "InvalidArgs",
        `Unknown daemon RPC action: '${echoArg(action)}'.`,
        { exitCode: EXIT_CODES.INVALID_ARGS },
      );
    }
    const handler = this.handlers.get(action);
    if (handler === undefined) throw new Error(`Daemon RPC action '${action}' has no handler.`);
    return handler(input);
  }
}
