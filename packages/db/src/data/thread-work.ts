import { inArray, sql } from "drizzle-orm";
import {
  archiveCommitmentsSchema,
  parsePersistedPluginMetadata,
  threadWorkAssessmentSchema,
  threadWorkSignalsSchema,
  type PublishThreadWork,
  type JsonValue,
  type ThreadWorkSignals,
  type ThreadWorkAssessment,
} from "@omnyo/domain";
import type { DbConnection, DbQueryConnection } from "../connection.js";
import { threadPluginMetadata, events } from "../schema.js";
import {
  getThreadConversationSequences,
  type ThreadConversationSequences,
} from "./events.js";
import {
  getThreadPluginMetadata,
  patchThreadPluginMetadata,
} from "./thread-plugin-metadata.js";

const coreNamespace = "omnyo-core-work";

const revisionKey = "obligationRevision";

const historyRewriteKey = "historyRewriteRevision";

const unarchiveKey = "unarchiveRevision";

const signalsKey = "experimental_work_signals";

const assessmentKey = "experimental_work_assessment";

function storedObservation(
  value: JsonValue | undefined,
): { version: number; value: JsonValue; intentRevision: number | null } | null {
  if (
    value === null ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    typeof value.version !== "number" ||
    !Number.isSafeInteger(value.version) ||
    value.version < 0 ||
    value.value === undefined
  )
    return null;

  return {
    version: value.version,
    value: value.value,
    intentRevision:
      typeof value.intentRevision === "number" &&
      Number.isSafeInteger(value.intentRevision)
        ? value.intentRevision
        : null,
  };
}

export interface StoredThreadWork {
  obligationRevision: number;
  historyRewriteRevision: number;
  unarchiveRevision: number;
  conversation: ThreadConversationSequences;
  signals: Array<{
    version: number;
    value: ThreadWorkSignals;
    pluginId: string;
    intentRevision: number | null;
  }>;
  pendingArchiveObjective?: string;
  archiveInvalidThrough?: number;
  archiveCommitments?: ReturnType<typeof archiveCommitmentsSchema.parse>;
  assessments: Array<{
    version: number;
    value: ThreadWorkAssessment;
    pluginId: string;
  }>;
  corrupt: boolean;
}

export function readStoredThreadWork(
  db: DbConnection,
  ids: readonly string[],
): Map<string, StoredThreadWork> {
  const result = new Map<string, StoredThreadWork>(
    ids.map((id) => [
      id,
      {
        obligationRevision: 0,
        historyRewriteRevision: 0,
        unarchiveRevision: 0,
        conversation: { lastInput: 0, lastStarted: 0, lastCompleted: 0 },
        signals: [],
        assessments: [],
        corrupt: false,
      },
    ]),
  );

  for (let offset = 0; offset < ids.length; offset += 400) {
    const batch = ids.slice(offset, offset + 400);

    for (const [threadId, conversation] of Object.entries(
      getThreadConversationSequences(db, batch),
    )) {
      const state = result.get(threadId);

      if (state) state.conversation = conversation;
    }

    for (const row of db
      .select()
      .from(threadPluginMetadata)
      .where(inArray(threadPluginMetadata.threadId, batch))
      .all()) {
      const state = result.get(row.threadId);

      if (!state) continue;
      const metadata = parsePersistedPluginMetadata(row.metadataJson);

      if (metadata === undefined) {
        state.corrupt ||=
          row.pluginId === coreNamespace ||
          row.metadataJson.includes(signalsKey) ||
          row.metadataJson.includes(assessmentKey);
        continue;
      }

      if (row.pluginId === coreNamespace) {
        const invalid = metadata.archiveInvalidThrough;

        if (typeof invalid === "number" && Number.isSafeInteger(invalid))
          state.archiveInvalidThrough = invalid;
        else if (invalid !== undefined) state.corrupt = true;
        const revision = metadata[revisionKey];

        if (
          typeof revision === "number" &&
          Number.isSafeInteger(revision) &&
          revision >= 0
        )
          state.obligationRevision = revision;
        else state.corrupt = true;

        const reopened = metadata[unarchiveKey];

        if (
          typeof reopened === "number" &&
          Number.isSafeInteger(reopened) &&
          reopened > 0
        )
          state.unarchiveRevision = reopened;
        else if (reopened !== undefined) state.corrupt = true;

        const rewrites = metadata[historyRewriteKey];

        if (typeof rewrites === "number" && Number.isSafeInteger(rewrites))
          state.historyRewriteRevision = rewrites;
      }

      if (
        row.pluginId === "omnyo--composer-predictions" &&
        "pendingArchiveObjective" in metadata
      ) {
        const goal = metadata.pendingArchiveObjective;

        if (typeof goal === "string" && goal.trim() && goal.length <= 160)
          state.pendingArchiveObjective = goal;
        else state.corrupt = true;
      }

      if (
        row.pluginId === "omnyo--composer-predictions" &&
        "archiveCommitments" in metadata
      ) {
        const parsed = archiveCommitmentsSchema.safeParse(
          metadata.archiveCommitments,
        );

        if (parsed.success) state.archiveCommitments = parsed.data;
        else state.corrupt = true;
      }

      if (signalsKey in metadata) {
        const observation = storedObservation(metadata[signalsKey]);
        const parsed = threadWorkSignalsSchema.safeParse(observation?.value);

        if (observation !== null && parsed.success)
          state.signals.push({
            version: observation.version,
            value: parsed.data,
            pluginId: row.pluginId,
            intentRevision: observation.intentRevision,
          });
        else state.corrupt = true;
      }

      if (assessmentKey in metadata) {
        const observation = storedObservation(metadata[assessmentKey]);
        const parsed = threadWorkAssessmentSchema.safeParse(observation?.value);

        if (observation !== null && parsed.success)
          state.assessments.push({
            version: observation.version,
            value: parsed.data,
            pluginId: row.pluginId,
          });
        else state.corrupt = true;
      }
    }
  }

  return result;
}

export function advanceThreadUnarchiveRevision(
  tx: DbQueryConnection,
  threadId: string,
): void {
  const { metadata, corrupt } = getThreadPluginMetadata(
    tx,
    threadId,
    coreNamespace,
  );

  const prior = metadata[unarchiveKey];

  if (
    corrupt ||
    (prior !== undefined &&
      (typeof prior !== "number" || !Number.isSafeInteger(prior) || prior <= 0))
  )
    return;

  const metadataJson = JSON.stringify({
    [revisionKey]: 0,
    ...metadata,
    [unarchiveKey]: (prior ?? 0) + 1,
  });

  tx.insert(threadPluginMetadata)
    .values({ threadId, pluginId: coreNamespace, metadataJson })
    .onConflictDoUpdate({
      target: [threadPluginMetadata.threadId, threadPluginMetadata.pluginId],
      set: { metadataJson },
    })
    .run();
}

function advanceCoreRevision(
  db: DbConnection,
  threadId: string,
  key: string,
): void {
  const current = getThreadPluginMetadata(db, threadId, coreNamespace);
  const revision = current.metadata[key];
  patchThreadPluginMetadata(db, {
    threadId,
    pluginId: coreNamespace,
    set: {
      [key]:
        (typeof revision === "number" &&
        Number.isSafeInteger(revision) &&
        revision >= 0
          ? revision
          : 0) + 1,
    },
    remove: [],
  });
}

export function advanceThreadWorkObligationRevision(
  db: DbConnection,
  threadId: string,
): void {
  advanceCoreRevision(db, threadId, revisionKey);
}

export function advanceThreadHistoryRewriteRevision(
  db: DbConnection,
  threadId: string,
): void {
  advanceCoreRevision(db, threadId, historyRewriteKey);
}

export function invalidateArchiveAssessment(
  db: DbQueryConnection,
  threadId: string,
): void {
  const last = db.get<{ seq: number }>(
    sql`SELECT sequence AS seq FROM ${events} WHERE thread_id=${threadId} AND type='turn/completed' ORDER BY sequence DESC LIMIT 1`,
  );

  if (!last) return;

  const { metadata, corrupt } = getThreadPluginMetadata(
    db,
    threadId,
    coreNamespace,
  );

  if (corrupt || metadata.archiveInvalidThrough === last.seq) return;

  const metadataJson = JSON.stringify({
    ...metadata,
    archiveInvalidThrough: last.seq,
  });

  db.insert(threadPluginMetadata)
    .values({ threadId, pluginId: coreNamespace, metadataJson })
    .onConflictDoUpdate({
      target: [threadPluginMetadata.threadId, threadPluginMetadata.pluginId],
      set: { metadataJson },
    })
    .run();
}

export function publishThreadWork(
  db: DbConnection,
  threadId: string,
  input: PublishThreadWork,
): boolean {
  const key =
    input.contribution.kind === "assessment" ? assessmentKey : signalsKey;

  const value =
    input.contribution.kind === "assessment"
      ? input.contribution.assessment
      : input.contribution.signals;

  const current = getThreadPluginMetadata(db, threadId, input.pluginId);

  const revision = getThreadPluginMetadata(db, threadId, coreNamespace)
    .metadata[revisionKey];

  const nextRevision =
    (typeof revision === "number" &&
    Number.isSafeInteger(revision) &&
    revision >= 0
      ? revision
      : 0) + 1;

  const previous = current.metadata[key];
  const parsed = storedObservation(previous);

  if (
    parsed !== null &&
    JSON.stringify(parsed.value) === JSON.stringify(value) &&
    (input.contribution.kind === "assessment" ||
      input.contribution.signals.postponement === null ||
      parsed.intentRevision === nextRevision - 1)
  )
    return false;

  const result = patchThreadPluginMetadata(db, {
    threadId,
    pluginId: input.pluginId,
    set: {
      [key]: {
        version: (parsed?.version ?? 0) + 1,
        value,
        intentRevision:
          input.contribution.kind === "signals" ? nextRevision : null,
      },
    },
    remove: [],
  });

  if (!result.ok)
    throw new Error("Work observation exceeds the thread metadata limit");

  if (input.contribution.kind === "signals") {
    advanceThreadWorkObligationRevision(db, threadId);

    const before = threadWorkSignalsSchema.safeParse(parsed?.value).data;

    const obligations = (signal?: ThreadWorkSignals) =>
      JSON.stringify([
        signal?.complete ?? true,
        signal?.activity ?? [],
        signal?.waits ?? [],
        signal?.failures ?? [],
      ]);

    if (obligations(before) !== obligations(input.contribution.signals))
      invalidateArchiveAssessment(db, threadId);
  }

  return true;
}
