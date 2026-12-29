// SPDX-License-Identifier: GPL-3.0-only
import { clearSlotRedTextGate } from "@pob4agents/analyzer";
import { AppError, EXIT_CODES } from "@pob4agents/core";
import {
  type BridgeClient,
  type ElasticReadonlyPool,
  pushUndoEntry,
  stepHistory,
} from "@pob4agents/lua-bridge";
import type { DaemonSlotRecord, SlotSnapshotEntry } from "./types.js";

type SlotChange =
  | { readonly kind: "load" | "undo" | "redo" }
  | { readonly kind: "edit"; readonly beforeCode: string | null };

export interface SlotCommitEffects {
  readonly client?: BridgeClient | null | undefined;
  readonly replicas?: ElasticReadonlyPool | null | undefined;
  readonly persist: () => void;
}

function currentEntry(rec: DaemonSlotRecord, before: string | null): SlotSnapshotEntry | null {
  if (before === null) return null;
  return {
    code: before,
    sourceLabel: rec.sourceLabel,
    buildInfo: rec.buildInfo !== null ? { ...rec.buildInfo } : null,
  };
}

/** Raw engine calls also change the revision, but may have no exportable snapshot. */
export function invalidateSlotRevision(
  rec: DaemonSlotRecord,
  replicas: ElasticReadonlyPool | null | undefined,
): void {
  rec.rev += 1;
  rec.lastLoadSnapshot = undefined;
  replicas?.invalidateSlot(rec.slotName);
}

/**
 * Publish only after the engine accepted the build, while still holding its slot lock.
 * A load starts a new history step even for a forced reload. An unchanged edit does not.
 * Undo/redo move the entry that was peeked before the engine import.
 */
export function commitSlotSnapshot(
  rec: DaemonSlotRecord,
  next: SlotSnapshotEntry,
  change: SlotChange,
  effects: SlotCommitEffects,
): void {
  if (!next.code.trim()) {
    throw new AppError("POE2-BRIDGE-ERROR", "BridgeError", "Cannot commit an empty build.", {
      exitCode: EXIT_CODES.ENGINE_UNAVAILABLE,
    });
  }
  const before =
    change.kind === "edit" ? (change.beforeCode ?? rec.committedCode) : rec.committedCode;
  const previous = currentEntry(rec, before);
  const snapshotChanged = rec.committedCode !== next.code || rec.buildInfo !== next.buildInfo;
  const changed = change.kind !== "edit" || before !== next.code;
  if (change.kind === "undo" || change.kind === "redo") {
    stepHistory(rec, change.kind, previous);
  } else if (changed) {
    if (previous !== null) pushUndoEntry(rec, previous);
    else rec.redoStack.length = 0;
  }
  rec.committedCode = next.code;
  rec.sourceLabel = next.sourceLabel;
  rec.buildInfo = next.buildInfo;
  rec.pendingRehydrate = false;
  effects.client?.recordLoadedBuild(next.code, next.buildInfo ?? undefined);
  if (changed) {
    invalidateSlotRevision(rec, effects.replicas);
    // Edits refresh the gate against the previous key to keep a matching acknowledgement.
    if (change.kind !== "edit") clearSlotRedTextGate(rec);
  }
  if (changed || snapshotChanged) effects.persist();
}
