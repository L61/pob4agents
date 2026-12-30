// SPDX-License-Identifier: GPL-3.0-only
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, type TestContext } from "node:test";
import { AppError, shareCodeToXml, xmlToShareCode } from "@pob4agents/core";
import { BridgeClient, type EngineCall } from "@pob4agents/lua-bridge";
import { DaemonManager } from "@pob4agents/pob2-cli";
import { resolveSlotRecoveryPath } from "../src/daemon/slot_recovery.js";

function codeFor(label: string) {
  return xmlToShareCode(`<PathOfBuilding2>
<Build className="Witch" level="90" ascendClassName="None" mainSocketGroup="1"/>
<Tree activeSpec="1"><Spec treeVersion="1_0" classId="1" nodes="21984,4810,7782"/></Tree>
<Skills activeSkillSet="1"><SkillSet id="1"/></Skills>
<Items activeItemSet="1"><ItemSet id="1"/></Items>
<Config activeConfigSet="1"><ConfigSet id="1"/></Config>
<Notes>${label}</Notes>
</PathOfBuilding2>`);
}

const candidateCode = codeFor("uncommitted trial");
const params = {
  target: " compare ",
  request: {
    family: "heroic",
    socketId: 21984,
    conqueror: " Vorana ",
    seeds: [331, 468],
    overrides: [],
    metric: "dps",
  },
};

// Exercise the real slot lock, gate, export and snapshot transaction. The fake
// engine deliberately changes both the exported XML and the measured stats.
class TrialBridge extends BridgeClient {
  code = "";
  snapshot = "";
  calls: string[] = [];
  evaluationError?: Error;
  failRestore = false;
  importError?: Error;
  driftOnImport = false;
  sameStats = false;
  reformatXml = false;
  missingXml = false;
  redText = false;

  override getCaps() {
    return { cowSnapshot: true, timelessRank: true };
  }

  override getRequestCount() {
    return this.calls.length;
  }

  override callBatch(calls: readonly EngineCall[]) {
    return Promise.all(calls.map(({ method, params }) => this.callRaw(method, params)));
  }

  override async callRaw(
    method: string,
    args: Readonly<Record<string, unknown>> = {},
  ): Promise<Record<string, unknown>> {
    this.calls.push(method);
    switch (method) {
      case "import_code":
        if (this.importError) throw this.importError;
        assert.equal(typeof args.code, "string");
        this.code = this.driftOnImport ? candidateCode : String(args.code);
        this.hasLoadedBuild = true;
        return { ok: true };
      case "export_code":
        return { code: this.code };
      case "save_xml": {
        if (this.missingXml) return {};
        const xml = shareCodeToXml(this.code);
        if (!this.reformatXml || !this.calls.includes("eval_timeless")) return { xml };
        return { xml: xml.replace("<Notes>current</Notes>", "\n   <Notes>current</Notes>\n") };
      }
      case "get_build_info":
        return { level: 90, className: "Witch", treeVersion: "1_0" };
      case "get_stats":
        return { stats: { FullDPS: !this.sameStats && this.code === candidateCode ? 120 : 100 } };
      case "red_text_probe":
        return {
          activeWeaponSet: 1,
          unsimulatedSkills: this.redText
            ? [
                {
                  skillName: "Spark",
                  issue: "missing_base_flags",
                  severity: "core",
                  isMainGroup: true,
                  missingBaseFlags: ["spell"],
                  reason: "Missing base flags",
                },
              ]
            : [],
        };
      case "cow_snapshot":
        this.snapshot = this.code;
        return { snapId: "before-trial" };
      case "cow_restore":
        assert.equal(args.snapId, "before-trial");
        if (this.failRestore) throw new Error("test restore failure");
        this.code = this.snapshot;
        return {};
      case "eval_timeless":
        this.code = candidateCode;
        if (this.evaluationError) throw this.evaluationError;
        return {
          dpsKey: "FullDPS",
          baseline: { dps: 100 },
          allocatedNotables: [4810, 7782],
          rows: [
            { seed: 331, dps: 120 },
            { seed: 468, dps: 110 },
          ],
        };
      default:
        return {};
    }
  }
}

async function loadedSlot(t: TestContext, redText = false) {
  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), "pob2-timeless-slot-"));
  const manager = new DaemonManager({
    token: "t".repeat(64),
    runtimeDir,
    engineDir: runtimeDir,
    offline: true,
    disableGlobalIdle: true,
    env: { POB2_RUNTIME_DIR: runtimeDir, POB2_NO_PREWARM: "1" },
    bridgeClientFactory: (slotName) =>
      new TrialBridge({ slotName, engineDir: runtimeDir, runtimeDir }),
  });
  t.after(async () => {
    await manager.shutdownAll();
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  });
  const target = "compare";
  const bridge = manager.getBridgePool()?.getSlot(target);
  assert.ok(bridge instanceof TrialBridge);
  bridge.redText = redText;
  // Keep real, nonempty history in both directions. An accidental commit would clear redo.
  for (const sourceLabel of ["previous", "current", "next"]) {
    await manager.dispatch("load", { target, sourceLabel, code: codeFor(sourceLabel) });
  }
  await manager.dispatch("undo", { target });
  const rec = manager.requireLoadedSlot(target);
  assert.equal(rec.undoStack.length, 1);
  assert.equal(rec.redoStack.length, 1);
  assert.equal(rec.sourceLabel, "current");
  assert.equal(rec.committedCode, bridge.code);
  const snapshot = async () =>
    structuredClone({
      rev: rec.rev,
      code: rec.committedCode,
      info: rec.buildInfo,
      sourceLabel: rec.sourceLabel,
      undo: rec.undoStack,
      redo: rec.redoStack,
      lastGoodCode: bridge.lastGoodCode,
      recovery: fs.readFileSync(resolveSlotRecoveryPath(runtimeDir), "utf8"),
      exported: await manager.dispatch("export", { target, include_xml: true }),
    });
  const before = await snapshot();
  assert.equal(before.exported.code, rec.committedCode);
  assert.equal(before.exported.xml, shareCodeToXml(bridge.code));
  bridge.calls.length = 0;
  return {
    manager,
    bridge,
    before,
    async check() {
      assert.deepEqual(await snapshot(), before);
      assert.equal(manager.hasLoadedSlot("main"), false);
    },
  };
}

function assertBothFailures(error: unknown, evaluation: Error, recovery: Error | RegExp) {
  assert.ok(error instanceof AppError);
  assert.equal(error.code, "POE2-BRIDGE-ERROR");
  assert.equal(error.category, "BridgeError");
  assert.equal(error.exitCode, 5);
  assert.ok(error.cause instanceof AggregateError);
  const causes: readonly unknown[] = error.cause.errors;
  assert.equal(causes.length, 2);
  assert.equal(causes[0], evaluation);
  if (recovery instanceof RegExp) {
    assert.ok(causes[1] instanceof Error);
    assert.match(causes[1].message, recovery);
  } else {
    assert.equal(causes[1], recovery);
  }
  assert.match(error.message, /rollback failed/i);
  assert.doesNotMatch(
    JSON.stringify(error.toCliErrorEnvelope()),
    /private|test restore failure|changed the restored build XML|uncommitted trial/i,
  );
  return true;
}

describe("timeless_rank on a loaded build", () => {
  it("restores a successful trial without changing export, revision, recovery or history", async (t) => {
    const { manager, bridge, before, check } = await loadedSlot(t);
    const result = await manager.dispatch("timeless_rank", params);
    assert.partialDeepStrictEqual(result, { applied: false, verified: true, rev: before.rev });
    assert.equal(result.restoreFallback, undefined);
    assert.equal(bridge.hasLoadedBuild, true);
    assert.equal(bridge.calls.filter((m) => m === "eval_timeless").length, 1);
    assert.ok(bridge.calls.includes("cow_restore"));
    assert.equal(bridge.code, before.code);
    await check();
    const redo = await manager.dispatch("redo", { target: "compare" });
    assert.equal(redo.sourceLabel, "next");
    assert.equal(bridge.code, before.redo[0]?.code);
  });

  it("blocks an unacknowledged red-text gate before taking a snapshot or evaluating", async (t) => {
    const { manager, bridge, check } = await loadedSlot(t, true);
    await assert.rejects(
      manager.dispatch("timeless_rank", params),
      (error: unknown) => error instanceof AppError && error.code === "RED_TEXT_GATE_REQUIRED",
    );
    assert.ok(!bridge.calls.includes("cow_snapshot"));
    assert.ok(!bridge.calls.includes("eval_timeless"));
    await check();
  });

  it("rolls back a partially evaluated batch when the engine throws", async (t) => {
    const { manager, bridge, before, check } = await loadedSlot(t);
    const evaluation = new Error("private evaluation failure");
    bridge.evaluationError = evaluation;
    await assert.rejects(manager.dispatch("timeless_rank", params), (err) => err === evaluation);
    assert.equal(bridge.hasLoadedBuild, true);
    assert.equal(bridge.calls.filter((m) => m === "cow_restore").length, 1);
    assert.equal(bridge.calls.filter((m) => m === "save_xml").length, 2);
    assert.equal(bridge.code, before.code);
    await check();
  });

  it("verifies a fallback reimport after a failed CoW restore", async (t) => {
    const { manager, bridge, before, check } = await loadedSlot(t);
    bridge.failRestore = true;
    const result = await manager.dispatch("timeless_rank", params);
    assert.equal(result.verified, true);
    assert.match(String(result.restoreFallback), /test restore failure/);
    assert.ok(bridge.calls.includes("import_code"));
    assert.equal(bridge.code, before.code);
    await check();
  });

  it("rejects an unverified fallback and never exports the failed trial", async (t) => {
    const { manager, bridge, before, check } = await loadedSlot(t);
    bridge.failRestore = true;
    bridge.driftOnImport = true;
    await assert.rejects(manager.dispatch("timeless_rank", params), /could not verify/);
    assert.equal(bridge.hasLoadedBuild, false);
    await check();
    bridge.failRestore = false;
    bridge.driftOnImport = false;
    bridge.calls.length = 0;
    const result = await manager.dispatch("timeless_rank", params);
    assert.equal(result.verified, true);
    assert.equal(bridge.calls[0], "import_code");
    assert.equal(bridge.code, before.code);
    await check();
  });

  it("retains both errors privately when evaluation and fallback import fail", async (t) => {
    const { manager, bridge, check } = await loadedSlot(t);
    const evaluation = new Error("private evaluation failure");
    const reimport = new Error("private reimport failure");
    bridge.evaluationError = evaluation;
    bridge.failRestore = true;
    bridge.importError = reimport;
    await assert.rejects(manager.dispatch("timeless_rank", params), (err) =>
      assertBothFailures(err, evaluation, reimport),
    );
    assert.equal(bridge.calls.filter((m) => m === "cow_restore").length, 1);
    assert.equal(bridge.calls.filter((m) => m === "import_code").length, 1);
    assert.equal(bridge.hasLoadedBuild, false);
    assert.equal(bridge.code, candidateCode);
    await check();

    // The next request must reload first. A persistent import failure cannot run another trial.
    bridge.calls.length = 0;
    await assert.rejects(manager.dispatch("timeless_rank", params), (err) => err === reimport);
    assert.deepEqual(bridge.calls, ["import_code"]);
    assert.equal(bridge.hasLoadedBuild, false);
    await check();
  });

  it("retains evaluation and XML drift errors even when the fallback restores the stats", async (t) => {
    const { manager, bridge, before, check } = await loadedSlot(t);
    const evaluation = new Error("private evaluation failure");
    bridge.evaluationError = evaluation;
    bridge.failRestore = true;
    bridge.driftOnImport = true;
    bridge.sameStats = true;
    await assert.rejects(manager.dispatch("timeless_rank", params), (err) =>
      assertBothFailures(err, evaluation, /changed the restored build XML/),
    );
    assert.equal(bridge.calls.filter((m) => m === "cow_restore").length, 1);
    assert.equal(bridge.calls.filter((m) => m === "import_code").length, 1);
    assert.equal(bridge.calls.filter((m) => m === "save_xml").length, 2);
    assert.equal(bridge.hasLoadedBuild, false);
    assert.equal(bridge.code, candidateCode);
    await check();

    delete bridge.evaluationError;
    bridge.failRestore = false;
    bridge.driftOnImport = false;
    bridge.sameStats = false;
    bridge.calls.length = 0;
    const result = await manager.dispatch("timeless_rank", params);
    assert.equal(bridge.calls[0], "import_code");
    assert.equal(bridge.code, before.code);
    assert.equal(result.verified, true);
    await check();
  });

  it("detects a changed build even when its recalculated stats are identical", async (t) => {
    const { manager, bridge, check } = await loadedSlot(t);
    bridge.sameStats = true;
    bridge.failRestore = true;
    bridge.driftOnImport = true;
    await assert.rejects(manager.dispatch("timeless_rank", params), /restored build/);
    assert.equal(bridge.hasLoadedBuild, false);
    await check();
  });

  it("allows harmless XML formatting differences after a verified rollback", async (t) => {
    const { manager, bridge, before, check } = await loadedSlot(t);
    bridge.reformatXml = true;
    const result = await manager.dispatch("timeless_rank", params);
    assert.equal(result.verified, true);
    const xml = await bridge.call("save_xml", {});
    assert.notEqual(xml.xml, before.exported.xml);
    bridge.reformatXml = false;
    await check();
  });

  it("stops before evaluation when the engine cannot export the build to verify", async (t) => {
    const { manager, bridge, check } = await loadedSlot(t);
    bridge.missingXml = true;
    await assert.rejects(manager.dispatch("timeless_rank", params), /readable build XML/);
    assert.ok(!bridge.calls.includes("cow_snapshot"));
    assert.ok(!bridge.calls.includes("eval_timeless"));
    bridge.missingXml = false;
    await check();
  });
});
