import {
  getThreadPluginMetadata,
  patchThreadPluginMetadata,
  type DbQueryConnection,
} from "@omnyo/db";
import { z } from "zod";
import { idleConflict } from "./idle-move-state.js";

export const TEMPORARY_COPY_PLUGIN_ID = "environment-temporary-copy";

const PENDING_RETURN_KEY = "pendingReturn";

export const MAX_CONTINUE_PROMPT_CHARS = 16_000;

const pendingReturnSchema = z
  .object({
    environmentId: z.string().min(1),
    targetHostId: z.string().min(1),
    ownerUserId: z.string().min(1),
    continuePrompt: z.string().min(1).max(MAX_CONTINUE_PROMPT_CHARS).nullable(),
    requestedAt: z.number().int().nonnegative(),
  })
  .strict();

export type PendingReturn = z.infer<typeof pendingReturnSchema>;

export function clearPendingReturn(
  db: DbQueryConnection,
  threadId: string,
): void {
  const result = patchThreadPluginMetadata(db, {
    threadId,
    pluginId: TEMPORARY_COPY_PLUGIN_ID,
    set: {},
    remove: [PENDING_RETURN_KEY],
  });

  if (!result.ok) idleConflict("Unable to clear the scheduled return.");
}

export function readPendingReturn(
  db: DbQueryConnection,
  threadId: string,
): PendingReturn | null {
  const stored = getThreadPluginMetadata(
    db,
    threadId,
    TEMPORARY_COPY_PLUGIN_ID,
  );

  if (stored.corrupt) return null;

  const parsed = pendingReturnSchema.safeParse(
    stored.metadata[PENDING_RETURN_KEY],
  );

  return parsed.success ? parsed.data : null;
}

export function scheduleReturn(
  db: DbQueryConnection,
  threadId: string,
  pending: PendingReturn,
) {
  const prior = readPendingReturn(db, threadId);

  if (prior) {
    if (
      pending.ownerUserId !== prior.ownerUserId ||
      pending.environmentId !== prior.environmentId ||
      pending.targetHostId !== prior.targetHostId ||
      pending.continuePrompt !== prior.continuePrompt
    )
      idleConflict("This chat already has a different return scheduled.");

    return;
  }

  const result = patchThreadPluginMetadata(db, {
    threadId,
    pluginId: TEMPORARY_COPY_PLUGIN_ID,
    set: { [PENDING_RETURN_KEY]: pending },
    remove: [],
  });

  if (!result.ok)
    idleConflict(
      "Could not schedule returning this chat. Check its preferences.",
    );
}
