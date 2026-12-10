import { conversationRow } from "@/test/fixtures/thread-timeline-rows";
import {
  readThreadOpenProjection,
  clearThreadOpenProjections,
  setThreadOpenProjection,
} from "./thread-open-projection";
// @vitest-environment jsdom
import { setThreadOpenReadAuthority } from "./thread-open-read-authority";

import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  makeThreadResponse,
  makeThreadTimelineResponse,
} from "@/test/fixtures/thread-responses";
import {
  threadDetailBootstrapQueryKey,
  threadOpenRuntimeIdentityQueryKey,
  threadTimelineQueryKey,
} from "../queries/query-keys";
import {
  getThreadOpenRuntimeId,
  hasThreadOpenDisplay,
  rememberThreadOpenRuntimeId,
} from "./thread-open-cache-owner";
import {
  createThreadOpenSnapshotWriter,
  seedThreadOpenSnapshot,
  mergeEncounteredRows,
  applyViewedSnapshotPatch,
  savedEncounteredRows,
  compactThreadOpenSnapshot,
  selectThreadOpenSnapshots,
  THREAD_OPEN_SNAPSHOT_MAX_TOTAL_BYTES,
  measureThreadOpenSnapshotBytes,
} from "./thread-open-snapshots";

const enrollment = vi.hoisted(() => ({ value: "enrolled" as string | null }));

vi.mock("@/lib/enrolled-chat-read-scope", () => ({
  getEnrolledChatReadScope: () => enrollment.value,
}));

beforeEach(() => {
  enrollment.value = "enrolled";
  setThreadOpenReadAuthority({
    enrollment: "enrolled",
    memberId: "member",
    runtimeId: "runtime",
    projectIds: new Set(["project"]),
    threadIds: new Set(["thread"]),
  });
});

const clients: QueryClient[] = [];

function client() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  clients.push(queryClient);

  return queryClient;
}

function record(overrides: { runtimeId?: string; archivedAt?: number } = {}) {
  const runtimeId = overrides.runtimeId ?? "runtime";

  return {
    schema: 3 as const,
    scope: JSON.stringify(["enrolled", "member", "runtime"]),
    key: `${window.location.origin}\u0000thread`,
    origin: window.location.origin,
    threadId: "thread",
    runtimeId,
    savedAt: Date.now(),
    bootstrap: {
      ...makeThreadResponse({
        id: "thread",
        projectId: "project",
        archivedAt: overrides.archivedAt ?? null,
      }),
      environment: null,
      host: null,
    },
    timeline: makeThreadTimelineResponse({ runtimeId, maxSeq: 12 }),
  };
}

afterEach(() => {
  clearThreadOpenProjections();

  for (const queryClient of clients.splice(0)) queryClient.clear();
});

describe("thread open snapshots", () => {
  it("includes actual thumbnail Blob bytes in snapshot budgets", () => {
    const plain = { thumbnails: [{ src: "thumbnail", blob: new Blob([]) }] };

    const image = {
      thumbnails: [
        { src: "thumbnail", blob: new Blob([new Uint8Array(4096)]) },
      ],
    };

    expect(
      measureThreadOpenSnapshotBytes(image) -
        measureThreadOpenSnapshotBytes(plain),
    ).toBe(4096);
  });
  it("rejects oversized thumbnail blobs before hydrating", () => {
    const queryClient = client();
    expect(
      seedThreadOpenSnapshot(queryClient, "thread", {
        ...record(),
        thumbnails: [{ blob: new Blob([new Uint8Array(2 * 1024 * 1024)]) }],
      }),
    ).toBe(false);
  });
  it("rejects a revoked enrollment, another member, and expired data", () => {
    const queryClient = client();
    enrollment.value = null;
    expect(seedThreadOpenSnapshot(queryClient, "thread", record())).toBe(false);
    enrollment.value = "enrolled";
    expect(
      seedThreadOpenSnapshot(queryClient, "thread", {
        ...record(),
        scope: "another-member",
      }),
    ).toBe(false);
    expect(
      seedThreadOpenSnapshot(queryClient, "thread", {
        ...record(),
        savedAt: 0,
      }),
    ).toBe(false);
  });

  it("makes a persisted chat displayable before any network read and marks it for refresh", () => {
    const queryClient = client();

    expect(seedThreadOpenSnapshot(queryClient, "thread", record())).toBe(true);
    expect(hasThreadOpenDisplay(queryClient, "project", "thread")).toBe(true);
    expect(
      queryClient.getQueryState(threadTimelineQueryKey("thread"))
        ?.isInvalidated,
    ).toBe(true);
    expect(
      queryClient.getQueryState(threadDetailBootstrapQueryKey("thread"))
        ?.isInvalidated,
    ).toBe(true);
  });

  it("rejects a snapshot whose project is outside the grant", () => {
    const queryClient = client();
    const snapshot = record();
    snapshot.bootstrap.projectId = "other-project";
    expect(seedThreadOpenSnapshot(queryClient, "thread", snapshot)).toBe(false);
  });

  it("keeps the snapshot runtime local to its chat until the server identifies itself", () => {
    const queryClient = client();
    seedThreadOpenSnapshot(queryClient, "thread", record());
    expect(getThreadOpenRuntimeId(queryClient)).toBeUndefined();
    expect(
      queryClient.getQueryData(threadOpenRuntimeIdentityQueryKey()),
    ).toBeUndefined();
  });

  it("ignores a snapshot from a server runtime the client already knows is gone", () => {
    const queryClient = client();
    rememberThreadOpenRuntimeId(queryClient, "newer-runtime");

    expect(seedThreadOpenSnapshot(queryClient, "thread", record())).toBe(false);
    expect(
      queryClient.getQueryData(threadTimelineQueryKey("thread")),
    ).toBeUndefined();
  });

  it("never replaces data that was already loaded", () => {
    const queryClient = client();

    const live = makeThreadTimelineResponse({
      runtimeId: "runtime",
      maxSeq: 40,
    });

    queryClient.setQueryData(threadTimelineQueryKey("thread"), live);

    expect(seedThreadOpenSnapshot(queryClient, "thread", record())).toBe(false);
    expect(queryClient.getQueryData(threadTimelineQueryKey("thread"))).toBe(
      live,
    );
  });

  it("drops archived or malformed snapshots", () => {
    const queryClient = client();

    expect(
      seedThreadOpenSnapshot(queryClient, "thread", record({ archivedAt: 5 })),
    ).toBe(false);
    expect(
      seedThreadOpenSnapshot(queryClient, "thread", {
        ...record(),
        timeline: { rows: "not rows" },
      }),
    ).toBe(false);
    expect(
      queryClient.getQueryData(threadDetailBootstrapQueryKey("thread")),
    ).toBeUndefined();
  });

  it("never overwrites already-loaded live thread data with a first-screen snapshot", () => {
    const value = record();
    value.timeline = makeThreadTimelineResponse({
      runtimeId: "runtime",
      rows: [
        conversationRow({ threadId: "thread", text: "Saved first screen" }),
      ],
    });
    const compact = compactThreadOpenSnapshot(value)!;

    const withTimeline = client();
    withTimeline.setQueryData(
      threadTimelineQueryKey("thread"),
      makeThreadTimelineResponse({ runtimeId: "runtime", maxSeq: 40 }),
    );
    expect(seedThreadOpenSnapshot(withTimeline, "thread", compact)).toBe(false);
    expect(readThreadOpenProjection("thread")).toBeNull();

    const withBootstrap = client();
    withBootstrap.setQueryData(
      threadDetailBootstrapQueryKey("thread"),
      record().bootstrap,
    );
    expect(seedThreadOpenSnapshot(withBootstrap, "thread", compact)).toBe(
      false,
    );
    expect(readThreadOpenProjection("thread")).toBeNull();

    const staleRuntime = client();
    rememberThreadOpenRuntimeId(staleRuntime, "newer-runtime");
    expect(seedThreadOpenSnapshot(staleRuntime, "thread", compact)).toBe(false);
    expect(readThreadOpenProjection("thread")).toBeNull();

    const coldClient = client();
    expect(seedThreadOpenSnapshot(coldClient, "thread", compact)).toBe(true);
    expect(readThreadOpenProjection("thread")).not.toBeNull();
  });

  it("clears a thread projection when live timeline arrives even if the thread is outside snapshot writer ranks", async () => {
    const queryClient = client();
    setThreadOpenReadAuthority({
      source: "live",
      enrollment: "enrolled",
      memberId: "member",
      runtimeId: "runtime",
      projectIds: new Set(["project"]),
      threadIds: new Set(["thread"]),
    });
    setThreadOpenProjection("thread", {
      scope: JSON.stringify(["enrolled", "member", "runtime"]),
      threadId: "thread",
      projectId: "project",
      savedAt: Date.now(),
      rows: [
        conversationRow({ threadId: "thread", text: "Saved first screen" }),
      ],
    });

    const writer = createThreadOpenSnapshotWriter(queryClient);

    try {
      writer.setTargets(new Set(["other-thread"]));
      await queryClient.fetchQuery({
        queryKey: threadTimelineQueryKey("thread"),
        queryFn: async () =>
          makeThreadTimelineResponse({ runtimeId: "runtime", maxSeq: 5 }),
      });
      expect(readThreadOpenProjection("thread")).toBeNull();

      setThreadOpenReadAuthority({
        source: "grant",
        expiresAt: Date.now() + 60_000,
        enrollment: "enrolled",
        memberId: "member",
        runtimeId: "runtime",
        projectIds: new Set(["project"]),
        threadIds: new Set(["thread"]),
      });
      setThreadOpenProjection("thread", {
        scope: JSON.stringify(["enrolled", "member", "runtime"]),
        threadId: "thread",
        projectId: "project",
        savedAt: Date.now(),
        rows: [
          conversationRow({ threadId: "thread", text: "Saved first screen" }),
        ],
      });
      await queryClient.fetchQuery({
        queryKey: threadTimelineQueryKey("thread"),
        queryFn: async () =>
          makeThreadTimelineResponse({ runtimeId: "runtime", maxSeq: 6 }),
        staleTime: 0,
      });
      expect(readThreadOpenProjection("thread")).not.toBeNull();
    } finally {
      writer.dispose();
    }
  });
});

it("retains all 54 saved first screens, limits complete snapshots to20 and keeps the existing byte budget", () => {
  const records = Array.from({ length: 54 }, (_, index) => ({
    ...record(),
    key: `key-${index}`,
    threadId: `t${index}`,
    priority: index,
    bootstrap: { ...record().bootstrap, id: `t${index}` },
    timeline: makeThreadTimelineResponse({
      runtimeId: "runtime",
      rows: [
        conversationRow({
          threadId: `t${index}`,
          text: `Chat ${index}: ` + "x".repeat(12000),
        }),
      ],
    }),
  }));

  const selected = selectThreadOpenSnapshots(records);
  expect(selected).toHaveLength(54);
  expect(
    selected.filter((item) => item.coverage !== "first-screen"),
  ).toHaveLength(20);
  expect(
    selected.filter((item) => item.coverage === "first-screen"),
  ).toHaveLength(34);
  expect(
    selected.reduce(
      (bytes, item) => bytes + measureThreadOpenSnapshotBytes(item),
      0,
    ),
  ).toBeLessThanOrEqual(THREAD_OPEN_SNAPSHOT_MAX_TOTAL_BYTES);
  expect(selected.some((item) => item.threadId === "t7")).toBe(true);
});

it("renders a compact copy only as a read-only projection, never as complete paging data", () => {
  const value = record();
  value.timeline = makeThreadTimelineResponse({
    runtimeId: "runtime",
    rows: [conversationRow({ threadId: "thread", text: "Saved first screen" })],
  });
  const compact = compactThreadOpenSnapshot(value)!;
  const queryClient = client();
  expect(seedThreadOpenSnapshot(queryClient, "thread", compact)).toBe(true);
  expect(
    queryClient.getQueryData(threadTimelineQueryKey("thread")),
  ).toBeUndefined();
  expect(readThreadOpenProjection("thread")?.rows[0]).toMatchObject({
    text: "Saved first screen",
  });
});

it("preserves all54 text projections under image pressure and prioritizes an opened rank8 chat", () => {
  const blob = new Blob([new Uint8Array(512 * 1024)], { type: "image/png" });

  const records = Array.from({ length: 54 }, (_, index) => ({
    ...record(),
    key: `key-${index}`,
    threadId: `t${index}`,
    priority: index === 7 ? -1 : index,
    bootstrap: { ...record().bootstrap, id: `t${index}` },
    timeline: makeThreadTimelineResponse({
      runtimeId: "runtime",
      rows: [
        conversationRow({
          threadId: `t${index}`,
          text: `Chat ${index}: ` + "x".repeat(12000),
        }),
      ],
    }),
    thumbnails: [
      {
        src: "/api/v1/projects/project/attachments/content?path=a.png&thumbnailWidth=640&thumbnailMode=fast",
        blob,
        capturedAt: Date.now(),
        expiresAt: Date.now() + 86400000,
      },
      {
        src: "/api/v1/projects/project/attachments/content?path=b.png&thumbnailWidth=640&thumbnailMode=fast",
        blob,
        capturedAt: Date.now(),
        expiresAt: Date.now() + 86400000,
      },
    ],
  }));

  const selected = selectThreadOpenSnapshots(records);
  expect(selected).toHaveLength(54);
  expect(
    selected.find((item) => item.threadId === "t7")?.thumbnails,
  ).toHaveLength(2);
  expect(
    selected.filter((item) => item.thumbnails !== undefined).length,
  ).toBeLessThan(54);
  expect(
    selected.reduce(
      (bytes, item) => bytes + measureThreadOpenSnapshotBytes(item),
      0,
    ),
  ).toBeLessThanOrEqual(THREAD_OPEN_SNAPSHOT_MAX_TOTAL_BYTES);
});

it("keeps bounded deduplicated encountered rows separate from canonical history, including updated revisits", () => {
  const earlier = conversationRow({
    id: "earlier",
    threadId: "thread",
    seq: 1,
    text: "Earlier",
  });

  const later = conversationRow({
    id: "later",
    threadId: "thread",
    seq: 2,
    text: "Later",
  });

  const rows = mergeEncounteredRows(
    "thread",
    [later, earlier],
    [
      { ...earlier, text: "Revisited" },
      conversationRow({ id: "foreign", threadId: "other", text: "Hidden" }),
    ],
  );

  expect(rows.map((row) => row.id)).toEqual(["earlier", "later"]);
  expect(rows[0]?.text).toBe("Revisited");

  const large = mergeEncounteredRows(
    "thread",
    Array.from({ length: 20 }, (_, i) =>
      conversationRow({
        id: String(i),
        threadId: "thread",
        text: "x".repeat(4000),
        seq: i,
      }),
    ),
  );

  expect(large.length).toBeLessThanOrEqual(8);
  expect(
    large.reduce((bytes, row) => bytes + JSON.stringify(row).length * 2, 0),
  ).toBeLessThanOrEqual(16 * 1024);

  const value = {
    ...record(),
    encounteredRows: rows,
    thumbnails: [historyImage("earlier"), historyImage("later")],
  };

  const compact = compactThreadOpenSnapshot(value)!;
  expect(compact.encounteredRows).toEqual(rows);
  expect(
    (compact.timeline as { rows: { id: string }[] }).rows.some(
      (row) => row.id === "earlier",
    ),
  ).toBe(false);
});

function historyImage(rowId: string, capturedAt = Date.now()) {
  return {
    src: `/api/v1/projects/project/attachments/content?path=${rowId}.png&thumbnailWidth=640&thumbnailMode=fast`,
    blob: new Blob([rowId], { type: "image/png" }),
    capturedAt,
    expiresAt: capturedAt + 86400000,
    rowIds: [rowId],
    viewedAt: capturedAt,
  };
}

it("applies two concurrent viewed patches to the latest canonical body and newest bytes", () => {
  const older = record();

  const latest = {
    ...record(),
    savedAt: older.savedAt + 10,
    timeline: makeThreadTimelineResponse({
      runtimeId: "runtime",
      rows: [
        conversationRow({
          id: "latest",
          threadId: "thread",
          text: "Newest live answer",
        }),
      ],
    }),
    thumbnails: [historyImage("first", older.savedAt + 1)],
  };

  vi.spyOn(Date, "now").mockReturnValue(older.savedAt + 100);

  const first = conversationRow({
    id: "first",
    threadId: "thread",
    text: "First image",
    seq: 1,
  });

  const second = conversationRow({
    id: "second",
    threadId: "thread",
    text: "Second image",
    seq: 2,
  });

  const one = applyViewedSnapshotPatch(
    latest,
    older,
    [historyImage("first", older.savedAt)],
    [first],
  );

  const two = applyViewedSnapshotPatch(
    one,
    older,
    [historyImage("second", older.savedAt)],
    [second],
  );

  expect(two.timeline).toEqual(latest.timeline);
  expect(two.savedAt).toBe(latest.savedAt);
  expect(savedEncounteredRows(two).map((row) => row.id)).toEqual([
    "first",
    "second",
  ]);
  expect(
    (two.thumbnails as ReturnType<typeof historyImage>[]).find((image) =>
      image.src.includes("first.png"),
    )?.capturedAt,
  ).toBe(older.savedAt + 1);
  vi.restoreAllMocks();
});

it("does not renew historical text through unrelated recent sync after its image expires or is evicted", () => {
  const now = Date.now();

  vi.spyOn(Date, "now").mockReturnValue(now);

  const historical = conversationRow({
    id: "old",
    threadId: "thread",
    text: "Old private image",
    seq: 1,
  });

  const saved = {
    ...record(),
    encounteredRows: [historical],
    thumbnails: [historyImage("old", now - 86399999)],
  };

  expect(savedEncounteredRows(saved)).toHaveLength(1);
  vi.spyOn(Date, "now").mockReturnValue(now + 2);
  const newer = { ...record(), savedAt: now + 2 };
  expect(
    savedEncounteredRows(applyViewedSnapshotPatch(saved, newer, [], [])),
  ).toHaveLength(0);
  expect(savedEncounteredRows({ ...saved, thumbnails: [] })).toHaveLength(0);
  vi.restoreAllMocks();
});

it("expires encountered text without hiding the saved latest viewport", async () => {
  vi.useFakeTimers();
  const now = Date.now();
  setThreadOpenProjection("thread", {
    scope: JSON.stringify(["enrolled", "member", "runtime"]),
    threadId: "thread",
    projectId: "project",
    savedAt: now,
    rows: [
      conversationRow({ id: "latest", threadId: "thread", text: "Latest" }),
    ],
    encounteredRows: [
      conversationRow({ id: "old", threadId: "thread", text: "Historical" }),
    ],
    encounteredUntil: { old: now + 100 },
  });
  expect(readThreadOpenProjection("thread")?.encounteredRows).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(101);
  expect(readThreadOpenProjection("thread")?.encounteredRows).toHaveLength(0);
  expect(readThreadOpenProjection("thread")?.rows[0]?.id).toBe("latest");
  vi.useRealTimers();
});
