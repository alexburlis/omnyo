// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { conversationRow } from "@/test/fixtures/thread-timeline-rows";
import {
  makeThreadResponse,
  makeThreadTimelineResponse,
} from "@/test/fixtures/thread-responses";
import {
  threadDetailBootstrapQueryKey,
  threadTimelineQueryKey,
} from "@/hooks/queries/query-keys";
import { setThreadOpenReadAuthority } from "@/hooks/cache-owners/thread-open-read-authority";
import { observeViewedThreadThumbnails } from "./enrolled-viewed-thumbnails";
import {
  captureThreadThumbnails,
  readThreadThumbnail,
  retainEnrolledChatThumbnails,
  restoreThreadThumbnails,
  storeThreadThumbnail,
  markThreadThumbnailViewed,
} from "./enrolled-thumbnail-store";

vi.mock("./enrolled-chat-read-scope", () => ({
  getEnrolledChatReadScope: () => "A",
}));

beforeAll(async () => {
  await Promise.all([
    import("./enrolled-chat-thumbnails"),
    import("@/hooks/cache-owners/thread-open-snapshots"),
  ]);
}, 30000);

const stops: (() => void)[] = [];

const disk = new Map<string, any>();

const writes: string[] = [];

// INVARIANT: Use the real snapshot transaction and serialization path with a deterministic IDB transport.
const request = (result: unknown) => {
  const value: any = { result };
  setTimeout(() => value.onsuccess?.(), 0);

  return value;
};

const database = {
  transaction: () => {
    const tx: any = {
      objectStore: () => ({
        get: (key: string) => request(disk.get(key)),
        getAll: () => request([...disk.values()]),
        clear: () => {
          writes.push("clear");
          disk.clear();
        },
        delete: (key: string) => {
          writes.push(`delete:${key}`);
          disk.delete(key);
        },
        put: (value: any) => {
          writes.push(`put:${value.key}`);
          disk.set(value.key, { ...value });
          setTimeout(() => tx.oncomplete?.(), 0);
        },
      }),
      abort: () => tx.onabort?.(),
    };

    return tx;
  },
};

const src =
  "/api/v1/projects/p/attachments/content?path=old.png&thumbnailWidth=640&thumbnailMode=fast";

function authorize(memberId = "m", projects = ["p"], threadIds = ["t"]) {
  setThreadOpenReadAuthority({
    enrollment: "A",
    memberId,
    runtimeId: "r",
    projectIds: new Set(projects),
    threadIds: new Set(threadIds),
  });
}

beforeEach(() => {
  disk.clear();
  writes.length = 0;
  authorize();
  retainEnrolledChatThumbnails("A", new Set(["t"]));
  history.replaceState(null, "", "/projects/p/threads/t");
  vi.stubGlobal("indexedDB", { open: () => request(database) });
  vi.stubGlobal("IntersectionObserver", undefined);
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = vi.fn(() => "blob:saved");
      static revokeObjectURL = vi.fn();
    },
  );
});

afterEach(() => {
  stops.splice(0).forEach((stop) => stop());
  retainEnrolledChatThumbnails(null, new Set());
  setThreadOpenReadAuthority(null);
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function fixture(url = src, onScreen = true) {
  const root = document.createElement("div"),
    article = document.createElement("article"),
    img = document.createElement("img");

  article.dataset.timelineRowId = "old";
  img.dataset.enrolledThumbnailSrc = src;
  img.src = url;
  Object.defineProperties(img, {
    complete: { value: true },
    naturalWidth: { value: 640 },
    currentSrc: { value: new URL(url, location.origin).href },
  });
  img.getBoundingClientRect = () => ({
    top: onScreen ? 1 : 2000,
    bottom: onScreen ? 101 : 2100,
    left: 1,
    right: 101,
    width: 100,
    height: 100,
    x: 1,
    y: 1,
    toJSON() {},
  });
  article.append(img);
  root.append(article);
  document.body.append(root);

  const row = conversationRow({
    id: "old",
    threadId: "t",
    text: "Historical screenshot",
    seq: 1,
  });

  const client = new QueryClient();
  client.setQueryData(
    threadDetailBootstrapQueryKey("t"),
    makeThreadResponse({ id: "t", projectId: "p" }),
  );
  client.setQueryData(
    threadTimelineQueryKey("t"),
    makeThreadTimelineResponse({
      runtimeId: "r",
      rows: Array.from({ length: 8 }, (_, i) =>
        conversationRow({
          id: `recent-${i}`,
          threadId: "t",
          text: "Recent text",
          seq: 100 + i,
        }),
      ),
    }),
  );
  stops.push(
    observeViewedThreadThumbnails(root, {
      threadId: "t",
      projectId: "p",
      queryClient: client,
      getRow: (id) => (id === "old" ? row : undefined),
    }),
  );
  img.dispatchEvent(new Event("load"));

  return { root, img, row, client };
}

const response = () =>
  new Response(new Uint8Array([1, 2, 3]), {
    headers: { "content-type": "image/png" },
  });

it("saves exact visible historical bytes outside the latest8, reuses them offline and restores after document memory is cleared", async () => {
  vi.stubGlobal("navigator", { connection: { saveData: true } });
  const fetcher = vi.fn(async () => response());
  vi.stubGlobal("fetch", fetcher);
  fixture();
  await vi.waitFor(() => expect(captureThreadThumbnails("t")).toHaveLength(1), {
    timeout: 5000,
  });
  await vi.waitFor(() => expect(disk.size).toBe(1));
  const record = [...disk.values()][0];
  expect(record.thumbnails[0].rowIds).toEqual(["old"]);
  expect(record.thumbnails[0].blob.size).toBe(3);

  const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = reject;
    reader.readAsArrayBuffer(record.thumbnails[0].blob);
  });

  expect([...new Uint8Array(bytes)]).toEqual([1, 2, 3]);
  expect(record.encounteredRows.map((row: any) => row.id)).toEqual(["old"]);
  expect(record.timeline.rows).toHaveLength(8);
  expect(record.timeline.rows.some((row: any) => row.id === "old")).toBe(false);
  expect(fetcher).toHaveBeenCalledExactlyOnceWith(
    src,
    expect.objectContaining({ cache: "force-cache" }),
  );
  fetcher.mockRejectedValue(new Error("offline"));
  fixture("blob:saved");
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(fetcher).toHaveBeenCalledTimes(1);
  retainEnrolledChatThumbnails(null, new Set());
  expect(readThreadThumbnail("t", src)).toBeNull();
  retainEnrolledChatThumbnails("A", new Set(["t"]));

  const { seedThreadOpenSnapshot } =
    await import("@/hooks/cache-owners/thread-open-snapshots");

  expect(seedThreadOpenSnapshot(new QueryClient(), "t", record)).toBe(true);
  expect(readThreadThumbnail("t", src)).toBe("blob:saved");
  expect(captureThreadThumbnails("t")[0]?.capturedAt).toBe(
    record.thumbnails[0].capturedAt,
  );
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("updates one of 54 saved chats without rewriting its neighbors and deletes revoked records", async () => {
  const { selectThreadOpenSnapshots } =
    await import("@/hooks/cache-owners/thread-open-snapshots");

  const ids = ["t", ...Array.from({ length: 53 }, (_, i) => `saved-${i}`)];
  authorize("m", ["p"], ids);
  const scope = JSON.stringify(["A", "m", "r"]);
  const origin = location.origin;
  const savedAt = Date.now();
  const key = (id: string) => `${origin}\u0000${scope}\u0000${id}`;

  const saved = selectThreadOpenSnapshots(
    [...ids, "revoked"].map((id, priority) => ({
      key: key(id),
      schema: 3 as const,
      scope,
      origin,
      savedAt,
      priority,
      runtimeId: "r",
      threadId: id,
      bootstrap: makeThreadResponse({ id, projectId: "p" }),
      timeline: makeThreadTimelineResponse({
        runtimeId: "r",
        rows: [
          conversationRow({
            id: `row-${id}`,
            threadId: id,
            seq: 1,
            text: "Saved text",
          }),
        ],
      }),
      thumbnails: undefined,
      encounteredRows: [],
    })),
  );

  for (const item of saved) disk.set(item.key, item);
  expect(disk.size).toBe(55);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => response()),
  );
  fixture();
  await vi.waitFor(
    () => expect(disk.get(key("t"))?.thumbnails?.[0]?.blob.size).toBe(3),
    { timeout: 5000 },
  );
  expect(disk.size).toBe(54);
  expect(disk.has(key("revoked"))).toBe(false);
  expect(writes.filter((op) => op.startsWith("put:"))).toHaveLength(1);
  expect(writes.sort()).toEqual(
    [`delete:${key("revoked")}`, `put:${key("t")}`].sort(),
  );
});

it.each(["ordinary", "offscreen", "foreign", "wrong-variant"])(
  "does not save %s content",
  async (kind) => {
    const fetcher = vi.fn(async () => response());
    vi.stubGlobal("fetch", fetcher);

    if (kind === "ordinary") setThreadOpenReadAuthority(null);
    fixture(
      kind === "foreign"
        ? "https://outside.test/a.png"
        : kind === "wrong-variant"
          ? src.replace("old.png", "other.png")
          : src,
      kind !== "offscreen",
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(fetcher).not.toHaveBeenCalled();
    expect(disk.size).toBe(0);
  },
);

it("aborts a viewed transfer on same-key project revocation and does not persist it", async () => {
  let signal: AbortSignal | undefined;
  vi.stubGlobal(
    "fetch",
    vi.fn((_url, options) => {
      signal = options.signal;

      return new Promise(() => {});
    }),
  );
  fixture();
  await vi.waitFor(() => expect(signal).toBeDefined(), { timeout: 5000 });
  authorize("m", []);
  expect(signal?.aborted).toBe(true);
  expect(disk.size).toBe(0);
});

it("restoring a saved image never extends its expiry", () => {
  const capturedAt = Date.now() - 1000,
    expiresAt = Date.now() + 1000;

  restoreThreadThumbnails("t", [
    {
      src,
      blob: new Blob(["x"], { type: "image/png" }),
      capturedAt,
      expiresAt,
      rowIds: ["old"],
    },
  ]);
  expect(captureThreadThumbnails("t")[0]?.capturedAt).toBe(capturedAt);
});

it("background retention cannot evict an explicitly viewed image", () => {
  const blob = new Blob(["small"], { type: "image/png" });
  storeThreadThumbnail("A", "t", src, blob);
  markThreadThumbnailViewed("t", src);

  for (let i = 0; i < 30; i++)
    storeThreadThumbnail(
      "A",
      "t",
      src.replace("old.png", `background-${i}.png`),
      blob,
    );
  expect(readThreadThumbnail("t", src)).toBe("blob:saved");
  expect(captureThreadThumbnails("t")[0]?.src).toBe(src);
  expect(captureThreadThumbnails("t")).toHaveLength(12);
});

it("does not attach observers or scan streamed DOM without enrolled authority", async () => {
  setThreadOpenReadAuthority(null);
  const root = document.createElement("div");
  document.body.append(root);
  const scan = vi.spyOn(root, "querySelectorAll");

  const stop = observeViewedThreadThumbnails(root, {
    threadId: "t",
    projectId: "p",
    queryClient: new QueryClient(),
    getRow: () => undefined,
  });

  root.append(document.createElement("article"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(scan).not.toHaveBeenCalled();
  authorize();
  expect(scan).toHaveBeenCalledTimes(1);
  root.append(document.createTextNode("streamed text"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(scan).toHaveBeenCalledTimes(1);
  stop();
});

it("waits for actual document visibility before saving a loaded image", async () => {
  const visible = vi
    .spyOn(document, "visibilityState", "get")
    .mockReturnValue("hidden");

  const fetcher = vi.fn(async () => response());
  vi.stubGlobal("fetch", fetcher);
  fixture();
  expect(fetcher).not.toHaveBeenCalled();
  visible.mockReturnValue("visible");
  document.dispatchEvent(new Event("visibilitychange"));
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1), {
    timeout: 5000,
  });
});
