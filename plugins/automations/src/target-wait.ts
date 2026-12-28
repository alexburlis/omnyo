import type { PluginApi } from "@omnyo/plugin-sdk";
import {
  decodeAutomationRow,
  getAutomation,
  listAllAutomations,
  reviewedAction,
  type AutomationEnvValues,
  type Db,
} from "./data.js";

export type TargetWaitApi = Pick<PluginApi, "log"> & {
  sdk: {
    experimental_inbox: Pick<
      PluginApi["sdk"]["experimental_inbox"],
      "waits" | "cancelWait" | "registerWait"
    >;
  };
};

const TARGET_CONTINUATION_GRACE_MS = 60 * 60 * 1_000;

const WAIT_FOR_MAX = 60;

type Pending = { writes: Map<string, Promise<unknown>>; retry: Set<string> };

const pending = new WeakMap<Db, Pending>();

async function lookup(api: TargetWaitApi, threadId: string, key: string) {
  try {
    const { waits } = await api.sdk.experimental_inbox.waits({ threadId });

    return waits.find((wait) => wait.key === key);
  } catch (error) {
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === "thread_not_found"
    )
      return null;
    throw error;
  }
}

async function reconcile(
  api: TargetWaitApi,
  threadId: string,
  automationId: string,
  desired: { label: string; nextRunAt: number } | null,
) {
  const key = `automation-run:${automationId}`;
  const inbox = api.sdk.experimental_inbox;
  const current = await lookup(api, threadId, key);

  if (current === null) return;
  const label = desired?.label ?? "";

  const forText =
    label.length <= WAIT_FOR_MAX
      ? label
      : `${label.slice(0, WAIT_FOR_MAX - 1)}…`;

  const by = desired ? desired.nextRunAt + TARGET_CONTINUATION_GRACE_MS : null;

  if (current) {
    if (
      current.ownerAccepted ||
      current.createdBy === "owner" ||
      current.kind !== "event" ||
      current.conditions.length !== 1 ||
      current.conditions[0]?.key !== `event:${key}`
    ) {
      if (desired)
        api.log.warn(
          `Cannot update ${key}: another wait owns this key on ${threadId}.`,
        );

      return;
    }

    if (
      desired &&
      current.status === "live" &&
      current.forText === forText &&
      current.deadline === by
    )
      return;
    await inbox.cancelWait({ threadId, waitId: current.id });
  }

  if (by !== null && by > Date.now()) {
    await inbox.registerWait({
      threadId,
      wait: { key, for: forText, events: [key], by },
    });
  }
}

export async function changeTarget<T>(
  api: TargetWaitApi,
  db: Db,
  id: string,
  commit: () => T,
  nextThreadId?: string | null,
): Promise<T> {
  const state = pending.get(db) ?? {
    writes: new Map<string, Promise<unknown>>(),
    retry: new Set<string>(),
  };

  pending.set(db, state);

  const write = async () => {
    try {
      if (nextThreadId !== undefined) {
        const previous = getAutomation(db, id)?.targetThreadId;

        if (previous && previous !== nextThreadId)
          await reconcile(api, previous, id, null);
      }

      return commit();
    } finally {
      state.retry.delete(id);
      const row = getAutomation(db, id);

      if (row?.targetThreadId) {
        try {
          await reconcile(
            api,
            row.targetThreadId,
            id,
            row.enabled && row.nextRunAt !== null
              ? {
                  label: `${row.name.trim()} ${row.triggerType === "once" ? "runs once" : "runs again"}`,
                  nextRunAt: row.nextRunAt,
                }
              : null,
          );
        } catch (error) {
          const status =
            error instanceof Error && "status" in error
              ? error.status
              : undefined;

          if (status !== 400 && status !== 409) state.retry.add(id);
          api.log.warn(
            `Could not sync ${id} on ${row.targetThreadId}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    }
  };

  const result = (state.writes.get(id) ?? Promise.resolve()).then(write, write);
  state.writes.set(id, result);

  try {
    return await result;
  } finally {
    if (state.writes.get(id) === result) state.writes.delete(id);
  }
}

export function syncTargetWait(api: TargetWaitApi, db: Db, id: string) {
  return changeTarget(api, db, id, () => undefined);
}

export async function recoverTargetWaits(
  api: TargetWaitApi,
  db: Db,
  env?: AutomationEnvValues,
) {
  const ids = env
    ? listAllAutomations(db)
        .filter(
          (row) =>
            row.targetThreadId !== null &&
            reviewedAction(db, row.id) === null &&
            !("error" in decodeAutomationRow(row, env)),
        )
        .map((row) => row.id)
    : [...(pending.get(db)?.retry ?? [])];

  for (let offset = 0; offset < ids.length; offset += 10) {
    await Promise.all(
      ids.slice(offset, offset + 10).map((id) => syncTargetWait(api, db, id)),
    );
  }
}
