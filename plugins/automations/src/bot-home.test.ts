import Database from "better-sqlite3";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
import { createTempDirTracker } from "@omnyo/plugin-sdk/testing";
import { afterEach, expect, it, vi } from "vitest";
import type { ExperimentalPluginRpcHandlerContext } from "@omnyo/plugin-sdk";
import {
  botHomeMigration,
  createBotHomes,
  type HomePorts,
  type HomeSubmission,
  type HomeReceipt,
} from "./bot-home.js";
import { createHomeSource } from "./bot-home-source.js";
import { botHomeContract, type HomeDraft } from "./bot-home-contract.js";

const temp = createTempDirTracker("private-home-");

const connections: Database.Database[] = [];

afterEach(() => {
  for (const db of connections.splice(0)) if (db.open) db.close();
  temp.cleanup();
});

const caller: ExperimentalPluginRpcHandlerContext & {
  experimental_humanActionContext: { ownerKey: string };
} = {
  experimental_caller: { kind: "client" },
  experimental_callerUser: { role: "owner", userId: "owner" },
  experimental_humanActionContext: {
    sessionId: "session",
    ownerKey: "ws",
    ownerInteractive: true,
    ownerAdminInteractive: false,
    expiresAt: Date.now() + 60000,
  },
  callerSurface: "app",
  experimental_signal: new AbortController().signal,
};

const target = { projectId: "web", assignmentId: "a", generation: 1 };

const question = (text: string): HomeDraft => ({
  target,
  question: text,
  selection: null,
  roleRevision: "r1",
  operationKey: randomUUID(),
});

const pick = {
  kind: "picked" as const,
  threadId: "shared",
  messageId: "message",
  revision: "m1",
  start: 7,
  end: 14,
  digest: createHash("sha256").update("excerpt").digest("hex"),
};

function complete(s: HomeSubmission): HomeReceipt {
  return {
    ...s,
    revision: 2,
    phase: "completed",
    threadId: "private",
    placement: "Scoped read",
    dependencies: [{ kind: "grant", id: "read", revision: "g1" }],
    answer: {
      outcome: "granted answer",
      uncertainty: "not reproduced",
      files: "None",
      decision: null,
      evidence: [],
    },
  };
}

function setup() {
  const filename = join(temp.create(), "home.sqlite");
  const sent: HomeSubmission[] = [];
  const revoked = new Set<string>();
  const receipts = new Map<string, HomeReceipt>();
  let paused = false;

  const ports: HomePorts = {
    sourceProject: async (_owner, threadId) =>
      threadId === "shared" ? "web" : null,
    targets: () => [target],
    resolve: (ownerId, t) =>
      ownerId !== "owner" || t.generation !== 1
        ? null
        : {
            target: t,
            ownerId,
            workspaceId: "ws",
            audience: "private",
            role: "Review",
            roleRevision: "r1",
            name: "Reviewer",
            project: t.projectId,
            route: "Local",
            usage: "One start",
            hold: null,
            paused,
            dependencies: [],
          },
    authorized: (_a, deps) => deps.every((d) => !revoked.has(d.id)),
    readSelection: (_a, s) =>
      s.threadId === "shared" && s.messageId === "message"
        ? {
            text: "hidden excerpt hidden",
            revision: "m1",
            dependencies: [{ kind: "source", id: "message", revision: "m1" }],
          }
        : null,
    async submit(s) {
      sent.push(s);

      return {
        ...s,
        phase: "running",
        revision: 1,
        threadId:
          s.threadId ??
          (s.homeId === sent[0].homeId ? "private" : "private-" + s.homeId),
        placement: "Scoped read",
        dependencies: [],
      };
    },
    async lookupReceipt(k) {
      return receipts.get(k.submissionId) ?? null;
    },
    pause() {
      paused = true;
    },
    obligations: () => [],
  };

  function open() {
    const db = new Database(filename);
    connections.push(db);

    return { db, ...createBotHomes(db, ports) };
  }

  const home = open();
  home.db.exec(botHomeMigration);

  return { ...home, open, ports, sent, revoked, receipts };
}

it("reads exactly the picked message, checks ownership after retrieval and rejects an edited source", async () => {
  const state = setup();
  const requests: unknown[] = [];
  let user = "owner";
  let text = "hidden excerpt hidden";
  let archivedAt: number | null = null;
  let archiveDuringRead = false;

  const source = createHomeSource({
    experimental_team: { getThreadOwnerUserId: () => user },
    sdk: {
      threads: {
        async get({ threadId }) {
          return {
            id: threadId,
            projectId: "web",
            archivedAt,
            deletedAt: null,
          };
        },
        async message(input) {
          requests.push(input);

          if (archiveDuringRead) archivedAt = Date.now();

          return { message: { messageSeq: 7, text } };
        },
      },
    },
  });

  const { handlers } = createBotHomes(state.db, { ...state.ports, ...source });

  const selection = {
    ...pick,
    messageId: "7",
    revision: createHash("sha256").update(text).digest("hex"),
  };

  expect(
    await handlers.bot_home_preview({ target, selection }, caller),
  ).toEqual({ excerpt: "excerpt" });
  expect(requests).toEqual([
    { threadId: "shared", seq: 7, before: 0, after: 0 },
  ]);
  text += "changed";
  await expect(
    handlers.bot_home_ask({ ...question("review"), selection }, caller),
  ).rejects.toThrow("Context changed");
  user = "other";
  await expect(
    handlers.bot_home_preview({ target, selection }, caller),
  ).rejects.toThrow("Context changed");
  user = "owner";
  text = "hidden excerpt hidden";
  archiveDuringRead = true;
  await expect(
    handlers.bot_home_preview({ target, selection }, caller),
  ).rejects.toThrow("Context changed");
  expect(requests).toHaveLength(3);
  expect(state.sent).toHaveLength(0);
});

it("persists only verified checkpoint artifacts and hides all derivatives on withdrawal", async () => {
  const { sent, handlers, revoked, settle, open } = setup();
  await handlers.bot_home_ask(question("Save report"), caller);
  const key = sent[0];

  const file = {
    reference: "report",
    revision: "r1",
    owner: "owner",
    digest: "1".repeat(64),
    length: 14,
    retention: "until released",
  };

  const checkpoint = {
    objective: "read evidence",
    revision: "r1",
    result: "reviewed",
    nextCheck: "verify",
    openQuestion: null,
    artifacts: [file],
  };

  const receipt: HomeReceipt = {
    ...key,
    threadId: "private",
    revision: 2,
    phase: "running",
    placement: "scoped",
    checkpoint,
    dependencies: [],
  };

  expect(() => settle(key, receipt)).toThrow("artifact");
  receipt.dependencies.push({
    kind: "artifact",
    id: file.reference,
    revision: file.revision,
  });
  settle(key, receipt);
  const reopened = open().handlers;
  expect(
    (await reopened.bot_home_inspect(target, caller)).requests[0].checkpoint,
  ).toEqual(checkpoint);
  revoked.add(file.reference);
  expect(
    (await reopened.bot_home_inspect(target, caller)).requests[0].checkpoint,
  ).toBeNull();
});

it("browses 20 assignments without homes or turns and denies stale or nonhuman callers", async () => {
  const { db, sent, handlers } = setup();

  for (let i = 0; i < 20; i++)
    expect(
      (
        await handlers.bot_home_inspect(
          { ...target, assignmentId: String(i) },
          caller,
        )
      ).homeId,
    ).toBeNull();
  expect(
    await handlers.bot_home_targets({ threadId: "shared" }, caller),
  ).toEqual([
    { target, name: "Reviewer", project: "web", hasConversation: false },
  ]);
  await expect(
    handlers.bot_home_targets({ threadId: "missing" }, caller),
  ).rejects.toThrow("unavailable");
  expect(db.prepare("SELECT count(*) FROM bot_homes").pluck().get()).toBe(0);

  for (const other of [
    { callerSurface: "cli" as const },
    { experimental_humanActionContext: null },
    {
      experimental_humanActionContext: {
        ...caller.experimental_humanActionContext,
        ownerKey: "another-workspace",
      },
    },
    {
      experimental_humanActionContext: {
        ...caller.experimental_humanActionContext!,
        expiresAt: 0,
      },
    },
    {
      experimental_caller: { kind: "plugin" as const, pluginId: "automations" },
    },
    { experimental_callerUser: { userId: "other", role: "owner" as const } },
  ])
    expect(() =>
      handlers.bot_home_inspect(target, { ...caller, ...other }),
    ).toThrow("unavailable");
  expect(() =>
    handlers.bot_home_inspect({ ...target, generation: 2 }, caller),
  ).toThrow();
  expect(sent).toHaveLength(0);
});

it("keeps unavailable private status empty without looking up conversations or relaxing the picker", async () => {
  const { handlers, db, ports } = setup();
  const status = { threadId: "shared", statusOnly: true };
  const lookup = vi.spyOn(ports, "sourceProject");
  const read = vi.spyOn(db, "prepare");

  for (const other of [
    { experimental_humanActionContext: null },
    {
      experimental_humanActionContext: {
        ...caller.experimental_humanActionContext,
        expiresAt: 0,
      },
    },
    { callerSurface: "cli" as const },
    { experimental_callerUser: null },
    { experimental_signal: AbortSignal.abort() },
  ]) {
    const ctx = { ...caller, ...other };
    expect(await handlers.bot_home_targets(status, ctx)).toEqual([]);
    await expect(
      handlers.bot_home_targets({ threadId: "shared" }, ctx),
    ).rejects.toThrow("unavailable");
  }

  expect(read).not.toHaveBeenCalled();
  expect(lookup).not.toHaveBeenCalled();
});

it("rechecks private status after reading the source and still surfaces unexpected failures", async () => {
  const { handlers, ports } = setup();
  await handlers.bot_home_ask(
    { ...question("From chat"), sourceThreadId: "shared" },
    caller,
  );
  const status = { threadId: "shared", statusOnly: true };
  const targets = vi.spyOn(ports, "targets");
  const original = caller.experimental_humanActionContext;
  let action: typeof original | null = original;

  const ctx = {
    ...caller,
    get experimental_humanActionContext() {
      return action;
    },
  };

  for (const next of [
    null,
    { ...original, sessionId: "new" },
    { ...original, ownerKey: "other" },
  ]) {
    action = original;
    ports.sourceProject = async () => {
      action = next;

      return target.projectId;
    };

    expect(await handlers.bot_home_targets(status, ctx)).toEqual([]);
    expect(action).toBe(next);
  }

  expect(targets).not.toHaveBeenCalled();

  ports.sourceProject = async () => {
    throw new Error("storage failed");
  };

  await expect(handlers.bot_home_targets(status, caller)).rejects.toThrow(
    "storage failed",
  );
});

it("does not return targets or submit selected text across a workspace switch", async () => {
  const { handlers, ports, db, sent } = setup();
  const original = caller.experimental_humanActionContext;
  let action = original;
  const switched = { ...original, ownerKey: "another-workspace" };

  const ctx = {
    ...caller,
    get experimental_humanActionContext() {
      return action;
    },
  };

  ports.sourceProject = async () => {
    action = switched;

    return target.projectId;
  };

  await expect(
    handlers.bot_home_targets({ threadId: "shared" }, ctx),
  ).rejects.toThrow("unavailable");
  action = original;
  const read = ports.readSelection;
  ports.readSelection = async (...args) => {
    action = switched;

    return read(...args);
  };

  await expect(
    handlers.bot_home_ask({ ...question("review"), selection: pick }, ctx),
  ).rejects.toThrow("unavailable");
  expect(db.prepare("SELECT count(*) FROM bot_homes").pluck().get()).toBe(0);
  expect(sent).toHaveLength(0);
});

it("serializes first requests across connections, pins input, and binds the second to the confirmed home", async () => {
  const { handlers, sent, open, receipts } = setup();
  const other = open().handlers;
  const first = question("first");
  first.selection = pick;
  const second = question("second");

  const requests = Promise.all([
    handlers.bot_home_ask(first, caller),
    other.bot_home_ask(second, caller),
    other.bot_home_ask(first, caller),
  ]);

  second.question = "edited";
  const views = await requests;
  expect(new Set(views.map((v) => v.homeId)).size).toBe(1);
  expect(sent).toHaveLength(1);
  expect(sent[0].context.excerpt).toBe("excerpt");
  expect(JSON.stringify(sent[0])).not.toContain("hidden");
  expect(sent[0].destination.kind).toBe("private-home");
  receipts.set(sent[0].submissionId, complete(sent[0]));
  const view = await other.bot_home_refresh(target, caller);
  expect(view.requests.map((r) => r.phase)).toEqual(["completed", "running"]);
  expect(sent.map((s) => s.context.draft.question)).toEqual([
    "first",
    "second",
  ]);
  expect(sent[1].threadId).toBe("private");
  expect(sent[1].session).toBe("fresh");
  expect(sent[1].context.excerpt).toBeNull();
  await expect(handlers.bot_home_ask(second, caller)).rejects.toThrow(
    "changed",
  );
});

it("reconciles an interrupted send after restart, suppresses derived output and never retries on uncertainty", async () => {
  const { handlers, db, open, ports, sent, receipts, revoked } = setup();
  ports.submit = async (s) => {
    sent.push(s);
    throw new Error("transport lost");
  };

  const draft = question("selected");
  draft.selection = pick;
  const view = await handlers.bot_home_ask(draft, caller);
  expect(view.requests[0].phase).toBe("unknown");
  db.close();
  const next = open().handlers;
  await next.bot_home_ask(draft, caller);
  await next.bot_home_refresh(target, caller);
  expect(sent).toHaveLength(1);
  receipts.set(sent[0].submissionId, complete(sent[0]));
  expect(
    (await next.bot_home_refresh(target, caller)).requests[0].answer?.outcome,
  ).toBe("granted answer");
  revoked.add("read");
  const redacted = await next.bot_home_inspect(target, caller);
  expect(redacted.requests[0]).toMatchObject({
    phase: "restricted",
    answer: null,
    question: null,
    excerpt: null,
    threadId: null,
    placement: null,
  });
  expect(
    (await next.bot_home_inspect({ ...target, projectId: "mobile" }, caller))
      .requests,
  ).toEqual([]);
  revoked.add("message");
  await expect(
    next.bot_home_preview({ target, selection: pick }, caller),
  ).rejects.toThrow();
  await expect(
    next.bot_home_ask({ ...draft, operationKey: randomUUID() }, caller),
  ).rejects.toThrow();
  expect(sent).toHaveLength(1);
});

it("links only the verified source even after removing a selection", async () => {
  const { handlers, ports, sent } = setup();

  const links = () =>
    handlers.bot_home_targets({ threadId: "shared", statusOnly: true }, caller);

  await handlers.bot_home_ask(question("From profile"), caller);
  expect(await links()).toEqual([]);
  await expect(
    handlers.bot_home_ask(
      { ...question("Wrong project"), sourceThreadId: "elsewhere" },
      caller,
    ),
  ).rejects.toThrow("unavailable");
  await handlers.bot_home_ask(
    { ...question("From chat"), sourceThreadId: "shared" },
    caller,
  );
  expect(await links()).toEqual([
    { name: "Reviewer", project: "web", target, hasConversation: true },
  ]);
  expect(sent).toHaveLength(1);
  ports.sourceProject = async () => null;
  expect(await links()).toEqual([]);
  await expect(
    handlers.bot_home_targets({ threadId: "shared" }, caller),
  ).rejects.toThrow("unavailable");
});

it("closes only after settlement, transfers only selected queued work and never revives a cancellation", async () => {
  const { handlers, open, sent, settle, ports } = setup();
  await handlers.bot_home_ask(question("first"), caller);
  await handlers.bot_home_ask(question("move"), caller);
  const last = question("cancel");
  const view = await handlers.bot_home_ask(last, caller);
  const [first, move, cancel] = view.requests;
  expect(cancel.position).toBe(2);
  expect(() =>
    handlers.bot_home_cancel({ target, requestId: first.id }, caller),
  ).toThrow();
  await handlers.bot_home_cancel({ target, requestId: cancel.id }, caller);
  const close = { target, homeId: view.homeId!, transfer: [move.id] };
  expect(() => handlers.bot_home_close(close, caller)).toThrow();
  settle(sent[0], complete(sent[0]));
  ports.obligations = () => ["Required question"];
  expect(() => handlers.bot_home_close(close, caller)).toThrow();
  ports.obligations = () => [];
  expect(() =>
    handlers.bot_home_close({ ...close, transfer: [] }, caller),
  ).toThrow();
  const replacement = await handlers.bot_home_close(close, caller);
  expect(replacement.homeId).not.toBe(view.homeId);
  const resumed = open().handlers;
  await resumed.bot_home_ask(last, caller);
  await resumed.bot_home_refresh(target, caller);
  expect(sent.map((s) => s.context.draft.question)).toEqual(["first", "move"]);
  expect(sent[1].threadId).toBeNull();
  expect(sent[1].homeId).toBe(replacement.homeId);
  expect(
    (await resumed.bot_home_inspect(target, caller)).requests[0].threadId,
  ).toBe("private-" + replacement.homeId);
});

it("rejects forged destinations and stops at pause or revoked queued evidence", async () => {
  const { handlers, sent, revoked, settle } = setup();
  const draft = question("@plain text");
  expect(
    botHomeContract.bot_home_ask.input.safeParse({
      ...draft,
      destination: "public",
    }).success,
  ).toBe(false);
  await handlers.bot_home_ask(draft, caller);
  expect(sent[0].context.excerpt).toBeNull();
  await handlers.bot_home_ask(
    { ...question("queued"), selection: pick },
    caller,
  );
  revoked.add("message");
  expect(() =>
    settle(sent[0], { ...complete(sent[0]), homeId: "other" }),
  ).toThrow();
  settle(sent[0], complete(sent[0]));
  const view = await handlers.bot_home_refresh(target, caller);
  expect(view.requests[1].phase).toBe("restricted");
  expect((await handlers.bot_home_pause(target, caller)).paused).toBe(true);
  await expect(
    handlers.bot_home_ask(question("paused"), caller),
  ).rejects.toThrow();
  expect(sent).toHaveLength(1);
});
