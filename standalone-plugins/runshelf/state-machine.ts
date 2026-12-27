import {
  runshelfControlSchema,
  runshelfPayloadSchema,
  type RunShelfControl,
  type RunShelfData,
  type SessionReference,
} from "./contracts.ts";

function readControl(payload: RunShelfData | null): RunShelfControl | null {
  if (!payload) return null;
  const parsed = runshelfPayloadSchema.safeParse(payload);

  if (!parsed.success || !parsed.data.control) return null;
  const control = runshelfControlSchema.safeParse(parsed.data.control);

  return control.success ? control.data : null;
}

export function markUnavailable(ref: SessionReference, now: number): SessionReference {
  if (ref.state === "closed" || ref.state === "cleanup_pending") {
    return ref;
  }

  return {
    ...ref,
    state: "unavailable",
    updatedAt: now,
  };
}

export function beginReconcile(ref: SessionReference, now: number): SessionReference {
  if (ref.state === "closed" || ref.state === "cleanup_pending") {
    return ref;
  }

  return {
    ...ref,
    state: "reconciling",
    updatedAt: now,
  };
}

export function applyReconciledInspect(
  ref: SessionReference,
  inspectPayload: RunShelfData | null,
  errorCode: string | null,
  now: number,
): SessionReference {
  if (errorCode === "not-found") {
    return {
      ...ref,
      state: "closed",
      cleanupReason: null,
      updatedAt: now,
      lastVerifiedAt: now,
    };
  }

  const control = readControl(inspectPayload);

  if (!control) {
    return markUnavailable(ref, now);
  }

  const epoch = control.epoch ?? ref.ownershipEpoch;
  const retention = control.browserRetention ?? ref.retentionPolicy;
  const profileName = control.browserProfileName ?? ref.profileName;
  const controlState = control.state;

  if (controlState === "human" || controlState === "humanPending") {
    return {
      ...ref,
      ownershipEpoch: epoch,
      retentionPolicy: "persistent",
      profileName,
      state: "preserved",
      cleanupReason: null,
      updatedAt: now,
      lastVerifiedAt: now,
    };
  }

  if (controlState === "recoveryUncertain") {
    return {
      ...ref,
      ownershipEpoch: epoch,
      retentionPolicy: retention,
      profileName,
      state: "preserved",
      cleanupReason: null,
      updatedAt: now,
      lastVerifiedAt: now,
    };
  }

  if (control.taskID !== undefined && control.taskID !== null && control.taskID !== ref.taskId) {
    return {
      ...ref,
      ownershipEpoch: epoch,
      retentionPolicy: retention,
      profileName,
      state: "preserved",
      cleanupReason: null,
      updatedAt: now,
      lastVerifiedAt: now,
    };
  }

  if (ref.state === "cleanup_pending") {
    if (retention === "persistent") {
      return {
        ...ref,
        ownershipEpoch: epoch,
        retentionPolicy: "persistent",
        profileName,
        state: "preserved",
        cleanupReason: null,
        updatedAt: now,
        lastVerifiedAt: now,
      };
    }

    return {
      ...ref,
      ownershipEpoch: epoch,
      retentionPolicy: retention,
      profileName,
      updatedAt: now,
      lastVerifiedAt: now,
    };
  }

  return {
    ...ref,
    ownershipEpoch: epoch,
    retentionPolicy: retention,
    profileName,
    state: "available",
    cleanupReason: null,
    updatedAt: now,
    lastVerifiedAt: now,
  };
}

export function markCleanupPending(
  ref: SessionReference,
  reason: string,
  now: number,
): SessionReference {
  if (ref.state === "closed" || ref.state === "preserved" || ref.retentionPolicy === "persistent") {
    return ref;
  }

  return {
    ...ref,
    state: "cleanup_pending",
    cleanupReason: reason,
    updatedAt: now,
  };
}

export type CleanupOutcome = "cleaned" | "already-gone" | "preserved" | "retryable";

export function applyCleanupOutcome(
  ref: SessionReference,
  outcome: CleanupOutcome,
  now: number,
): SessionReference {
  switch (outcome) {
    case "cleaned":
    case "already-gone":
      return {
        ...ref,
        state: "closed",
        cleanupReason: null,
        updatedAt: now,
        lastVerifiedAt: now,
      };
    case "preserved":
      return {
        ...ref,
        state: "preserved",
        cleanupReason: null,
        updatedAt: now,
        lastVerifiedAt: now,
      };
    case "retryable":
      return {
        ...ref,
        state: "cleanup_pending",
        updatedAt: now,
      };
  }
}

export function updateEpochAndRetention(
  ref: SessionReference,
  payload: RunShelfData | null,
  now: number,
): SessionReference {
  if (!payload) return ref;
  const parsed = runshelfPayloadSchema.safeParse(payload);

  if (!parsed.success) return ref;
  const data = parsed.data;

  if (data.deleted === true) {
    return {
      ...ref,
      state: "closed",
      cleanupReason: null,
      updatedAt: now,
      lastVerifiedAt: now,
    };
  }

  const control = data.control ?? null;
  const epoch = control?.epoch ?? data.epoch ?? ref.ownershipEpoch;

  const retention = control?.browserRetention ?? data.retentionMode ?? ref.retentionPolicy;

  const profileName = control?.browserProfileName ?? data.profileName ?? ref.profileName;

  if (control?.state === "human" || control?.state === "humanPending") {
    return {
      ...ref,
      ownershipEpoch: epoch,
      retentionPolicy: "persistent",
      profileName,
      state: "preserved",
      updatedAt: now,
      lastVerifiedAt: now,
    };
  }

  return {
    ...ref,
    ownershipEpoch: epoch,
    retentionPolicy: retention,
    profileName,
    state: ref.state === "cleanup_pending" ? "cleanup_pending" : "available",
    updatedAt: now,
    lastRenewedAt: now,
    lastVerifiedAt: now,
  };
}
