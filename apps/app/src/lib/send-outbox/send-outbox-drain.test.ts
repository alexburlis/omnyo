import type { SubmissionReceipt, SubmitRequest } from "@omnyo/server-contract";
import { describe, expect, it, vi } from "vitest";
import {
  createSendOutboxDrainer,
  drainSendOutbox,
  type OutboxDeliveryFailure,
  type SendOutboxTransport,
} from "./send-outbox-drain";
import {
  createOutboxAttachment,
  resolveOutboxPause,
  createSubmissionId,
  type NewOutboxEntry,
  type OutboxEntry,
} from "./send-outbox-entry";
import type { SendOutboxStore } from "./send-outbox-store";

const STORE_ID = "store-test";

class RetryableFailure extends Error {}

class TerminalFailure extends Error {}

function classify(error: unknown): OutboxDeliveryFailure {
  return error instanceof TerminalFailure
    ? { kind: "terminal", code: "refused", message: error.message }
    : { kind: "retry" };
}

async function discardPaused(store: SendOutboxStore, submissionId: string) {
  const entry = (await store.list()).find(
    (item) => item.submissionId === submissionId,
  );

  if (entry?.state.kind !== "paused") throw new Error("Expected paused entry");
  await store.resolvePause(submissionId, {
    kind: "discard",
    pauseId: entry.state.pauseId,
  });
}

function createMemoryStore(): SendOutboxStore & { entries: OutboxEntry[] } {
  const entries: OutboxEntry[] = [];
  const aliases = new Map<string, string>();
  let knownStoreId: string | null = null;
  const listeners = new Set<() => void>();
  let sequence = 0;

  const update = (
    submissionId: string,
    change: (entry: OutboxEntry) => OutboxEntry,
  ): void => {
    const index = entries.findIndex(
      (entry) => entry.submissionId === submissionId,
    );

    const current = entries[index];

    if (current !== undefined) {
      entries[index] = change(current);
    }

    for (const listener of listeners) listener();
  };

  return {
    entries,
    async stage(entry) {
      sequence += 1;

      const staged: OutboxEntry = {
        ...entry,
        schema: 1,
        sequence,
        state: { kind: "waiting" },
      };

      entries.push(staged);

      return staged;
    },
    async list() {
      return [...entries];
    },
    async count() {
      return entries.length;
    },
    async recordUpload(args) {
      update(args.submissionId, (entry) => ({
        ...entry,
        attachments: entry.attachments.map((attachment) =>
          attachment.token === args.token
            ? { ...attachment, uploadedPath: args.path }
            : attachment,
        ),
      }));
    },
    async setState(submissionId, state) {
      update(submissionId, (entry) => ({ ...entry, state }));
    },
    async resolvePause(submissionId, resolution) {
      const index = entries.findIndex(
        (entry) => entry.submissionId === submissionId,
      );

      const current = entries[index];

      if (current) {
        const next = resolveOutboxPause(current, resolution);

        if (next === null) entries.splice(index, 1);
        else entries[index] = next;
      }

      for (const listener of listeners) listener();
    },
    async settle(args) {
      entries.splice(
        entries.findIndex((entry) => entry.submissionId === args.submissionId),
        1,
      );

      if (args.alias !== null) {
        aliases.set(args.alias.pendingChatId, args.alias.threadId);
      }
    },
    async readAlias(pendingChatId) {
      return aliases.get(pendingChatId) ?? null;
    },
    async readKnownStoreId() {
      return knownStoreId;
    },
    async rememberStoreId(storeId) {
      knownStoreId = storeId;
    },
    subscribe(listener) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
  };
}

interface FakeServer extends SendOutboxTransport {
  accepted: Map<string, SubmissionReceipt>;
  failNextSubmit: Error | null;
  loseNextReply: boolean;
  requests: SubmitRequest[];
  storeId: string | null;
  uploads: string[];
}

function createFakeServer(): FakeServer {
  const server: FakeServer = {
    accepted: new Map(),
    failNextSubmit: null,
    loseNextReply: false,
    requests: [],
    storeId: STORE_ID,
    uploads: [],
    async readStoreId() {
      return server.storeId;
    },
    async submit(request) {
      if (server.failNextSubmit !== null) {
        const failure = server.failNextSubmit;
        server.failNextSubmit = null;
        throw failure;
      }

      server.requests.push(request);

      const receipt = server.accepted.get(request.submissionId) ?? {
        version: 1,
        submissionId: request.submissionId,
        storeId: request.storeId,
        action: request.action.kind,
        threadId:
          request.action.kind === "thread-message"
            ? request.action.threadId
            : `thr_created_${server.accepted.size + 1}`,
        queuedMessageId: `qtm_${server.accepted.size + 1}`,
        acceptedAt: server.accepted.size + 1,
        replayed: false,
      };

      server.accepted.set(request.submissionId, receipt);

      if (server.loseNextReply) {
        server.loseNextReply = false;
        throw new RetryableFailure("reply lost");
      }

      return receipt;
    },
    async upload(args) {
      server.uploads.push(args.name);

      return `uploaded/${args.name}-${server.uploads.length}`;
    },
  };

  return server;
}

function message(threadId: string, text: string): NewOutboxEntry {
  return {
    submissionId: createSubmissionId(),
    storeId: STORE_ID,
    createdAt: 1,
    action: {
      kind: "thread-message",
      projectId: "proj-1",
      target: { threadId },
      message: { input: [{ type: "text", text, mentions: [] }] },
    },
    attachments: [],
  };
}

function sentTexts(server: FakeServer): string[] {
  return server.requests.map((request) => {
    const input =
      request.action.kind === "thread-message"
        ? request.action.message.input
        : request.action.thread.input;

    const first = input[0];

    return first?.type === "text" ? first.text : "";
  });
}

describe("send outbox drain", () => {
  it("reads pending entries alongside local identity but waits for identity before sending", async () => {
    const store = createMemoryStore();
    const server = createFakeServer();
    await store.stage(message("thr_a", "first"));
    let release!: () => void;

    const pending = new Promise<string>((resolve) => {
      release = () => resolve(STORE_ID);
    });

    const read = vi.spyOn(store, "readKnownStoreId").mockReturnValue(pending);
    const list = vi.spyOn(store, "list");
    const draining = drainSendOutbox({ classify, store, transport: server });
    await Promise.resolve();

    try {
      expect(read).toHaveBeenCalledOnce();
      expect(list).toHaveBeenCalledOnce();
      expect(server.requests).toHaveLength(0);
    } finally {
      release();
      await draining;
    }

    expect(server.requests).toHaveLength(1);
  });

  it("preserves the queue while waiting for auth across stale retries, uploads and wakes", async () => {
    vi.useFakeTimers();
    const store = createMemoryStore();
    const transport = createFakeServer();

    const attachment = await createOutboxAttachment({
      blob: new Blob(["memo"]),
      mimeType: "text/plain",
      name: "memo.txt",
      uploadedPath: null,
    });

    const first = await store.stage({
      ...message("thr-a", "first"),
      attachments: [attachment],
    });

    const second = await store.stage(message("thr-a", "second"));
    let held = false;

    const drainer = createSendOutboxDrainer({
      store,
      transport,
      classify,
      onDelivered: vi.fn(),
      withDrainLock: (work) => work(),
      suspended: () => held,
    });

    try {
      vi.spyOn(transport, "readStoreId").mockRejectedValueOnce(
        new Error("offline"),
      );
      drainer.wake();
      await vi.advanceTimersByTimeAsync(0);
      held = true;
      drainer.wake();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(transport.requests).toEqual([]);
      expect(transport.uploads).toEqual([]);
      expect(store.entries).toEqual([first, second]);
      expect(vi.getTimerCount()).toBe(0);
      held = false;
      const upload = transport.upload;
      transport.upload = async (args) => {
        held = true;

        return upload(args);
      };

      drainer.wake();
      await vi.advanceTimersByTimeAsync(0);
      expect(transport.requests).toEqual([]);
      expect(transport.uploads).toEqual(["memo.txt"]);
      drainer.wake();
      await vi.advanceTimersByTimeAsync(0);
      expect(transport.requests).toEqual([]);
      held = false;
      drainer.wake();
      await vi.advanceTimersByTimeAsync(0);
      expect(transport.requests.map((request) => request.submissionId)).toEqual(
        [first.submissionId, second.submissionId],
      );
      expect(transport.accepted.size).toBe(2);
      expect(transport.uploads).toEqual(["memo.txt"]);
      expect(store.entries).toEqual([]);
    } finally {
      drainer.dispose();
      vi.useRealTimers();
    }
  });

  it("reports an accepted message before a later submission finishes", async () => {
    const store = createMemoryStore();
    const server = createFakeServer();
    const first = await store.stage(message("thr_a", "first"));
    await store.stage(message("thr_b", "second"));
    const submit = server.submit;
    let release!: () => void;
    let beganSecond!: () => void;

    const secondStarted = new Promise<void>((resolve) => {
      beganSecond = resolve;
    });

    server.submit = async (request) => {
      if (request.submissionId !== first.submissionId) {
        beganSecond();
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      }

      return submit(request);
    };

    const onDelivered = vi.fn();

    const draining = drainSendOutbox({
      classify,
      store,
      transport: server,
      onDelivered,
    });

    await secondStarted;
    expect(onDelivered).toHaveBeenCalledOnce();
    expect(onDelivered.mock.calls[0]?.[0].entry.submissionId).toBe(
      first.submissionId,
    );
    release();
    await draining;
    expect(onDelivered).toHaveBeenCalledTimes(2);
  });

  it("delivers each chat's messages in the order they were staged and settles them", async () => {
    const store = createMemoryStore();
    const transport = createFakeServer();
    await store.stage(message("thr-a", "a1"));
    await store.stage(message("thr-b", "b1"));
    await store.stage(message("thr-a", "a2"));

    const result = await drainSendOutbox({ classify, store, transport });

    expect({
      outcome: result.outcome,
      remaining: store.entries.length,
      sent: sentTexts(transport),
    }).toEqual({ outcome: "idle", remaining: 0, sent: ["a1", "b1", "a2"] });
  });

  it("holds saved attachments across wakes and stops before submit if access changes during upload", async () => {
    const store = createMemoryStore();
    const transport = createFakeServer();

    const attachment = await createOutboxAttachment({
      blob: new Blob(["contents"]),
      mimeType: "text/plain",
      name: "saved.txt",
      uploadedPath: null,
    });

    const staged = await store.stage({
      ...message("thr-a", "preserved"),
      attachments: [attachment],
    });

    let held = true;

    const upload = vi
      .spyOn(transport, "upload")
      .mockImplementation(async () => {
        held = true;

        return "/test/saved.txt";
      });

    const deps = {
      classify,
      store: Object.assign(store, {
        authHeld: async (id: string) => id === STORE_ID && held,
      }),
      transport,
    };

    for (let i = 0; i < 3; i++) await drainSendOutbox(deps);
    expect(upload).not.toHaveBeenCalled();
    held = false;
    await drainSendOutbox(deps);
    expect(upload).toHaveBeenCalledOnce();
    expect(transport.requests).toHaveLength(0);
    expect(store.entries[0]?.submissionId).toBe(staged.submissionId);
    held = false;
    await drainSendOutbox(deps);
    expect(upload).toHaveBeenCalledOnce();
    expect(transport.requests.map((r) => r.submissionId)).toEqual([
      staged.submissionId,
    ]);
  });

  it("keeps a message after a lost reply and resolves the retry to the same acceptance", async () => {
    const store = createMemoryStore();
    const transport = createFakeServer();
    const staged = await store.stage(message("thr-a", "only once"));
    transport.loseNextReply = true;

    const first = await drainSendOutbox({ classify, store, transport });
    const keptAfterLostReply = store.entries.length;
    const second = await drainSendOutbox({ classify, store, transport });

    expect({
      acceptedOnServer: transport.accepted.size,
      attempts: transport.requests.map((request) => request.submissionId),
      first: first.outcome,
      keptAfterLostReply,
      remaining: store.entries.length,
      second: {
        delivered: second.delivered.map((item) => item.receipt.submissionId),
        outcome: second.outcome,
      },
    }).toEqual({
      acceptedOnServer: 1,
      attempts: [staged.submissionId, staged.submissionId],
      first: "retry",
      keptAfterLostReply: 1,
      remaining: 0,
      second: { delivered: [staged.submissionId], outcome: "idle" },
    });
  });

  it("uploads a staged file once, declares its content and reuses the upload on retry", async () => {
    const store = createMemoryStore();
    const transport = createFakeServer();

    const attachment = await createOutboxAttachment({
      blob: new Blob(["file bytes"], { type: "text/plain" }),
      mimeType: "text/plain",
      name: "notes.txt",
      uploadedPath: null,
    });

    await store.stage({
      ...message("thr-a", "with a file"),
      action: {
        kind: "thread-message",
        projectId: "proj-1",
        target: { threadId: "thr-a" },
        message: {
          input: [
            { type: "text", text: "with a file", mentions: [] },
            {
              type: "localFile",
              path: attachment.token,
              name: "notes.txt",
              sizeBytes: attachment.sizeBytes,
            },
          ],
        },
      },
      attachments: [attachment],
    });

    const onDelivered = vi.fn();

    transport.failNextSubmit = new RetryableFailure("offline");
    await drainSendOutbox({ classify, store, transport, onDelivered });
    expect(onDelivered).not.toHaveBeenCalled();
    const keptBytes = store.entries[0]?.attachments[0]?.blob.size;
    await drainSendOutbox({ classify, store, transport, onDelivered });

    const request = transport.requests[0];

    expect(
      onDelivered.mock.calls[0]?.[0].entry.action.message.input[1].path,
    ).toBe("uploaded/notes.txt-1");
    expect({
      declared: request?.attachments,
      deliveredUploadedPath:
        onDelivered.mock.calls[0]?.[0]?.entry.attachments[0]?.uploadedPath,
      keptBytes,
      remaining: store.entries.length,
      sentPath:
        request?.action.kind === "thread-message"
          ? request.action.message.input[1]
          : null,
      uploads: transport.uploads,
    }).toEqual({
      declared: [
        {
          path: "uploaded/notes.txt-1",
          sha256: attachment.sha256,
          sizeBytes: 10,
        },
      ],
      deliveredUploadedPath: "uploaded/notes.txt-1",
      keptBytes: 10,
      remaining: 0,
      sentPath: {
        type: "localFile",
        path: "uploaded/notes.txt-1",
        name: "notes.txt",
        sizeBytes: 10,
      },
      uploads: ["notes.txt"],
    });
  });

  it("sends a follow-up for a new chat only after the chat is accepted, and to the created chat", async () => {
    const store = createMemoryStore();
    const transport = createFakeServer();

    await store.stage({
      submissionId: createSubmissionId(),
      storeId: STORE_ID,
      createdAt: 1,
      action: {
        kind: "new-thread",
        pendingChatId: "pending_1",
        thread: {
          origin: "app",
          projectId: "proj-1",
          input: [{ type: "text", text: "first prompt", mentions: [] }],
          environment: {
            type: "host",
            hostId: "host-1",
            workspace: { type: "unmanaged", path: null },
          },
          startedOnBehalfOf: null,
          originKind: null,
        },
      },
      attachments: [],
    });

    await store.stage({
      ...message("unused", "follow-up"),
      action: {
        kind: "thread-message",
        projectId: "proj-1",
        target: { pendingChatId: "pending_1" },
        message: {
          input: [{ type: "text", text: "follow-up", mentions: [] }],
        },
      },
    });

    transport.failNextSubmit = new RetryableFailure("offline");
    await drainSendOutbox({ classify, store, transport });
    const sentWhileOffline = transport.requests.length;
    await drainSendOutbox({ classify, store, transport });

    const followUp = transport.requests[1];

    expect({
      followUpThread:
        followUp?.action.kind === "thread-message"
          ? followUp.action.threadId
          : null,
      order: sentTexts(transport),
      remaining: store.entries.length,
      sentWhileOffline,
    }).toEqual({
      followUpThread: "thr_created_1",
      order: ["first prompt", "follow-up"],
      remaining: 0,
      sentWhileOffline: 0,
    });
  });

  it("pauses a refused message, holds later ones in that chat and still delivers other chats", async () => {
    const store = createMemoryStore();
    const transport = createFakeServer();
    const refused = await store.stage(message("thr-a", "refused"));
    await store.stage(message("thr-a", "held behind it"));
    await store.stage(message("thr-b", "other chat"));
    transport.failNextSubmit = new TerminalFailure("Thread not found");

    const result = await drainSendOutbox({ classify, store, transport });

    expect({
      outcome: result.outcome,
      remaining: store.entries.map((entry) => ({
        state: entry.state,
        submissionId: entry.submissionId === refused.submissionId,
      })),
      sent: sentTexts(transport),
    }).toEqual({
      outcome: "idle",
      remaining: [
        {
          state: {
            kind: "paused",
            pauseId: expect.any(String),
            code: "refused",
            message: "Thread not found",
          },
          submissionId: true,
        },
        { state: { kind: "waiting" }, submissionId: false },
      ],
      sent: ["other chat"],
    });
  });

  it("resumes in order after discard and stops at the next refusal", async () => {
    const store = createMemoryStore();
    const transport = createFakeServer();
    const first = await store.stage(message("thr-a", "one"));
    await store.stage(message("thr-a", "two"));
    const third = await store.stage(message("thr-a", "three"));
    await store.stage(message("thr-a", "four"));
    const submit = transport.submit;

    transport.submit = async (request) => {
      if (
        request.submissionId === first.submissionId ||
        request.submissionId === third.submissionId
      )
        throw new TerminalFailure("Refused");

      return submit(request);
    };

    await drainSendOutbox({ classify, store, transport });
    expect(sentTexts(transport)).toEqual([]);
    await discardPaused(store, first.submissionId);
    await drainSendOutbox({ classify, store, transport });
    expect(sentTexts(transport)).toEqual(["two"]);
    expect(store.entries.map(({ state }) => state.kind)).toEqual([
      "paused",
      "waiting",
    ]);
    await discardPaused(store, third.submissionId);
    await drainSendOutbox({ classify, store, transport });
    expect(sentTexts(transport)).toEqual(["two", "four"]);
    expect(store.entries).toEqual([]);
  });

  it("rechecks the queue if another tab held the lock when discard released a message", async () => {
    vi.useFakeTimers();
    const store = createMemoryStore();
    const transport = createFakeServer();
    await store.stage(message("thr-a", "released"));
    let available = false;

    const drainer = createSendOutboxDrainer({
      classify,
      store,
      transport,
      onDelivered: vi.fn(),
      withDrainLock: async (work) => (available ? work() : null),
    });

    try {
      drainer.wake();
      await vi.advanceTimersByTimeAsync(0);
      expect(sentTexts(transport)).toEqual([]);
      available = true;
      await vi.advanceTimersByTimeAsync(1000);
      expect(sentTexts(transport)).toEqual(["released"]);
    } finally {
      drainer.dispose();
      vi.useRealTimers();
    }
  });

  it("keeps follow-ups paused when the original chat was discarded before creation", async () => {
    const store = createMemoryStore();
    const transport = createFakeServer();

    for (const text of ["first", "second"]) {
      const followUp = message("unused", text);

      if (followUp.action.kind !== "thread-message")
        throw new Error("Missing message");
      followUp.action.target = { pendingChatId: "missing-chat" };
      await store.stage(followUp);
    }

    await drainSendOutbox({ classify, store, transport });
    expect(sentTexts(transport)).toEqual([]);
    expect(store.entries.map((entry) => entry.state)).toMatchObject([
      { kind: "paused", code: "chat_not_created", pauseId: expect.any(String) },
      { kind: "waiting" },
    ]);
  });

  it("holds the real chat behind a paused follow-up addressed to its earlier alias", async () => {
    const store = createMemoryStore();
    const transport = createFakeServer();
    vi.spyOn(store, "readAlias").mockResolvedValue("thr-a");
    const earlier = message("thr-a", "earlier");

    if (earlier.action.kind !== "thread-message")
      throw new Error("Missing message");
    earlier.action.target = { pendingChatId: "pending-a" };
    await store.stage(earlier);
    await store.stage(message("thr-a", "later"));
    await store.stage(message("thr-b", "unrelated"));
    transport.failNextSubmit = new TerminalFailure("Refused");
    await drainSendOutbox({ classify, store, transport });
    await drainSendOutbox({ classify, store, transport });
    expect(sentTexts(transport)).toEqual(["unrelated"]);
    await discardPaused(store, earlier.submissionId);
    await drainSendOutbox({ classify, store, transport });
    expect(sentTexts(transport)).toEqual(["unrelated", "later"]);
  });

  it("leaves messages for another store and for a server without the route untouched", async () => {
    const store = createMemoryStore();
    const transport = createFakeServer();
    await store.stage({ ...message("thr-a", "other"), storeId: "store-other" });
    await store.stage(message("thr-a", "mine"));

    const delivered = await drainSendOutbox({ classify, store, transport });
    const afterOtherStore = store.entries.map((entry) => entry.storeId);
    await store.stage(message("thr-a", "later"));
    transport.storeId = null;
    const unsupported = await drainSendOutbox({ classify, store, transport });

    expect({
      afterOtherStore,
      delivered: delivered.outcome,
      knownStoreId: await store.readKnownStoreId(),
      remaining: store.entries.length,
      sent: sentTexts(transport),
      unsupported: unsupported.outcome,
    }).toEqual({
      afterOtherStore: ["store-other"],
      delivered: "idle",
      knownStoreId: STORE_ID,
      remaining: 2,
      sent: ["mine"],
      unsupported: "unsupported",
    });
  });

  it("retries on a bounded backoff, drains again on wake and skips a pass another tab holds", async () => {
    vi.useFakeTimers();

    try {
      const store = createMemoryStore();
      const transport = createFakeServer();
      const delivered: string[] = [];
      let lockAvailable = true;
      await store.stage(message("thr-a", "eventually"));

      const drainer = createSendOutboxDrainer({
        classify,
        onDelivered: (item) => delivered.push(item.receipt.submissionId),
        store,
        transport,
        withDrainLock: async (work) => (lockAvailable ? await work() : null),
      });

      transport.failNextSubmit = new RetryableFailure("offline");
      drainer.wake();
      await vi.advanceTimersByTimeAsync(0);
      const afterFirstPass = store.entries.length;
      await vi.advanceTimersByTimeAsync(1_000);
      const afterRetry = store.entries.length;

      await store.stage(message("thr-a", "held by other tab"));
      lockAvailable = false;
      drainer.wake();
      await vi.advanceTimersByTimeAsync(60_000);
      const whileOtherTabHolds = store.entries.length;

      lockAvailable = true;
      drainer.wake();
      await vi.advanceTimersByTimeAsync(0);
      drainer.dispose();

      expect({
        afterFirstPass,
        afterRetry,
        delivered: delivered.length,
        remaining: store.entries.length,
        whileOtherTabHolds,
      }).toEqual({
        afterFirstPass: 1,
        afterRetry: 0,
        delivered: 2,
        remaining: 0,
        whileOtherTabHolds: 1,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["lock", "read"])(
    "recovers from a rejected local %s without stranding later sends",
    async (failure) => {
      vi.useFakeTimers();
      const store = createMemoryStore();
      const transport = createFakeServer();
      const first = await store.stage(message("thr-a", "first"));
      let attempts = 0;

      if (failure === "read")
        vi.spyOn(store, "list").mockRejectedValueOnce(new Error("read failed"));

      const drainer = createSendOutboxDrainer({
        classify,
        onDelivered: vi.fn(),
        store,
        transport,
        withDrainLock: async (work) => {
          attempts += 1;

          if (failure === "lock" && attempts === 1)
            throw new Error("lock failed");

          return work();
        },
      });

      try {
        drainer.wake();
        await vi.advanceTimersByTimeAsync(999);
        expect(attempts).toBe(1);
        expect(store.entries).toEqual([first]);
        expect(transport.requests).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(1);
        expect(attempts).toBe(2);
        const second = await store.stage(message("thr-a", "second"));
        drainer.wake();
        await vi.advanceTimersByTimeAsync(0);
        expect(
          transport.requests.map((request) => request.submissionId),
        ).toEqual([first.submissionId, second.submissionId]);
        expect(store.entries).toEqual([]);
      } finally {
        drainer.dispose();
        vi.useRealTimers();
      }
    },
  );

  it("ignores wake calls and skips scheduling retries after dispose", async () => {
    vi.useFakeTimers();

    try {
      const store = createMemoryStore();
      const transport = createFakeServer();
      await store.stage(message("thr-a", "retry-after-dispose"));
      transport.failNextSubmit = new RetryableFailure("offline");

      let releaseLock!: () => void;

      const lockPromise = new Promise<void>((resolve) => {
        releaseLock = resolve;
      });

      let drainCalls = 0;

      const drainer = createSendOutboxDrainer({
        classify,
        onDelivered: () => {},
        store,
        transport,
        withDrainLock: async (work) => {
          drainCalls += 1;
          await lockPromise;

          return await work();
        },
      });

      drainer.wake();
      expect(drainCalls).toBe(1);

      drainer.dispose();
      drainer.wake();
      releaseLock();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(drainCalls).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps retrying at the 30s capped delay beyond 6 consecutive failures until online", async () => {
    vi.useFakeTimers();

    try {
      const store = createMemoryStore();
      const server = createFakeServer();
      let attempts = 0;

      const transport: SendOutboxTransport = {
        readStoreId: () => server.readStoreId(),
        upload: (args) => server.upload(args),
        submit: async (request) => {
          attempts += 1;

          if (attempts <= 7) {
            throw new RetryableFailure("still offline");
          }

          return server.submit(request);
        },
      };

      const delivered: string[] = [];
      await store.stage(message("thr-offline", "after extended outage"));

      const drainer = createSendOutboxDrainer({
        classify,
        onDelivered: (item) => delivered.push(item.receipt.submissionId),
        store,
        transport,
        withDrainLock: async (work) => await work(),
      });

      drainer.wake();
      await vi.advanceTimersByTimeAsync(0);
      expect(attempts).toBe(1);

      for (const delayMs of [
        1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000,
      ]) {
        await vi.advanceTimersByTimeAsync(delayMs);
      }

      drainer.dispose();
      expect(attempts).toBe(8);
      expect(delivered).toHaveLength(1);
      expect(store.entries).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
