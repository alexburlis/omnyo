import type { PluginApi, PluginThreadEventPayloads } from "@omnyo/plugin-sdk";
import { z } from "zod";
import {
  devServerShelfSchema,
  serversRealtimeChannel,
  type DevServerRow,
  type DevServerShelf,
  type DevServerShelfEntry,
  type DevServerShelfIndex,
} from "../contract.ts";

const activitySchema = z.array(
  z.object({
    preview_id: z.string(),
    last_online_at: z.number().nullable(),
    remembered_at: z.number(),
  }),
);

const shelfJsonRowSchema = z.object({
  shelf_json: z.string(),
});

const shelfCacheRowsSchema = z.array(
  z.object({
    thread_id: z.string(),
    shelf_json: z.string(),
  }),
);

const previewThreadIdsSchema = z.array(
  z.object({
    thread_id: z.string(),
  }),
);

type Activity = z.infer<typeof activitySchema>[number];

type PreviewStatus = DevServerRow["status"];

function isActive(row: DevServerRow): boolean {
  return row.status.state === "online" || row.status.state === "starting";
}

function byRecency(
  left: DevServerRow,
  right: DevServerRow,
  activity: Map<string, Activity>,
): number {
  return (
    (right.lastObservedOnlineAt ?? 0) - (left.lastObservedOnlineAt ?? 0) ||
    (activity.get(right.preview.id)?.remembered_at ?? right.preview.createdAt) -
      (activity.get(left.preview.id)?.remembered_at ?? left.preview.createdAt) ||
    left.preview.id.localeCompare(right.preview.id)
  );
}

export class DevServersService {
  private readonly pending = new Map<string, Promise<DevServerShelf>>();
  private readonly deleted = new Set<string>();
  private eventQueue: Promise<void> = Promise.resolve();
  private disposed = false;

  private enqueueEvent(work: () => Promise<void>): void {
    this.eventQueue = this.eventQueue.then(work, work);
  }

  constructor(private readonly api: PluginApi) {
    api.events.on("thread.deleted", ({ thread }) => {
      this.deleted.add(thread.id);
      this.pending.delete(thread.id);

      if (this.disposed) return;

      const database = this.api.storage.database();
      database.prepare("DELETE FROM dev_server_shelf_cache WHERE thread_id = ?").run(thread.id);
      database.prepare("DELETE FROM dev_server_activity WHERE thread_id = ?").run(thread.id);
    });
    api.events.on("experimental_preview.changed", (event) => {
      this.enqueueEvent(() => this.handlePreviewChanged(event));
    });
    api.events.on("thread.created", ({ thread }) => {
      if (
        (thread.originKind === "handoff" || thread.originKind === "fork") &&
        thread.sourceThreadId !== null &&
        thread.environmentId !== null
      ) {
        const { id, sourceThreadId, environmentId } = thread;
        this.enqueueEvent(() => this.inheritFromSourceThread(id, sourceThreadId, environmentId));
      }
    });
    api.onDispose(() => {
      this.disposed = true;
      this.pending.clear();
    });
  }

  index(): DevServerShelfIndex {
    this.requireAvailable("");

    const rows = shelfCacheRowsSchema.parse(
      this.api.storage
        .database()
        .prepare(
          "SELECT thread_id, shelf_json FROM dev_server_shelf_cache ORDER BY updated_at DESC LIMIT 64",
        )
        .all(),
    );

    const shelves: DevServerShelfEntry[] = [];

    for (const row of rows) {
      try {
        const parsed = devServerShelfSchema.safeParse(JSON.parse(row.shelf_json));

        if (parsed.success) shelves.push({ threadId: row.thread_id, shelf: parsed.data });
      } catch {
        continue;
      }
    }

    return { shelves };
  }

  private requireAvailable(threadId: string): void {
    if (this.disposed) throw new Error("Dev servers are reloading. Try again");

    if (this.deleted.has(threadId)) throw new Error("This chat was deleted");
  }

  read(threadId: string): Promise<DevServerShelf> {
    this.requireAvailable(threadId);
    const existing = this.pending.get(threadId);

    if (existing) return existing;

    const pending = this.snapshot(threadId).finally(() => {
      if (this.pending.get(threadId) === pending) this.pending.delete(threadId);
    });

    this.pending.set(threadId, pending);

    return pending;
  }

  private activity(threadId: string): Map<string, Activity> {
    return new Map(
      activitySchema
        .parse(
          this.api.storage
            .database()
            .prepare(
              "SELECT preview_id, last_online_at, remembered_at FROM dev_server_activity WHERE thread_id = ?",
            )
            .all(threadId),
        )
        .map((row) => [row.preview_id, row]),
    );
  }

  async remember(input: { threadId: string; previewId: string }): Promise<DevServerShelf> {
    this.requireAvailable(input.threadId);
    const { previews } = await this.api.sdk.previews.list({ threadId: input.threadId });
    this.requireAvailable(input.threadId);

    if (!previews.some((preview) => preview.id === input.previewId))
      throw new Error("This server does not belong to this chat's workspace");

    this.upsertActivity(input.threadId, input.previewId, null, Date.now());
    this.pending.delete(input.threadId);

    return this.snapshot(input.threadId);
  }

  private upsertActivity(
    threadId: string,
    previewId: string,
    observedOnlineAt: number | null,
    rememberedAt: number,
  ): void {
    this.api.storage
      .database()
      .prepare(
        `INSERT INTO dev_server_activity(thread_id, preview_id, last_online_at, remembered_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(thread_id, preview_id) DO UPDATE SET
           last_online_at = CASE
             WHEN excluded.last_online_at IS NULL THEN dev_server_activity.last_online_at
             ELSE MAX(COALESCE(dev_server_activity.last_online_at, 0), excluded.last_online_at)
           END,
           remembered_at = MAX(dev_server_activity.remembered_at, excluded.remembered_at)`,
      )
      .run(threadId, previewId, observedOnlineAt, rememberedAt);
  }

  private async handlePreviewChanged(
    event: PluginThreadEventPayloads["experimental_preview.changed"],
  ): Promise<void> {
    try {
      if (this.disposed) return;

      const database = this.api.storage.database();

      const activityThreadIds = previewThreadIdsSchema
        .parse(
          database
            .prepare("SELECT thread_id FROM dev_server_activity WHERE preview_id = ?")
            .all(event.preview.id),
        )
        .map((row) => row.thread_id);

      const targetThreadIds = new Set<string>([event.preview.threadId, ...activityThreadIds]);

      if (event.actingThreadId !== null) targetThreadIds.add(event.actingThreadId);

      if (event.action === "removed") {
        database
          .prepare("DELETE FROM dev_server_activity WHERE preview_id = ?")
          .run(event.preview.id);
      } else if (
        event.actingThreadId !== null &&
        !this.deleted.has(event.actingThreadId) &&
        event.actingThreadId !== event.preview.threadId &&
        (event.action === "registered" ||
          event.status?.state === "online" ||
          event.status?.state === "starting")
      ) {
        let ownsInWorkspace = false;

        try {
          const { previews } = await this.api.sdk.previews.list({
            threadId: event.actingThreadId,
          });

          ownsInWorkspace =
            !this.disposed &&
            !this.deleted.has(event.actingThreadId) &&
            previews.some((preview) => preview.id === event.preview.id);
        } catch {
          ownsInWorkspace = false;
        }

        if (ownsInWorkspace) {
          const now = Date.now();
          this.upsertActivity(
            event.actingThreadId,
            event.preview.id,
            event.status?.state === "online" ? now : null,
            now,
          );
        } else if (!activityThreadIds.includes(event.actingThreadId)) {
          targetThreadIds.delete(event.actingThreadId);
        }
      }

      const override =
        event.action !== "removed" && event.status !== null
          ? { previewId: event.preview.id, status: event.status }
          : undefined;

      for (const threadId of targetThreadIds) {
        if (this.disposed || this.deleted.has(threadId)) continue;

        try {
          this.pending.delete(threadId);
          await this.snapshot(threadId, override);
        } catch {
          continue;
        }
      }
    } catch {
      // Best-effort push sync; polling and explicit reads reconcile missed updates.
    }
  }

  private async inheritFromSourceThread(
    threadId: string,
    sourceThreadId: string,
    environmentId: string,
  ): Promise<void> {
    try {
      if (this.disposed || this.deleted.has(threadId)) return;

      const { previews } = await this.api.sdk.previews.list({ threadId });

      if (this.disposed || this.deleted.has(threadId)) return;

      const sourceActivity = this.activity(sourceThreadId);

      const matching = previews.filter(
        (preview) =>
          preview.environmentId === environmentId &&
          (preview.threadId === sourceThreadId || sourceActivity.has(preview.id)),
      );

      if (matching.length === 0) return;

      const database = this.api.storage.database();
      const now = Date.now();

      const inherit = database.prepare(
        "INSERT INTO dev_server_activity(thread_id, preview_id, last_online_at, remembered_at) VALUES (?, ?, ?, ?) ON CONFLICT(thread_id, preview_id) DO NOTHING",
      );

      database.transaction(() => {
        for (const preview of matching) {
          inherit.run(
            threadId,
            preview.id,
            sourceActivity.get(preview.id)?.last_online_at ?? null,
            now,
          );
        }
      })();

      this.pending.delete(threadId);
      await this.snapshot(threadId);
    } catch {
      // Best-effort inheritance; source-less chats still populate when a preview is started.
    }
  }

  async restart(input: {
    threadId: string;
    previewId: string;
    requestId: string;
    force?: boolean;
  }): Promise<DevServerShelf> {
    this.requireAvailable(input.threadId);
    const { previews } = await this.api.sdk.previews.list({ threadId: input.threadId });
    this.requireAvailable(input.threadId);

    const activity = this.activity(input.threadId);

    if (
      !previews.some(
        (preview) =>
          preview.id === input.previewId &&
          (preview.threadId === input.threadId || activity.has(preview.id)),
      )
    )
      throw new Error("This server does not belong to this chat");

    const request: Parameters<PluginApi["sdk"]["previews"]["restart"]>[0] = {
      previewId: input.previewId,
      requestId: input.requestId,
      threadId: input.threadId,
    };

    if (input.force === true) request.force = true;

    const status = await this.api.sdk.previews.restart(request);

    this.pending.delete(input.threadId);

    return this.snapshot(input.threadId, { previewId: input.previewId, status });
  }

  private async snapshot(
    threadId: string,
    override?: { previewId: string; status: PreviewStatus },
  ): Promise<DevServerShelf> {
    const { previews } = await this.api.sdk.previews.list({ threadId });
    const observedAt = Date.now();
    const remembered = this.activity(threadId);

    const rows = await Promise.all(
      previews
        .filter((preview) => preview.threadId === threadId || remembered.has(preview.id))
        .map(async (preview): Promise<DevServerRow> => {
          let status: PreviewStatus;

          try {
            status =
              override?.previewId === preview.id
                ? override.status
                : await this.api.sdk.previews.status({ previewId: preview.id });
          } catch {
            status = {
              state: "unknown",
              checkedAt: Date.now(),
              detail: "Could not check this server",
              runId: null,
            };
          }

          if (
            status.state === "online" &&
            (Date.now() - status.checkedAt > 15000 || status.checkedAt > Date.now() + 5000)
          )
            status = {
              state: "unknown",
              checkedAt: Date.now(),
              detail: "Server status is out of date",
              runId: null,
            };

          return { preview, status, lastObservedOnlineAt: null };
        }),
    );

    this.requireAvailable(threadId);
    const database = this.api.storage.database();

    const save = database.prepare(
      "INSERT INTO dev_server_activity(thread_id, preview_id, last_online_at, remembered_at) VALUES (?, ?, ?, ?) ON CONFLICT(thread_id, preview_id) DO UPDATE SET last_online_at = MAX(COALESCE(last_online_at, 0), excluded.last_online_at)",
    );

    database.transaction(() => {
      for (const row of rows)
        if (row.status.state === "online")
          save.run(threadId, row.preview.id, observedAt, row.preview.createdAt);
    })();

    const activity = this.activity(threadId);

    for (const row of rows)
      row.lastObservedOnlineAt = activity.get(row.preview.id)?.last_online_at ?? null;
    rows.sort((left, right) => byRecency(left, right, activity));

    const shelf: DevServerShelf = {
      active: rows.filter(isActive),
      recent: rows.find((row) => !isActive(row)) ?? null,
    };

    const previousRow = shelfJsonRowSchema
      .optional()
      .parse(
        database
          .prepare("SELECT shelf_json FROM dev_server_shelf_cache WHERE thread_id = ?")
          .get(threadId),
      );

    const previousJson = previousRow?.shelf_json ?? null;
    const hasRows = shelf.active.length > 0 || shelf.recent !== null;
    const nextJson = hasRows ? JSON.stringify(shelf) : null;

    if (nextJson !== null) {
      database
        .prepare(
          "INSERT INTO dev_server_shelf_cache(thread_id, shelf_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(thread_id) DO UPDATE SET shelf_json = excluded.shelf_json, updated_at = excluded.updated_at",
        )
        .run(threadId, nextJson, observedAt);
    } else {
      database.prepare("DELETE FROM dev_server_shelf_cache WHERE thread_id = ?").run(threadId);
    }

    if (nextJson !== previousJson || (override !== undefined && (hasRows || previousJson !== null)))
      this.api.realtime.publish(serversRealtimeChannel, { threadId, shelf });

    return shelf;
  }
}
