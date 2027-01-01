import {
  environmentAttemptSchema,
  type EnvironmentAttempt,
} from "../environments/environment-attempt.js";
import { z } from "zod";
import {
  createThreadProvisioningId,
  getThreadStartupContext,
  threads,
  type DbConnection,
  type DbTransaction,
} from "@omnyo/db";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import {
  claudeProfileBindingSchema,
  threadCreateOriginSchema,
  environmentMachineSelectionSchema,
  flattenPromptInputGroups,
  type PromptInput,
  jsonValueSchema,
  promptInputSchema,
  resolvedThreadExecutionOptionsSchema,
  clientTurnRequestIdSchema,
  threadTurnInitiatorSchema,
} from "@omnyo/domain";

export function hiddenRetryInput(
  request: { input: PromptInput[]; inputGroups?: PromptInput[][] },
  extra: PromptInput[][] = [],
) {
  const agentOnly = (block: PromptInput): PromptInput => ({
    ...block,
    visibility: "agent-only",
  });

  if (!request.inputGroups && !extra.length)
    return { input: request.input.map(agentOnly) };

  const inputGroups = [
    ...(request.inputGroups ?? [request.input]).map((group) =>
      group.map(agentOnly),
    ),
    ...extra,
  ];

  return { inputGroups, input: flattenPromptInputGroups(inputGroups) };
}

const reuseIntentSchema = z.object({
  type: z.literal("reuse"),
  environmentId: z.string().min(1),
});

const providerIntentSchema = z.object({
  type: z.literal("provider"),
  environmentProviderId: z.string().min(1),
  machine: environmentMachineSelectionSchema,
  inputs: jsonValueSchema.nullable(),
  selectionResolved: z.boolean().default(true),
  automaticOrigin: z.string().min(1).optional(),
});

export const threadProvisionEnvironmentIntentSchema = z.discriminatedUnion(
  "type",
  [reuseIntentSchema, providerIntentSchema],
);

export const threadForkDescriptorSchema = z.object({
  sourceProviderThreadId: z.string().min(1),
  sourceProviderCheckpointId: z.string().min(1).optional(),
  restoreArchivedSource: z.boolean().default(true),
});

const checkoutSetupSchema = z.object({
  hostId: z.string().min(1),
  path: z.string().min(1),
  environmentProviderId: z.string().min(1),
  requestIds: z.array(clientTurnRequestIdSchema).min(1),
  inputMappings: z
    .array(z.object({ from: z.string(), to: z.string() }))
    .optional(),
  missingInputs: z.array(z.string()).optional(),
  placement: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("initial"), remoteHash: z.string() }),
    z.object({ kind: z.literal("resume"), remoteHash: z.string().optional() }),
    z.object({
      kind: z.literal("verified"),
      fingerprint: z.string(),
      sourceId: z.string(),
      directoryIdentity: z.string(),
    }),
  ]),
});

export type CheckoutSetup = z.infer<typeof checkoutSetupSchema>;

export const overflowReturnSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("start"),
    intent: providerIntentSchema,
    binding: claudeProfileBindingSchema.nullable(),
    origin: threadCreateOriginSchema.nullable(),
    originPluginId: z.string().nullable(),
    unprofiled: z.literal(true).optional(),
  }),
  z.object({ kind: z.literal("follow-up") }),
]);

export const threadProvisionCommonPayloadSchema = z.object({
  overflowReturn: overflowReturnSchema.optional(),
  historyTransfer: z
    .object({
      origin: z.string(),
      target: z.string(),
      includeOlder: z.boolean(),
      sourceEnvironmentId: z.string(),
    })
    .optional(),
  checkout: checkoutSetupSchema.optional(),
  clientRequestId: clientTurnRequestIdSchema,
  environmentIntent: threadProvisionEnvironmentIntentSchema,
  execution: resolvedThreadExecutionOptionsSchema.nullable(),
  fork: threadForkDescriptorSchema.nullable().default(null),
  input: z.array(promptInputSchema),
  inputGroups: z.array(z.array(promptInputSchema).min(1)).min(1).optional(),
  titleProvided: z.boolean(),
  seedWithoutRun: z.boolean().default(false),
  silentSettle: z.boolean().default(false),
  initiator: threadTurnInitiatorSchema.default("user"),
  senderThreadId: z.string().nullable().default(null),
});

export type ThreadForkDescriptor = z.infer<typeof threadForkDescriptorSchema>;

export type ThreadProvisionEnvironmentIntent = z.infer<
  typeof threadProvisionEnvironmentIntentSchema
>;

type ThreadProvisionOperationPayload = z.infer<
  typeof threadProvisionCommonPayloadSchema
>;

interface ThreadProvisioningState {
  overflowReservation?: EnvironmentAttempt;
  environmentId: string | null;
  provisionEventSequence: number | null;
  provisioningId: string;
  workspaceReadyEventSequence: number | null;
}

export interface ThreadProvisionContext {
  request: ThreadProvisionOperationPayload;
  state: ThreadProvisioningState;
}

export const persistedThreadProvisionContextSchema = z.object({
  request: threadProvisionCommonPayloadSchema,
  state: z.object({
    overflowReservation: environmentAttemptSchema.optional(),
    environmentId: z.string().nullable(),
    provisionEventSequence: z.number().nullable(),
    provisioningId: z.string(),
    workspaceReadyEventSequence: z.number().nullable(),
  }),
});

const providerSchedules = new Map<
  string,
  {
    provisioningId: string;
    environmentProviderId: string;
    timer: NodeJS.Timeout;
  }
>();

export function saveThreadProvisionContext(entry: {
  db: DbConnection | DbTransaction;
  replace: boolean;
  context: ThreadProvisionContext;
  threadId: string;
}): void {
  if (
    !persistThreadProvisionContext(
      entry.db,
      entry.threadId,
      entry.context,
      entry.replace,
    )
  )
    return;
  const existing = providerSchedules.get(entry.threadId);

  if (
    existing !== undefined &&
    (existing.provisioningId !== entry.context.state.provisioningId ||
      entry.context.request.environmentIntent.type === "reuse")
  )
    clearThreadProvisionSchedule(entry.threadId);
}

export function setThreadProvisionSchedule(
  threadId: string,
  schedule: {
    provisioningId: string;
    environmentProviderId: string;
    timer: NodeJS.Timeout;
  },
): void {
  clearThreadProvisionSchedule(threadId);
  providerSchedules.set(threadId, schedule);
}

export function clearThreadProvisionSchedule(threadId: string): void {
  const schedule = providerSchedules.get(threadId);

  if (schedule !== undefined) clearTimeout(schedule.timer);
  providerSchedules.delete(threadId);
}

export function clearAllThreadProvisionSchedules(): void {
  for (const threadId of providerSchedules.keys())
    clearThreadProvisionSchedule(threadId);
}

export function getThreadProvisionContext(
  db: DbConnection | DbTransaction,
  threadId: string,
): ThreadProvisionContext | null {
  const thread = db
    .select({ status: threads.status })
    .from(threads)
    .where(eq(threads.id, threadId))
    .get();

  return thread?.status === "starting" || thread?.status === "stopping"
    ? readThreadProvisionContext(db, threadId)
    : null;
}

export function listThreadProvisionSchedules() {
  return [...providerSchedules].map(([threadId, schedule]) => ({
    threadId,
    ...schedule,
  }));
}

function persistThreadProvisionContext(
  db: DbConnection | DbTransaction,
  threadId: string,
  context: ThreadProvisionContext,
  replace: boolean,
): boolean {
  const persisted = persistedThreadProvisionContextSchema.parse(context);

  return (
    db
      .update(threads)
      .set({
        startupContext: JSON.stringify({ kind: "provisioning", ...persisted }),
      })
      .where(
        and(
          eq(threads.id, threadId),
          eq(threads.status, "starting"),
          replace
            ? undefined
            : or(
                isNull(threads.startupContext),
                sql`json_extract(${threads.startupContext}, '$.kind') = 'provisioning' AND json_extract(${threads.startupContext}, '$.state.provisioningId') = ${context.state.provisioningId}`,
              ),
        ),
      )
      .run().changes > 0
  );
}

export function readThreadStartupContextOfKind<T>(
  db: DbConnection | DbTransaction,
  threadId: string,
  kind: "pending" | "provisioning" | "dispatched",
  schema: z.ZodType<T>,
): T | null {
  const stored = getThreadStartupContext(db, threadId);

  if (stored === null) return null;
  const value: unknown = JSON.parse(stored);

  const header = z
    .object({ kind: z.enum(["pending", "provisioning", "dispatched"]) })
    .parse(value);

  if (header.kind !== kind) return null;

  return schema.parse(value);
}

export function readThreadProvisionContext(
  db: DbConnection | DbTransaction,
  threadId: string,
): ThreadProvisionContext | null {
  return readThreadStartupContextOfKind(
    db,
    threadId,
    "provisioning",
    persistedThreadProvisionContextSchema,
  );
}

export function replaceFailedCheckout(
  tx: DbTransaction,
  threadId: string,
  ownerUserId: string,
  expected: ThreadProvisionContext,
  request: ThreadProvisionContext["request"],
): boolean {
  const saved = getThreadStartupContext(tx, threadId);

  if (!saved) return false;
  const current = readThreadProvisionContext(tx, threadId);

  if (!current || JSON.stringify(current) !== JSON.stringify(expected))
    return false;

  const next = persistedThreadProvisionContextSchema.parse({
    request,
    state: { ...current.state, provisioningId: createThreadProvisioningId() },
  });

  return (
    tx
      .update(threads)
      .set({
        startupContext: JSON.stringify({ kind: "provisioning", ...next }),
        updatedAt: Date.now(),
      })
      .where(
        and(
          eq(threads.id, threadId),
          eq(threads.ownerUserId, ownerUserId),
          eq(threads.status, "error"),
          isNull(threads.deletedAt),
          isNull(threads.archivedAt),
          eq(threads.startupContext, saved),
        ),
      )
      .run().changes === 1
  );
}

export function createThreadStartup(
  request: z.input<typeof threadProvisionCommonPayloadSchema>,
): ThreadProvisionContext {
  return {
    request: threadProvisionCommonPayloadSchema.parse(request),
    state: {
      environmentId: null,
      provisioningId: createThreadProvisioningId(),
      provisionEventSequence: null,
      workspaceReadyEventSequence: null,
    },
  };
}
