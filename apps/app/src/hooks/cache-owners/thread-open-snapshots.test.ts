import { conversationRow } from "@/test/fixtures/thread-timeline-rows";
import {
  readThreadOpenProjection,
  clearThreadOpenProjections,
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
  seedThreadOpenSnapshot,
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
      { src: "a", blob },
      { src: "b", blob },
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
