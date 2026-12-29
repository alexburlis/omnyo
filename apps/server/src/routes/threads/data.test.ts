import { expect, it, vi } from "vitest";
import { Hono } from "hono";
import {
  createConnection,
  createProject,
  createThread,
  migrate,
  noopNotifier,
  upsertHost,
} from "@omnyo/db";
import type { Thread } from "@omnyo/domain";
import type { TimelineRow } from "@omnyo/server-contract";
import { NotificationHub } from "../../ws/hub.js";
import {
  LOCAL_OWNER_USER_ID,
  setRequestPrincipal,
} from "../../request-context.js";
import { threadTimelineBuildIdentity } from "../../services/threads/timeline.js";
import type { AppDeps } from "../../types.js";
import { registerThreadDataRoutes } from "./data.js";

const mockBuildState = vi.hoisted(() => ({
  maxSeq: 1,
  rows: [] as TimelineRow[],
}));

vi.mock("../../services/threads/timeline-page-builder.js", () => ({
  buildThreadTimelinePage: vi.fn(
    async (
      db: Parameters<typeof threadTimelineBuildIdentity>[0],
      args: {
        threadId: string;
        options: Parameters<typeof threadTimelineBuildIdentity>[2];
      },
    ) => {
      const row = db
        .selectFrom("threads")
        .selectAll()
        .where("id", "=", args.threadId)
        .executeTakeFirstOrThrow();

      const thread: Thread = {
        id: row.id,
        projectId: row.projectId,
        environmentId: row.environmentId,
        providerId: row.providerId,
        ownerUserId: row.ownerUserId,
        status: row.status,
        visibility: row.visibility,
        title: row.title,
        titleFallback: row.titleFallback,
        deletedAt: row.deletedAt,
      } as Thread;

      return {
        fromCache: false,
        expiresAt: null,
        historyEpoch: 0,
        threadIdentity: threadTimelineBuildIdentity(db, thread, args.options),
        cacheTouches: [],
        profile: {},
        response: {
          threadId: args.threadId,
          rows: mockBuildState.rows,
          maxSeq: mockBuildState.maxSeq,
          hasOlder: false,
          olderCursor: null,
          contextBoundarySeq: 0,
        },
      };
    },
  ),
  buildThreadConversationOutlinePage: vi.fn(),
  invalidateThreadHistoryBuilders: vi.fn(),
  loadThreadConversationBody: vi.fn(),
  loadThreadEventListBody: vi.fn(),
  loadThreadMessageBody: vi.fn(),
  loadTimelineTurnSummaryDetails: vi.fn(),
}));

it("hits timeline latest-rows delta cache across idle to active status transitions", async () => {
  const db = createConnection(":memory:");
  migrate(db);

  try {
    const host = upsertHost(db, noopNotifier, { name: "Fixture host" });

    const { project } = createProject(db, noopNotifier, {
      name: "Fixture",
      source: { type: "local_path", hostId: host.id, path: "/fixture" },
    });

    const thread = createThread(db, noopNotifier, {
      projectId: project.id,
      environmentId: null,
      providerId: "codex",
      ownerUserId: LOCAL_OWNER_USER_ID,
    });

    const row1: TimelineRow = {
      id: "row-1",
      kind: "conversation",
      role: "user",
      text: "hello",
      seq: 1,
      anchorSeq: 1,
      anchorId: "row-1",
      createdAt: 1,
      turnId: "turn-1",
    } as unknown as TimelineRow;

    const row2: TimelineRow = {
      id: "row-2",
      kind: "conversation",
      role: "assistant",
      text: "working",
      seq: 2,
      anchorSeq: 2,
      anchorId: "row-2",
      createdAt: 2,
      turnId: "turn-1",
    } as unknown as TimelineRow;

    mockBuildState.maxSeq = 1;
    mockBuildState.rows = [row1];

    const app = new Hono();
    const api = new Hono();
    api.use("*", async (context, next) => {
      setRequestPrincipal(context, {
        userId: LOCAL_OWNER_USER_ID,
        role: "owner",
      });

      return next();
    });

    const deps = {
      db,
      hub: new NotificationHub(),
      config: {
        dataDir: "/tmp/omnyo-data-test",
        featureFlags: { timelineWindowEventBudget: 500 },
      },
      providerRegistry: { get: () => undefined },
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
    } as unknown as AppDeps;

    registerThreadDataRoutes(api, deps, { getRuntimeId: () => "rt-1" });
    app.route("/api/v1", api);

    const idleRes = await app.request(
      `/api/v1/threads/${thread.id}/timeline?deltaFormat=assistant-text-append-v1&runtimeIdentity=server-v1`,
    );

    expect(idleRes.status).toBe(200);
    const idleBody = await idleRes.json();
    expect(idleBody.rows).toEqual([row1]);
    expect(idleBody.delta).toBeUndefined();
    expect(typeof idleBody.revision).toBe("string");

    db.updateTable("threads")
      .set({ status: "active" })
      .where("id", "=", thread.id)
      .execute();

    mockBuildState.maxSeq = 2;
    mockBuildState.rows = [row1, row2];

    const activeRes = await app.request(
      `/api/v1/threads/${thread.id}/timeline?afterSequence=1&afterRevision=${encodeURIComponent(idleBody.revision)}&afterRuntimeId=rt-1&deltaFormat=assistant-text-append-v1&runtimeIdentity=server-v1`,
    );

    expect(activeRes.status).toBe(200);
    const activeBody = await activeRes.json();
    expect(activeBody.rows).toEqual([]);
    expect(activeBody.delta).toBeDefined();
    expect(activeBody.delta.upsertRows).toEqual([row2]);
  } finally {
    db.destroy();
  }
});
