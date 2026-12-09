// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setThreadOpenReadAuthority } from "@/hooks/cache-owners/thread-open-read-authority";
import type { TimelineConversationRow } from "@omnyo/server-contract";
import {
  planThreadThumbnails,
  synchronizeThreadThumbnails,
} from "./enrolled-chat-thumbnails";
import {
  captureThreadThumbnails,
  restoreThreadThumbnails,
  readThreadThumbnail,
  retainEnrolledChatThumbnails,
  MAX_THUMBNAIL_BYTES,
} from "./enrolled-thumbnail-store";

vi.mock("./enrolled-chat-read-scope", () => ({
  getEnrolledChatReadScope: () => "A",
}));

function message(
  text: string,
): Extract<TimelineConversationRow, { role: "assistant" }> {
  return {
    id: "m",
    kind: "conversation",
    threadId: "t",
    turnId: null,
    sourceSeqStart: 1,
    sourceSeqEnd: 1,
    startedAt: 1,
    createdAt: 1,
    messageSeq: 1,
    role: "assistant",
    text,
    attachments: null,
    turnRequest: null,
    turnGit: null,
  };
}

const path =
  "/api/v1/projects/p/attachments/content?path=shot.png&thumbnailWidth=160&thumbnailMode=fast";

const controller = new AbortController();

function batch(text: string) {
  return {
    threadId: "t",
    projectId: "p",
    scope: "A",
    rows: [message(text)],
    signal: controller.signal,
    workspaceRootPath: "/work",
  };
}

const create = vi.fn(() => "blob:scoped-image");

const revoke = vi.fn();

beforeEach(() => {
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = create;
      static revokeObjectURL = revoke;
    },
  );
  retainEnrolledChatThumbnails("A", new Set(["t"]));
});

afterEach(() => {
  retainEnrolledChatThumbnails(null, new Set());
  setThreadOpenReadAuthority(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it("only plans rendered local raster thumbnails for the named project or thread", () => {
  const text = [
    "```md\n![example](/example.png)\n```",
    "`![inline code](/bad.jpg)`",
    "![external](https://cdn.example/a.png)",
    "![wrong project](" + path.replace("/p/", "/other/") + ")",
    "![wrong thread](/api/v1/threads/other/host-files/tmp/shot.png)",
    "![resource](/api/v1/projects/p/settings/shot.png)",
    "![local](./proof.png)",
    "![attachment][image]",
    "[image]: " + path,
  ].join("\n\n");

  expect(planThreadThumbnails(batch(text)).map((item) => item.src)).toEqual([
    "/api/v1/threads/t/host-files/work/proof.png?thumbnailWidth=640&thumbnailMode=fast",
    path,
  ]);
});

it("caps the batch and ignores messages for a different thread", () => {
  const b = batch(
    Array.from({ length: 10 }, (_, i) => "![image](/tmp/" + i + ".png)").join(
      "\n",
    ),
  );

  expect(planThreadThumbnails({ ...b, threadId: "different" })).toHaveLength(0);
  expect(planThreadThumbnails(b)).toHaveLength(4);
});

it("finds an image in a grouped turn and deduplicates a repeated conversation row", () => {
  const b = batch("![sample](" + path + ")");
  const row = b.rows[0]!;
  expect(
    planThreadThumbnails({
      ...b,
      rows: [
        row,
        {
          ...row,
          kind: "turn",
          id: "turn",
          turnId: "turn",
          status: "completed",
          summaryCount: 1,
          completedAt: 1,
          children: [row],
        },
      ],
    }),
  ).toEqual([{ src: path, srcSet: "", rowIds: ["m"] }]);
  expect(
    planThreadThumbnails({
      ...b,
      rows: [
        {
          ...row,
          kind: "turn",
          id: "group",
          turnId: "group",
          status: "completed",
          summaryCount: 1,
          completedAt: 1,
          children: [row],
        },
      ],
    }),
  ).toEqual([{ src: path, srcSet: "", rowIds: ["m"] }]);
});

it("keeps successful bytes in the authorized document and evicts them when the chat leaves its catalog", async () => {
  const fetch = vi.fn(
    async () =>
      new Response(new Uint8Array([1, 2, 3]), {
        headers: { "content-type": "image/png" },
      }),
  );

  vi.stubGlobal("fetch", fetch);
  const b = batch("![sample](" + path + ")");
  await synchronizeThreadThumbnails(b);
  expect(fetch).toHaveBeenCalledWith(
    path,
    expect.objectContaining({
      cache: "no-store",
      credentials: "same-origin",
      redirect: "error",
    }),
  );
  expect(readThreadThumbnail("t", path)).toBe("blob:scoped-image");
  await synchronizeThreadThumbnails(b);
  expect(fetch).toHaveBeenCalledTimes(1);
  retainEnrolledChatThumbnails("A", new Set());
  expect(readThreadThumbnail("t", path)).toBeNull();
  expect(revoke).toHaveBeenCalledWith("blob:scoped-image");
});

it("rejects oversized streams, authorization changes during transfer, and unenrolled starts", async () => {
  const b = batch("![sample](" + path + ")");

  const fetch = vi.fn(
    async () =>
      new Response(new Uint8Array(MAX_THUMBNAIL_BYTES + 1), {
        headers: { "content-type": "image/png" },
      }),
  );

  vi.stubGlobal("fetch", fetch);
  await synchronizeThreadThumbnails(b);
  expect(create).not.toHaveBeenCalled();
  fetch.mockImplementationOnce(async () => {
    retainEnrolledChatThumbnails(null, new Set());

    return new Response(new Uint8Array([1]), {
      headers: { "content-type": "image/png" },
    });
  });
  await synchronizeThreadThumbnails(b);
  await synchronizeThreadThumbnails(b);
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(create).not.toHaveBeenCalled();
});

it("restores an authorized unexpired thumbnail after the in-memory copy is gone", async () => {
  vi.stubGlobal(
    "fetch",
    async () =>
      new Response(new Uint8Array([1, 2, 3]), {
        headers: { "content-type": "image/png" },
      }),
  );
  await synchronizeThreadThumbnails(batch("![image](" + path + ")"));
  const records = captureThreadThumbnails("t");
  expect(records).toHaveLength(1);
  retainEnrolledChatThumbnails(null, new Set());
  restoreThreadThumbnails("t", records);
  expect(readThreadThumbnail("t", path)).toBeNull();
  retainEnrolledChatThumbnails("A", new Set(["t"]));
  restoreThreadThumbnails(
    "t",
    records.map((item) => ({ ...item, expiresAt: Date.now() - 1 })),
  );
  expect(readThreadThumbnail("t", path)).toBeNull();
  restoreThreadThumbnails("t", records);
  expect(readThreadThumbnail("t", path)).toBe("blob:scoped-image");
  expect(create).toHaveBeenCalledTimes(2);
});

it("keeps timestamped host snapshots for the grant while live file paths expire after five minutes", async () => {
  vi.useFakeTimers();
  const now = Date.now();

  const hostPath =
    "/api/v1/threads/t/host-files/tmp/shot.png?thumbnailWidth=640&thumbnailMode=fast";

  vi.stubGlobal(
    "fetch",
    async () =>
      new Response(new Uint8Array([1, 2, 3]), {
        headers: { "content-type": "image/png" },
      }),
  );
  await synchronizeThreadThumbnails(batch("![image](" + hostPath + ")"));
  const records = captureThreadThumbnails("t");
  expect(records[0]?.capturedAt).toBe(now);
  expect(records[0]?.expiresAt).toBe(now + 86400000);
  await vi.advanceTimersByTimeAsync(6 * 60000);
  expect(readThreadThumbnail("t", hostPath)).toBeNull();
  setThreadOpenReadAuthority({
    source: "grant",
    enrollment: "A",
    memberId: "member",
    runtimeId: "runtime",
    projectIds: new Set(["p"]),
    threadIds: new Set(["t"]),
    expiresAt: now + 3600000,
  });
  restoreThreadThumbnails("t", records);
  expect(readThreadThumbnail("t", hostPath)).toBe("blob:scoped-image");
  setThreadOpenReadAuthority({
    source: "live",
    enrollment: "A",
    memberId: "member",
    runtimeId: "runtime",
    projectIds: new Set(["p"]),
    threadIds: new Set(["t"]),
  });
  expect(readThreadThumbnail("t", hostPath)).toBeNull();
  setThreadOpenReadAuthority({
    source: "grant",
    enrollment: "A",
    memberId: "member",
    runtimeId: "runtime",
    projectIds: new Set(["p"]),
    threadIds: new Set(["t"]),
    expiresAt: now + 3600000,
  });
  await vi.advanceTimersByTimeAsync(3600000);
  expect(readThreadThumbnail("t", hostPath)).toBeNull();
});

it("keeps each actual message association for shared thumbnail bytes through snapshot restore", async () => {
  vi.stubGlobal(
    "fetch",
    async () =>
      new Response(new Uint8Array([1, 2, 3]), {
        headers: { "content-type": "image/png" },
      }),
  );
  const b = batch("![image](" + path + ")");
  const first = b.rows[0]!;
  const second = { ...first, id: "second" };
  await synchronizeThreadThumbnails({ ...b, rows: [first, second] });
  const records = captureThreadThumbnails("t");
  expect(new Set(records[0]?.rowIds)).toEqual(new Set(["m", "second"]));
  retainEnrolledChatThumbnails(null, new Set());
  retainEnrolledChatThumbnails("A", new Set(["t"]));
  restoreThreadThumbnails("t", records);
  expect(captureThreadThumbnails("t")[0]?.rowIds).toEqual(records[0]?.rowIds);
  await synchronizeThreadThumbnails({
    ...b,
    rows: [{ ...first, id: "later" }],
  });
  expect(new Set(captureThreadThumbnails("t")[0]?.rowIds)).toEqual(
    new Set(["m", "second", "later"]),
  );
  expect(captureThreadThumbnails("t")[0]?.capturedAt).toBe(
    records[0]?.capturedAt,
  );
});
