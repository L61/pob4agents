// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import { it } from "node:test";
import { AppError } from "@pob4agents/core";
import { type SnapshotWorker, withCowSnapshot } from "@pob4agents/lua-bridge";

// The engine stays alive on failure. Only the transaction can tell the caller to reload.
function trial(restore: "refuse" | "drift" | "unreadable", emptyExport = false) {
  const refusal = new Error("private import diagnostic");
  const exportError = new Error("private export diagnostic");
  const calls: string[] = [];
  let level = 92;
  const worker: SnapshotWorker = {
    slotName: "main",
    lastGoodCode: "saved",
    hasLoadedBuild: true,
    isAlive: () => true,
    getCaps: () => ({}),
    getGeneration: () => 1,
    getRequestCount: () => calls.length,
    async call(method) {
      calls.push(method);
      if (method === "set_build_field") {
        level = 99;
        worker.lastGoodCode = "uncommitted";
      }
      // Other imports report success but leave the edited stats in place.
      if (method === "import_code" && restore === "refuse") throw refusal;
      if (method === "get_stats") return { stats: { Life: level } };
      if (method === "export_code") {
        if (emptyExport) return { code: "  " };
        if (restore === "drift") return { code: "drifted" };
        throw exportError;
      }
      return {};
    },
  };
  return { worker, calls, refusal, exportError };
}

async function edit(w: SnapshotWorker) {
  await w.call("set_build_field", { field: "level", value: 99 });
}

for (const action of ["mutation", "empty export", "failed export"]) {
  it(`keeps both causes and invalidates the worker on ${action} and rollback failure`, async () => {
    const { worker, calls, refusal, exportError } = trial("refuse", action === "empty export");
    const original = new Error("private mutation diagnostic");
    await assert.rejects(
      withCowSnapshot(
        worker,
        async (w) => {
          await edit(w);
          if (action === "mutation") throw original;
        },
        { apply: true },
      ),
      (err: unknown) => {
        assert.ok(err instanceof AppError && err.cause instanceof AggregateError);
        const causes: readonly unknown[] = err.cause.errors;
        if (action === "empty export") {
          assert.ok(causes[0] instanceof Error && /empty code/.test(causes[0].message));
        } else {
          assert.equal(causes[0], action === "mutation" ? original : exportError);
        }
        assert.equal(causes[1], refusal);
        assert.equal(err.exitCode, 5);
        assert.match(err.message, /rollback failed/i);
        assert.doesNotMatch(JSON.stringify(err.toCliErrorEnvelope()), /private/);
        return true;
      },
    );
    assert.equal(calls.filter((m) => m === "import_code").length, 1);
    assert.equal(worker.hasLoadedBuild, false);
    assert.equal(worker.lastGoodCode, "saved");
  });
}

it("invalidates a preview after a verification exception or a negative verification", async () => {
  for (const state of ["drift", "unreadable"] as const) {
    const { worker, exportError } = trial(state);
    const run = withCowSnapshot(worker, edit);
    if (state === "drift") assert.equal((await run).verified, false);
    else await assert.rejects(run, (err: unknown) => err === exportError);
    assert.equal(worker.hasLoadedBuild, false);
    assert.equal(worker.lastGoodCode, "saved");
  }
});

it("reports a failed mutation together with the subsequent restore drift", async () => {
  const { worker } = trial("drift");
  const original = new Error("mutation failed");
  await assert.rejects(
    withCowSnapshot(worker, async (w) => {
      await edit(w);
      throw original;
    }),
    (err: unknown) => {
      assert.ok(err instanceof AppError && err.cause instanceof AggregateError);
      const causes: readonly unknown[] = err.cause.errors;
      assert.equal(causes[0], original);
      assert.ok(causes[1] instanceof Error && /differ/.test(causes[1].message));
      return true;
    },
  );
  assert.equal(worker.hasLoadedBuild, false);
  assert.equal(worker.lastGoodCode, "saved");
});

it("verifies a successful import after the commit export failed", async () => {
  const { worker, calls } = trial("drift", true);
  await assert.rejects(withCowSnapshot(worker, edit, { apply: true }), (err: unknown) => {
    assert.ok(err instanceof AppError && err.cause instanceof AggregateError);
    const [operation, rollback]: readonly unknown[] = err.cause.errors;
    assert.ok(operation instanceof Error && /empty code/.test(operation.message));
    assert.ok(rollback instanceof Error && /differ/.test(rollback.message));
    return true;
  });
  assert.equal(calls.filter((m) => m === "import_code").length, 1);
  assert.equal(calls.filter((m) => m === "export_code").length, 1);
  assert.equal(worker.hasLoadedBuild, false);
  assert.equal(worker.lastGoodCode, "saved");
});
