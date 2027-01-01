import { defineRpcContract } from "@omnyo/plugin-sdk";
import { z } from "zod";

export const MANAGED_HOLDING_MS = 7 * 24 * 60 * 60 * 1000;

export const managedThreadIdSchema = z
  .string()
  .regex(/^thr_[a-zA-Z0-9_-]{4,100}$/);

export const managedProjectIdSchema = z
  .string()
  .regex(/^(?:prj|proj)_[a-zA-Z0-9_-]{4,100}$/);

export const managedHostIdSchema = z
  .string()
  .regex(
    /^(?:host|hst|machine|mac)_[a-zA-Z0-9_-]{4,100}$|^[0-9a-f]{8}-[0-9a-f-]{27}$/i,
  );

export const managedIdSchema = z.uuid();

export const managedDispositionSchema = z.enum([
  "disposable-when-owner-ends",
  "keep-until-released",
]);

const physicalPath = z
  .string()
  .min(1)
  .max(4096)
  .regex(/^(?:\/|[A-Za-z]:[\\/])/, "Use an absolute path.");

export const managedStorageSchema = z
  .object({
    role: z.enum([
      "build",
      "verification",
      "render",
      "source-snapshot",
      "vm-install",
      "temporary",
    ]),
    budgetBytes: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    minimumFreeBytes: z
      .number()
      .int()
      .nonnegative()
      .max(Number.MAX_SAFE_INTEGER),
    consumerThreadIds: z.array(managedThreadIdSchema).max(100).optional(),
    expectedOutputs: z
      .array(physicalPath)
      .max(100)
      .optional()
      .describe(
        "Only known absolute output paths. Omit this field for files relative to the new allocation.",
      ),
    restoreInputs: z
      .array(
        z
          .object({
            reference: z.string().trim().min(1).max(4096),
            sha256: z
              .string()
              .regex(/^[0-9a-f]{64}$/)
              .describe("Full lowercase SHA-256 of this input, 64 hex digits."),
          })
          .strict(),
      )
      .max(32),
  })
  .strict();

const sourceRelativePath = z
  .string()
  .min(1)
  .max(4096)
  .refine(
    (value) =>
      !/[\\:\0]/u.test(value) &&
      value
        .split("/")
        .every((part) => part !== "" && part !== "." && part !== ".."),
    "Use a slash-separated path inside the allocation.",
  );

export const outputVerificationSchema = z
  .object({
    version: z.literal(1),
    verifiedAt: z.number(),
    outputs: z
      .array(
        z
          .object({
            path: physicalPath,
            sourceRelativePath: sourceRelativePath.optional(),
            sha256: z.string().regex(/^[0-9a-f]{64}$/),
          })
          .strict(),
      )
      .max(100),
  })
  .strict();

export const displayedVerificationSchema = outputVerificationSchema.extend({
  outputs: z
    .array(
      outputVerificationSchema.shape.outputs.element.partial({ sha256: true }),
    )
    .max(100),
});

export const continuitySchema = z
  .object({
    epoch: z.string().regex(/^[0-9a-f]{64}$/),
    sequence: z.number().int().nonnegative(),
    unarchiveRevision: z.number().int().nonnegative(),
  })
  .strict();

export const managedEvidenceSchema = z
  .object({
    checkedAt: z.number().nonnegative(),
    matched: z.number().int().nonnegative(),
    declared: z.number().int().nonnegative(),
    unaccounted: z.number().int().nonnegative(),
    unsafeEntries: z.number().int().nonnegative(),
    receipt: z.enum([
      "match",
      "metadata-only",
      "different",
      "missing",
      "unknown",
    ]),
    protection: z.enum(["protected", "missing", "unknown"]),
    integrity: z.enum(["complete", "changed", "incomplete", "unavailable"]),
    snapshotMatches: z.boolean(),
    idle: z.boolean(),
  })
  .strict();

export type ManagedEvidence = z.infer<typeof managedEvidenceSchema>;

export const investigationSchema = z
  .object({
    status: z.enum([
      "wait",
      "protect",
      "investigate",
      "confirm",
      "ready",
      "review",
    ]),
    reason: z.string().min(1).max(500),
    checkedAt: z.number().nonnegative(),
    evidence: managedEvidenceSchema.optional(),
  })
  .strict();

export type ManagedInvestigation = z.infer<typeof investigationSchema>;

export const revocationSchema = z
  .object({
    at: z.number(),
    reason: z.string().min(1),
    suspended: continuitySchema.optional(),
  })
  .strict();

export const managedCloseoutSchema = z
  .object({
    outcome: z.enum(["success", "failure", "cancelled"]),
    retainedOutputs: z
      .array(
        z
          .object({
            path: physicalPath,
            sourceRelativePath: sourceRelativePath
              .optional()
              .describe(
                "For a copy, give its source relative to the allocation. Omit only for outputs produced directly outside scratch.",
              ),
            reason: z.string().trim().min(1).max(1000),
            removalCondition: z.string().trim().min(1).max(1000),
          })
          .strict(),
      )
      .max(100),
  })
  .strict();

export const managedPolicySchema = z
  .object({
    revision: z.number().int().nonnegative(),
    mode: z.enum(["review", "owner-approved"]),
    automaticExpiry: z.boolean(),
    expiryEnabledAt: z.number().nonnegative().nullable(),
    quarantineBudgetBytes: z.number().int().positive(),
    budgetScope: z.enum(["shared", "machine"]).optional(),
  })
  .strict();

export const defaultManagedPolicy = {
  revision: 0,
  mode: "review",
  automaticExpiry: false,
  expiryEnabledAt: null,
  quarantineBudgetBytes: 10 * 1024 ** 3,
  budgetScope: "machine",
} satisfies z.infer<typeof managedPolicySchema>;

export const managedPolicyDraftSchema = managedPolicySchema.omit({
  revision: true,
  expiryEnabledAt: true,
});

export type ManagedPolicyDraft = z.infer<typeof managedPolicyDraftSchema>;

export type ManagedPolicy = z.infer<typeof managedPolicySchema>;

export function budgetScopeFields(scope: ManagedPolicy["budgetScope"]) {
  return scope === undefined ? {} : { budgetScope: scope };
}

export const managedSnapshotSchema = z
  .object({
    digest: z.string().regex(/^[0-9a-f]{64}$/),
    logicalBytes: z.number().int().nonnegative(),
    allocatedBytes: z.number().int().nonnegative().optional(),
    entryCount: z.number().int().nonnegative(),
    capturedAt: z.number().nonnegative(),
  })
  .strict();

export const managedHoldSchema = z
  .object({
    code: z.string().min(1),
    message: z.string().min(1),
    at: z.number(),
  })
  .strict();

export const managedProducerProofSchema = z
  .object({
    revision: z.number().int().positive(),
    binding: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();

export const managedGrantSchema = z
  .object({
    kind: z.enum(["native-release", "owner-ended", "admin-override"]),
    at: z.number(),
    producer: managedProducerProofSchema.optional(),
    recovery: z.literal(true).optional(),
    continuity: continuitySchema.optional(),
  })
  .strict();

export const managedPhaseSchema = z.enum([
  "allocated",
  "kept",
  "proposed",
  "approved",
  "quarantine-intent",
  "quarantined",
  "restore-intent",
  "purge-intent",
  "removed",
]);

export type ManagedPhase = z.infer<typeof managedPhaseSchema>;

export type ManagedLifecycleState =
  | {
      kind: "active";
      phase:
        | "allocated"
        | "kept"
        | "proposed"
        | "approved"
        | "quarantine-intent";
    }
  | {
      kind: "trash";
      phase: "quarantined" | "restore-intent" | "purge-intent";
      quarantinedAt: number | null;
      purgeEligibleAt: number | null;
    }
  | {
      kind: "deleted";
      phase: "removed";
      removedLogicalBytes: number;
    };

export type ManagedLifecycleEvent =
  | {
      type: "enter-trash";
      quarantinedAt: number;
    }
  | { type: "restore" }
  | { type: "purge"; removedLogicalBytes: number }
  | { type: "prune-missing" };

export function managedLifecycleState(
  allocation: Pick<
    ManagedAllocation,
    "phase" | "quarantinedAt" | "purgeEligibleAt" | "removedLogicalBytes"
  >,
): ManagedLifecycleState {
  switch (allocation.phase) {
    case "allocated":
    case "kept":
    case "proposed":
    case "approved":
    case "quarantine-intent":
      return { kind: "active", phase: allocation.phase };

    case "quarantined":
    case "restore-intent":
    case "purge-intent": {
      const quarantinedAt = allocation.quarantinedAt;

      return {
        kind: "trash",
        phase: allocation.phase,
        quarantinedAt,
        purgeEligibleAt:
          allocation.purgeEligibleAt ??
          (quarantinedAt === null ? null : quarantinedAt + MANAGED_HOLDING_MS),
      };
    }

    case "removed":
      return {
        kind: "deleted",
        phase: "removed",
        removedLogicalBytes: allocation.removedLogicalBytes,
      };
    default: {
      const impossible: never = allocation.phase;
      throw impossible;
    }
  }
}

export function transitionManagedLifecycle(
  state: ManagedLifecycleState,
  event: ManagedLifecycleEvent,
): ManagedLifecycleState {
  switch (state.kind) {
    case "active":
      switch (event.type) {
        case "enter-trash":
          return {
            kind: "trash",
            phase: "quarantined",
            quarantinedAt: event.quarantinedAt,
            purgeEligibleAt: event.quarantinedAt + MANAGED_HOLDING_MS,
          };
        case "prune-missing":
          return { kind: "deleted", phase: "removed", removedLogicalBytes: 0 };
        case "purge":
          return {
            kind: "deleted",
            phase: "removed",
            removedLogicalBytes: event.removedLogicalBytes,
          };
        case "restore":
          return state;
      }

    case "trash":
      switch (event.type) {
        case "restore":
          return { kind: "active", phase: "kept" };
        case "purge":
          return {
            kind: "deleted",
            phase: "removed",
            removedLogicalBytes: event.removedLogicalBytes,
          };
        case "prune-missing":
          return { kind: "deleted", phase: "removed", removedLogicalBytes: 0 };
        case "enter-trash":
          return state;
      }

    case "deleted":
      return state;
    default: {
      const impossible: never = state;
      throw impossible;
    }
  }
}

export const managedAllocationSchema = z
  .object({
    id: managedIdSchema,
    hostId: managedHostIdSchema,
    ownerThreadId: managedThreadIdSchema,
    projectId: managedProjectIdSchema.nullable(),
    purpose: z.string(),
    disposition: managedDispositionSchema,
    storage: managedStorageSchema.nullable().default(null),
    closeout: managedCloseoutSchema.nullable().default(null),
    outputVerification: displayedVerificationSchema.optional(),
    outputPreview: outputVerificationSchema.optional(),
    revocation: revocationSchema.optional(),
    investigation: investigationSchema.optional(),
    createdAt: z.number(),
    revision: z.number().int().positive(),
    phase: managedPhaseSchema,
    path: z.string(),
    originalPath: z.string(),
    snapshot: managedSnapshotSchema.nullable(),
    grant: managedGrantSchema.nullable(),
    reviewedAt: z.number().nullable(),
    quarantinedAt: z.number().nullable(),
    purgeEligibleAt: z.number().nullable(),
    hold: managedHoldSchema.nullable(),
    consumers: z.array(
      z
        .object({
          threadId: managedThreadIdSchema,
          releasedAt: z.number().nullable(),
        })
        .strict(),
    ),
    removedLogicalBytes: z.number().int().nonnegative(),
    reason: z.string().nullable(),
  })
  .strict();

export type ManagedAllocation = z.infer<typeof managedAllocationSchema>;

export function missingQuarantine(item: ManagedAllocation) {
  return (
    item.phase === "quarantined" && item.hold?.code === "quarantine-missing"
  );
}

export function countedQuarantine(item: ManagedAllocation) {
  return item.phase === "quarantined" && !missingQuarantine(item);
}

export function allocationBudgetBytes(
  item: Pick<ManagedAllocation, "snapshot">,
): number {
  if (!item.snapshot) return 0;

  return item.snapshot.allocatedBytes ?? item.snapshot.logicalBytes;
}

export function budgetedQuarantine(item: ManagedAllocation): boolean {
  return (
    countedQuarantine(item) &&
    item.grant !== null &&
    (item.hold === null ||
      item.hold.code === "coordinator-hold" ||
      item.hold.code === "quarantine-unverified")
  );
}

export type ManagedSnapshot = z.infer<typeof managedSnapshotSchema>;

const exactFields = {
  id: managedIdSchema,
  revision: z.number().int().positive(),
  snapshotDigest: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .nullable()
    .describe(
      "Copy the current snapshot.digest from inspect. Send null when snapshot is null.",
    ),
};

const clientExactFields = {
  hostId: managedHostIdSchema,
  ...exactFields,
  snapshotDigest: z.string().regex(/^[0-9a-f]{64}$/),
};

const allocateFields = {
  requestKey: z
    .string()
    .min(1)
    .max(160)
    .regex(/^[a-zA-Z0-9._:-]+$/),
  purpose: z.string().trim().min(1).max(1000),
  disposition: managedDispositionSchema,
  storage: managedStorageSchema,
};

export const managedOwnerRequestSchema = z
  .object({
    request: z.discriminatedUnion("action", [
      z.object({ action: z.literal("allocate"), ...allocateFields }).strict(),
      z.object({ action: z.literal("list") }).strict(),
      z.object({ action: z.literal("inspect"), id: managedIdSchema }).strict(),
      z
        .object({
          action: z.literal("verify-outputs"),
          ...exactFields,
          closeout: managedCloseoutSchema,
        })
        .strict(),
      z
        .object({
          action: z.enum(["keep", "reuse"]),
          ...exactFields,
          reason: z.string().trim().min(1).max(1000),
        })
        .strict(),
      z
        .object({
          action: z.literal("release"),
          ...exactFields,
          reason: z.string().trim().min(1).max(1000),
          closeout: managedCloseoutSchema,
        })
        .strict(),
      z
        .object({
          action: z.literal("budget-extend"),
          ...exactFields,
          reason: z.string().trim().min(1).max(1000),
          budgetBytes: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
        })
        .strict(),
      z
        .object({
          action: z.literal("consumer-register"),
          ...exactFields,
          consumerThreadId: managedThreadIdSchema,
        })
        .strict(),
      z
        .object({ action: z.literal("consumer-release"), ...exactFields })
        .strict(),
    ]),
  })
  .strict();

export type ManagedOwnerRequest = z.infer<typeof managedOwnerRequestSchema>;

const previewDigest = z.string().regex(/^[0-9a-f]{64}$/);

export const managedAdminRequestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list") }).strict(),
  z
    .object({
      action: z.literal("investigate"),
      items: z.array(z.object(clientExactFields).strict()).min(1).max(10),
    })
    .strict(),
  z
    .object({
      action: z.literal("recovery-review-preview"),
      items: z.array(z.object(clientExactFields).strict()).min(1).max(50),
    })
    .strict(),
  z
    .object({
      action: z.literal("recovery-review-batch"),
      items: z.array(z.object(clientExactFields).strict()).min(1).max(50),
      previewDigest,
    })
    .strict(),
  z
    .object({
      action: z.literal("recovery-preview"),
      hostId: managedHostIdSchema.optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("namespace-preview"),
      hostId: managedHostIdSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal("namespace-reanchor"),
      hostId: managedHostIdSchema,
      previewDigest,
    })
    .strict(),
  z
    .object({ action: z.literal("receipt-preview"), ...clientExactFields })
    .strict(),
  z
    .object({
      action: z.literal("receipt-repair"),
      ...clientExactFields,
      previewDigest,
    })
    .strict(),
  z
    .object({
      action: z.literal("inspect"),
      hostId: managedHostIdSchema,
      id: managedIdSchema,
    })
    .strict(),
  z
    .object({
      action: z.enum(["review", "approve", "restore", "purge"]),
      ...clientExactFields,
      override: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal("policy-preview"),
      policy: managedPolicyDraftSchema,
    })
    .strict(),
  z
    .object({
      action: z.literal("configure"),
      policy: managedPolicyDraftSchema,
      expectedRevision: z.number().int().nonnegative(),
      previewDigest,
    })
    .strict(),
  z
    .object({
      action: z.literal("purge-preview"),
      items: z.array(z.object(clientExactFields).strict()).min(1).max(100),
    })
    .strict(),
  z
    .object({
      action: z.literal("purge-batch"),
      items: z.array(z.object(clientExactFields).strict()).min(1).max(100),
      previewDigest,
    })
    .strict(),
]);

export type ManagedAdminRequest = z.infer<typeof managedAdminRequestSchema>;

export const managedReceiptPreviewSchema = z
  .object({
    allocation: managedAllocationSchema,
    digest: previewDigest,
    outputs: z
      .array(outputVerificationSchema.shape.outputs.element.required())
      .min(1)
      .max(100),
  })
  .strict();

export const managedPreviewSchema = z
  .object({
    digest: z.string(),
    affectedCount: z.number().int().nonnegative(),
    eligibleCount: z.number().int().nonnegative(),
    quarantinedCount: z.number().int().nonnegative(),
    receiptOutputs: managedReceiptPreviewSchema.shape.outputs.optional(),
  })
  .strict();

export const managedFailureSchema = z
  .object({
    hostId: z.string(),
    allocationId: managedIdSchema.optional(),
    message: z.string(),
  })
  .strict();

export const managedStateSchema = z
  .object({
    preview: managedPreviewSchema.nullable(),
    policy: managedPolicySchema,
    allocations: z.array(managedAllocationSchema),
    failures: z.array(managedFailureSchema),
  })
  .strict();

export type ManagedState = z.infer<typeof managedStateSchema>;

export const managedRpc = defineRpcContract({
  managedRequest: {
    input: managedAdminRequestSchema,
    output: managedStateSchema,
  },
  managedState: { input: z.null(), output: managedStateSchema },
});

export const managedHostAllocateSchema = z
  .object({
    hostId: managedHostIdSchema,
    ownerThreadId: managedThreadIdSchema,
    projectId: managedProjectIdSchema.nullable(),
    ...allocateFields,
  })
  .strict();

export const revocationCauseSchema = z.enum([
  "allocation-changed",
  "producer-changed",
  "owner-end-changed",
  "owner-ack-missing",
  "owner-unarchived",
]);

export type RevocationCause = z.infer<typeof revocationCauseSchema>;

export const managedHostDecisionSchema = z
  .object({
    ...exactFields,
    actorThreadId: managedThreadIdSchema,
    decision: z.discriminatedUnion("action", [
      z
        .object({
          action: z.literal("verify-outputs"),
          closeout: managedCloseoutSchema,
        })
        .strict(),
      z
        .object({
          action: z.enum(["keep", "reuse"]),
          reason: z.string().min(1).max(1000),
        })
        .strict(),
      z
        .object({
          action: z.literal("release"),
          producer: managedProducerProofSchema.optional(),
          continuity: continuitySchema.optional(),
          reason: z.string().min(1).max(1000),
          closeout: managedCloseoutSchema,
        })
        .strict(),
      z
        .object({
          action: z.literal("budget-extend"),
          reason: z.string().min(1).max(1000),
          budgetBytes: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
        })
        .strict(),
      z
        .object({
          action: z.literal("consumer-register"),
          consumerThreadId: managedThreadIdSchema,
        })
        .strict(),
      z.object({ action: z.literal("consumer-release") }).strict(),
      z
        .object({
          action: z.literal("owner-ended"),
          retry: z
            .object({
              hostId: managedHostIdSchema,
              projectId: managedProjectIdSchema.nullable(),
              replacesProducer:
                managedProducerProofSchema.shape.binding.optional(),
            })
            .strict()
            .optional(),
        })
        .strict(),
      z
        .object({
          action: z.literal("owner-unarchived"),
          cause: revocationCauseSchema.optional(),
        })
        .strict(),
    ]),
  })
  .strict();

export const managedHostTransitionSchema = z
  .object({
    ...exactFields,
    action: z.enum(["quarantine", "restore", "purge"]),
    settledConsumerThreadIds: z.array(managedThreadIdSchema).max(100),
    expiryEnabledAt: z.number().nullable(),
    override: z.boolean().optional(),
  })
  .strict();

export const managedInventoryErrorSchema = z
  .object({
    id: z.string(),
    message: z.string(),
  })
  .strict();

export type ManagedInventoryError = z.infer<typeof managedInventoryErrorSchema>;

export const managedHostContract = defineRpcContract({
  managedReceiptPreview: {
    input: z.object(exactFields).strict(),
    output: managedReceiptPreviewSchema,
  },
  managedReceiptRepair: {
    input: z.object({ ...exactFields, previewDigest }).strict(),
    output: managedAllocationSchema,
  },
  managedInvestigate: {
    input: z.object(exactFields).strict(),
    output: managedEvidenceSchema,
  },
  managedReinstate: {
    input: z.object({ ...exactFields, continuity: continuitySchema }).strict(),
    output: managedAllocationSchema,
  },
  managedReanchor: {
    input: z
      .object({
        previewDigest: previewDigest.nullable(),
      })
      .strict(),
    output: z
      .object({
        digest: z.string(),
        allocationCount: z.number().int().nonnegative(),
        applied: z.boolean(),
      })
      .strict(),
  },
  managedAllocate: {
    input: managedHostAllocateSchema,
    output: managedAllocationSchema,
  },
  managedInspect: {
    input: z.object({ id: managedIdSchema }).strict(),
    output: managedAllocationSchema,
  },
  managedList: {
    input: z
      .union([
        z.object({ id: managedIdSchema }).strict(),
        z.literal("recovery-preview"),
      ])
      .nullable(),
    output: z.array(managedAllocationSchema),
  },
  managedListErrors: {
    input: z.null(),
    output: z.array(managedInventoryErrorSchema),
  },
  managedOwnerDecision: {
    input: managedHostDecisionSchema,
    output: managedAllocationSchema,
  },
  managedReview: {
    input: z
      .object({ ...exactFields, override: z.boolean().optional() })
      .strict(),
    output: managedAllocationSchema,
  },
  managedTransition: {
    input: managedHostTransitionSchema,
    output: managedAllocationSchema,
  },
  managedReconcile: {
    input: z.object({ id: managedIdSchema.nullable() }).strict(),
    output: z.array(managedAllocationSchema),
  },
});

export type ManagedHostAllocate = z.infer<typeof managedHostAllocateSchema>;

export type ManagedHostDecision = z.infer<typeof managedHostDecisionSchema>;

export type ManagedHostTransition = z.infer<typeof managedHostTransitionSchema>;
