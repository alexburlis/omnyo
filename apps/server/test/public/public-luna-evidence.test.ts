import { describe, it, expect } from "vitest";
import { eq } from "drizzle-orm";
import {
  createConnection,
  createProject,
  createThread,
  insertEvents,
  listStoredEventRows,
  migrate,
  noopNotifier,
  threadQuestions,
  threadWaits,
  threads,
  upsertHost,
} from "@omnyo/db";
import { threadScope } from "@omnyo/domain";
import { LOCAL_OWNER_USER_ID } from "../../src/request-context.js";
import {
  readLunaChat,
  type LunaChatAccess,
  type LunaChatSelection,
} from "../../src/services/threads/luna-evidence.js";

describe("Luna native evidence", () => {
  it("rechecks an exact selected message and leaves the original request pending across restart", () => {
    const db = createConnection(":memory:");
    migrate(db);
    const host = upsertHost(db, noopNotifier, { name: "Local" });

    const { project } = createProject(db, noopNotifier, {
      name: "Editor",
      source: { type: "local_path", path: "/fixture", hostId: host.id },
    });

    const thread = createThread(db, noopNotifier, {
      projectId: project.id,
      environmentId: null,
      providerId: "codex",
    });

    const threadId = thread.id;
    db.insert(threadQuestions)
      .values({
        id: "q1",
        threadId,
        mode: "required",
        revision: 1,
        question: JSON.stringify({
          prompt: "Private request",
          mode: "required",
        }),
        state: "open",
        createdAt: 100,
        updatedAt: 100,
      })
      .run();
    db.insert(threadWaits)
      .values({
        id: "w1",
        threadId,
        key: "check",
        generation: 1,
        kind: "event",
        status: "live",
        readiness: "all",
        createdBy: "agent",
        ownerAccepted: false,
        forText: "Private wait",
        marker: "private-marker",
        chainStartAt: 100,
        checkCount: 0,
        coversReceiptIds: "[]",
        createdAt: 100,
        updatedAt: 101,
      })
      .run();
    insertEvents(
      db,
      noopNotifier,
      ["Selected", "Another message"].map((text, sequence) => ({
        threadId,
        sequence,
        scope: threadScope(),
        type: "system/manager/user_message" as const,
        itemId: null,
        itemKind: null,
        parentToolCallId: null,
        providerThreadId: "session",
        data: JSON.stringify({ text }),
      })),
    );
    const [first] = listStoredEventRows(db, { threadId });

    const selection: LunaChatSelection = {
      threadId,
      projectId: project.id,
      content: { kind: "excerpt", sequence: 0, eventId: first!.id },
    };

    let active = true;

    const access: LunaChatAccess = {
      principal: { userId: LOCAL_OWNER_USER_ID, role: "owner" },
      sessionId: "session",
      current: (_, session) => active && session === "session",
    };

    const metadata = readLunaChat(db, access, {
      ...selection,
      content: { kind: "metadata" },
    });

    expect(metadata).toMatchObject({
      kind: "metadata",
      questions: [{ id: "q1", revision: 1 }],
      waits: [{ id: "w1", generation: 1, updatedAt: 101 }],
    });
    expect(JSON.stringify(metadata)).not.toMatch(
      /Selected|Private request|Private wait|private-marker/u,
    );
    expect(readLunaChat(db, access, selection)).toMatchObject({
      text: "Selected",
    });
    expect(
      readLunaChat(db, access, { ...selection, projectId: "unrelated" }),
    ).toBeNull();
    expect(
      readLunaChat(db, access, {
        ...selection,
        content: { kind: "excerpt", sequence: 1, eventId: first!.id },
      }),
    ).toBeNull();
    active = false;
    expect(readLunaChat(db, access, selection)).toBeNull();
    db.update(threads)
      .set({ visibility: "hidden" })
      .where(eq(threads.id, threadId))
      .run();
    const restarted = createConnection(db.$client.serialize());
    db.$client.close();

    try {
      active = true;
      expect(readLunaChat(restarted, access, selection)).toBeNull();
      expect(restarted.select().from(threadQuestions).all()).toMatchObject([
        { id: "q1", revision: 1, state: "open", answer: null },
      ]);
      expect(restarted.select().from(threads).all()).toHaveLength(1);
      expect(restarted.select().from(threadWaits).all()).toMatchObject([
        { id: "w1", status: "live" },
      ]);
    } finally {
      restarted.$client.close();
    }
  });
});
