import {
  MANAGED_HOLDING_MS,
  revocationCauseSchema,
  type ManagedAllocation,
} from "./managed-contract.js";

export function canPurge(item: ManagedAllocation, now: number) {
  return (
    item.phase === "quarantined" &&
    item.quarantinedAt !== null &&
    item.quarantinedAt + MANAGED_HOLDING_MS <= now &&
    item.snapshot !== null &&
    item.grant !== null &&
    item.reviewedAt !== null &&
    item.hold === null
  );
}

const legacyReasons = new Set([
  "The owner resumed; its prior cleanup grant is revoked.",
  "The owner resumed or its lifecycle could not be verified. The prior cleanup grant is revoked.",
]);

export function pendingRecovery(item: ManagedAllocation) {
  return (
    (item.grant?.kind === "native-release" ||
      (item.grant?.kind === "owner-ended" &&
        item.disposition === "disposable-when-owner-ends")) &&
    item.grant.recovery === true &&
    item.reviewedAt === null &&
    (item.phase === "proposed" || item.phase === "quarantined")
  );
}

export function canReviewRecovery(item: ManagedAllocation) {
  return (
    pendingRecovery(item) &&
    item.hold === null &&
    item.snapshot !== null &&
    item.consumers.every((consumer) => consumer.releasedAt !== null)
  );
}

export function needsRecovery(item: ManagedAllocation) {
  if (item.grant !== null) return pendingRecovery(item);

  if (item.phase === "quarantined") return true;

  if (item.phase !== "kept") return false;

  return item.revocation
    ? item.revocation.reason === "snapshot-changed" ||
        revocationCauseSchema.safeParse(item.revocation.reason).success
    : legacyReasons.has(item.reason ?? "");
}

export function recoveryRow(item: ManagedAllocation) {
  const missing =
    item.hold?.code === "path-missing" ||
    item.hold?.code === "quarantine-missing";

  const outputs = new Set([
    ...(item.storage?.expectedOutputs ?? []),
    ...(item.closeout?.retainedOutputs.map((output) => output.path) ?? []),
  ]);

  const prior = item.outputVerification;

  const copies = new Set(
    prior?.outputs
      .filter((output) => output.sourceRelativePath && outputs.has(output.path))
      .map((output) => output.path),
  );

  const pendingConsumers = item.consumers.filter(
    (consumer) => consumer.releasedAt === null,
  ).length;

  const next =
    item.investigation?.reason ??
    (pendingRecovery(item)
      ? "Review the renewed release before cleanup."
      : item.revocation?.reason === "keep"
        ? "The owner chose to keep these files. Respect this hold."
        : missing
          ? "Locate the missing allocation before recovery."
          : item.hold !== null
            ? "Resolve the recorded hold and inspect again."
            : pendingConsumers
              ? "Confirm that every consumer has finished."
              : outputs.size === 0
                ? "Have the owner account for all outputs before a fresh release."
                : "Have the owner verify each source and destination and submit a fresh release.");

  return {
    hostId: item.hostId,
    id: item.id,
    ownerThreadId: item.ownerThreadId,
    revision: item.revision,
    snapshotDigest: item.snapshot?.digest ?? null,
    ...(item.investigation && { investigation: item.investigation }),
    phase: item.phase,
    status: pendingRecovery(item)
      ? "awaiting-review"
      : item.revocation || item.phase === "quarantined"
        ? "revoked"
        : "legacy-uncertain",
    revokedAt: item.revocation?.at ?? null,
    reason: item.revocation?.reason ?? item.reason,
    quarantinedAt: item.quarantinedAt,
    createdAt: item.createdAt,
    hold: item.hold?.code ?? null,
    recordedLogicalBytes: missing
      ? null
      : (item.snapshot?.logicalBytes ?? null),
    pendingConsumers,
    declaredOutputs: outputs.size,
    previouslyMatchedCopies: copies.size,
    lastVerifiedAt: prior?.verifiedAt ?? null,
    next,
  };
}

export function recoverySummary(items: readonly ManagedAllocation[]) {
  const rows = items.filter(needsRecovery).map(recoveryRow);

  return {
    total: rows.length,
    recordedLogicalBytes: rows.reduce(
      (sum, row) => sum + (row.recordedLogicalBytes ?? 0),
      0,
    ),
    unmeasured: rows.filter((row) => row.recordedLogicalBytes === null).length,
    rows,
  };
}
