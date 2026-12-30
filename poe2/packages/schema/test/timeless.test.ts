// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseDaemonRpcParams, TimelessRankInputSchema } from "@pob4agents/schema";

const heroic = {
  family: "heroic",
  socketId: 21984,
  conqueror: "Vorana",
  seeds: [100, 8000],
  overrides: [],
  metric: "dps",
};
const undying = {
  ...heroic,
  family: "undying",
  conqueror: " Amanamu ",
  seeds: [79, 30977],
  overrides: [" Unburdened Shadow ", "Certain Hand"],
  metric: "ehp",
};

describe("timeless_rank RPC", () => {
  it("includes both family endpoints and preserves input order after trimming", () => {
    for (const request of [heroic, undying]) {
      const result = parseDaemonRpcParams("timeless_rank", { request, extra: "ignored" });
      assert.ok(result.success);
      assert.deepEqual(result.data, {
        request: {
          ...request,
          conqueror: request.conqueror.trim(),
          overrides: request.overrides.map((s) => s.trim()),
        },
      });
    }
  });

  it("rejects invalid seeds at their original index in either family", () => {
    for (const [request, invalid] of [
      [heroic, [1, 99, 8001, 30977, 331.5, "331"]],
      [undying, [0, 78, 30978, 65535, 331.5, "331"]],
    ] as const) {
      for (const seed of invalid) {
        const result = parseDaemonRpcParams("timeless_rank", {
          request: { ...request, seeds: [331, seed] },
        });
        assert.ok(!result.success, String(seed));
        assert.deepEqual(result.error.issues[0]?.path, ["request", "seeds", 1]);
      }
    }
  });

  it("limits each shortlist to 1–256 distinct entries", () => {
    const full = Array.from({ length: 256 }, (_, i) => 100 + i);
    for (const request of [heroic, undying]) {
      assert.ok(TimelessRankInputSchema.safeParse({ ...request, seeds: full }).success);
      for (const seeds of [[], [100, 100], [...full, 356]]) {
        assert.ok(!TimelessRankInputSchema.safeParse({ ...request, seeds }).success);
      }
    }
  });

  it("allows up to two nonblank overrides only for Undying Hate", () => {
    for (const request of [
      { ...heroic, overrides: ["Certain Hand"] },
      { ...undying, overrides: [" "] },
      { ...undying, overrides: [...undying.overrides, "Spiritkeeper"] },
    ]) {
      const result = parseDaemonRpcParams("timeless_rank", { request });
      assert.ok(!result.success);
      assert.deepEqual(result.error.issues[0]?.path.slice(0, 2), ["request", "overrides"]);
    }
    for (const overrides of [[], ["Certain Hand"]]) {
      assert.ok(TimelessRankInputSchema.safeParse({ ...undying, overrides }).success);
    }
  });

  it("does not accept apply at either level of the read-only action", () => {
    for (const apply of [true, false, "true", 1]) {
      for (const params of [{ request: heroic, apply }, { request: { ...heroic, apply } }]) {
        const result = parseDaemonRpcParams("timeless_rank", params);
        assert.ok(!result.success);
        assert.match(result.error.message, /apply/);
      }
    }
  });
});
