import Database from "better-sqlite3";
import { describe, expect, it, vi } from "vitest";
import {
  GitHubMentions,
  mentionMigrations,
  type MentionBinding,
  type WakePage,
} from "../mentions.js";
import { addresses, personalResponse, readMentions } from "../mention-source.js";

const target: MentionBinding = {
  workspaceId: "workspace",
  connectionId: "team",
  bindingRevision: "grant-4",
  accountRevision: "account-3",
  profileId: "profile",
  roleRevision: "role-1",
  handle: "reviewer",
  audience: "private-A",
  principal: "alice",
  projectId: "web",
  assignmentId: "assignment",
  generation: 3,
  repository: "org/project",
  repositoryId: 901,
  objectId: "PR1",
  kind: "pr",
  number: 5,
  authorIds: ["human"],
  identity: { mode: "app", appId: "7", installationId: 501 },
};

const owner = {
  callerSurface: "app" as const,
  experimental_caller: { kind: "client" as const },
  experimental_callerUser: { userId: "alice", role: "owner" as const },
  experimental_humanActionContext: {
    sessionId: "session",
    ownerKey: "workspace",
    ownerInteractive: true as const,
    ownerAdminInteractive: false,
    expiresAt: Date.now() + 600000,
  },
  experimental_signal: new AbortController().signal,
};

const cursor = {
  streamId: "7:501:" + "a".repeat(32),
  scopeId: "b".repeat(64),
  after: 1,
  highWater: 1,
};

const time = "2026-01-02T03:04:05Z";

function fixture() {
  let db = new Database(":memory:");

  for (const migration of mentionMigrations) db.exec(migration);

  const comment = {
    id: "C1",
    body: "@reviewer what failed?",
    author: { __typename: "User", id: "human", login: "mia" },
    updatedAt: time,
    url: "https://github.com/org/project/pull/5#discussion_r21",
    isMinimized: false,
  };

  const pageInfo = { hasNextPage: false, endCursor: null };
  const thread = { id: "T1", isResolved: false, comments: { nodes: [comment], pageInfo } };

  const item = {
    id: "PR1",
    number: 5,
    comments: { nodes: [], pageInfo },
    reviews: { nodes: [], pageInfo },
    reviewThreads: { nodes: [thread], pageInfo },
  };

  const data = {
    viewer: { id: "owner" },
    repository: { databaseId: 901, nameWithOwner: "org/project", item },
  };

  const app = vi.fn(async () => ({ data }));
  const personal = vi.fn(async () => ({ data }));

  const wakes: WakePage = {
    streamId: cursor.streamId,
    scopeId: cursor.scopeId,
    nextCursor: 1,
    highWater: 1,
    verifiedUntil: Date.now() + 60_000,
    reconcileRequired: true,
    events: [
      {
        event: "pull_request_review_comment",
        sequence: 1,
        repository: "org/project",
        number: 5,
        commentId: 21,
      },
    ],
  };

  const events = vi.fn(async () => wakes);
  const receive = vi.fn(async () => ({ privateResponse: "The build failed in setup." }));
  const binding = structuredClone(target);

  const authority = {
    reconcileCheck: vi.fn(async () => {}),
    resolve: vi.fn(async (): Promise<MentionBinding[]> => [binding]),
    receive,
  };

  const propose = vi.fn().mockReturnValueOnce("draft-A").mockReturnValue("draft-B");

  function open() {
    return new GitHubMentions(db, authority, { app, personal, events }, propose);
  }

  return {
    get db() {
      return db;
    },
    app,
    personal,
    wakes,
    events,
    authority,
    comment,
    thread,
    receive,
    binding,
    propose,
    item,
    data,
    service: open(),
    reopen() {
      const rows = db.serialize();
      db.close();
      db = new Database(rows);

      return open();
    },
  };
}

describe("private GitHub mentions", () => {
  it("checks the verified workspace and owner on list and save, even after an awaited lookup", async () => {
    const f = fixture();
    await f.service.sync("refresh");

    const context = {
      ...owner,
      experimental_humanActionContext: { ...owner.experimental_humanActionContext },
    };

    expect(await f.service.bindings(context)).toEqual([target]);

    for (const overrides of [{ ownerKey: "other" }, { expiresAt: 1 }]) {
      const wrong = {
        ...owner,
        experimental_humanActionContext: { ...owner.experimental_humanActionContext, ...overrides },
      };

      expect(await f.service.bindings(wrong)).toEqual([]);
      await expect(f.service.save(target, "draft-A", 0, "wrong owner", wrong)).rejects.toThrow();
    }

    const other = {
      ...owner,
      experimental_callerUser: { ...owner.experimental_callerUser, userId: "other" },
    };

    expect(await f.service.bindings(other)).toEqual([]);
    f.authority.resolve.mockImplementationOnce(async () => {
      context.experimental_humanActionContext.ownerKey = "other";

      return [target];
    });
    expect(await f.service.bindings(context)).toEqual([]);
    expect(f.service.views(target)[0]?.version).toBe(0);
  });

  it("serializes concurrent proposals through the durable draft commit", async () => {
    const f = fixture();
    let signalStart!: () => void;
    let resume!: () => void;

    const started = new Promise<void>((resolve) => {
      signalStart = resolve;
    });

    const waiting = new Promise<void>((resolve) => {
      resume = resolve;
    });

    f.receive.mockImplementationOnce(async () => {
      signalStart();
      await waiting;

      return { privateResponse: "Local response" };
    });
    const first = f.service.sync("relay");
    await started;
    const second = f.service.sync("refresh");
    expect(f.service.status(target)).toMatchObject({ state: "gap", cursor: null });
    expect(f.service.views(target)).toEqual([]);
    resume();
    await Promise.all([first, second]);
    expect(f.receive).toHaveBeenCalledTimes(1);
    expect(f.reopen().views(target)).toMatchObject([
      { draftId: "draft-A", transport: "both", body: "Local response" },
    ]);
  });

  it("parses host status and honors the later provider reset", () => {
    expect(
      personalResponse('HTTP/2.0 200 OK\r\nContent-Type: application/json\r\n\r\n{"data":{}}'),
    ).toEqual({ data: {} });
    const reset = Math.ceil(Date.now() / 1000) + 3600;
    expect(() =>
      personalResponse(
        `HTTP/2.0 403 Forbidden\r\nRetry-After: 30\r\nX-Ratelimit-Reset: ${reset}\r\n\r\n{}`,
      ),
    ).toThrow(expect.objectContaining({ retryAt: reset * 1000 }));
  });

  it("binds the reviewed REST account to the GraphQL viewer and excludes its own node", async () => {
    const f = fixture();
    f.binding.identity = { mode: "personal", viewerId: "9" };
    const viewer = Object.assign(f.data.viewer, { databaseId: 9 });
    expect(await readMentions(f.binding, f)).toHaveLength(1);
    viewer.id = f.comment.author.id;
    expect(await readMentions(f.binding, f)).toEqual([]);
    viewer.databaseId = 10;
    await expect(readMentions(f.binding, f)).rejects.toThrow("GitHub source changed");
  });

  it("validates the personal account even on a successful read and rejects a moved object", async () => {
    const f = fixture();
    f.binding.identity = { mode: "personal", viewerId: "owner" };
    await f.service.sync("refresh");
    expect(f.service.views(f.binding)).toHaveLength(1);
    f.data.viewer.id = "other";
    await f.service.sync("refresh");
    expect(f.service.views(f.binding)).toEqual([]);
    expect(f.events).not.toHaveBeenCalled();
    expect(f.app).not.toHaveBeenCalled();
  });

  it.each(["relay", "refresh"] as const)(
    "retains one canonical proposal after a crash, %s first",
    async (first) => {
      const f = fixture();
      f.receive.mockRejectedValueOnce(new Error("interrupted"));
      await f.service.sync(first);
      expect(f.service.status(target)).toMatchObject({ state: "gap", cursor: null });
      expect(f.service.views(target)).toEqual([]);
      const recovered = f.reopen();
      await recovered.sync(first === "relay" ? "refresh" : "relay");
      await recovered.sync(first);
      const [draft] = recovered.views(target);
      expect(draft).toMatchObject({
        draftId: "draft-A",
        state: "ready",
        anchor: "T1",
        sourceId: "C1",
        author: "mia",
        body: "The build failed in setup.",
      });
      expect(f.db.prepare("SELECT count(*) n FROM github_mention_draft").get()).toEqual({ n: 1 });
      expect(f.propose.mock.results.map((result) => result.value)).toContain("draft-B");
      expect(f.receive.mock.calls[0]).toEqual(f.receive.mock.calls[1]);
      expect(f.personal).not.toHaveBeenCalled();
      expect(f.reopen().views(target)).toEqual([draft]);
    },
  );

  it("does not commit filtered pages before reconciliation or repeat work after a quiet page", async () => {
    const f = fixture();
    f.wakes.events = [];
    f.thread.comments.pageInfo.hasNextPage = true;
    await f.service.sync("relay");
    expect(f.service.status(target)).toMatchObject({ state: "gap", cursor: null });
    expect(f.receive).not.toHaveBeenCalled();
    f.thread.comments.pageInfo.hasNextPage = false;
    await f.service.sync("relay");
    expect(f.service.status(target)).toMatchObject({ state: "current", cursor });
    const calls = f.app.mock.calls.length;
    f.wakes.reconcileRequired = false;
    await f.service.sync("relay");
    expect(f.app).toHaveBeenCalledTimes(calls);
    f.wakes.highWater = 4;
    f.wakes.nextCursor = 4;
    await f.service.sync("relay");
    expect(f.service.status(target).cursor?.after).toBe(4);
    f.wakes.streamId = "7:501:" + "f".repeat(32);
    f.wakes.reconcileRequired = true;
    f.wakes.highWater = f.wakes.nextCursor = 0;
    f.app.mockRejectedValueOnce(new Error("offline"));
    await f.service.sync("relay");
    expect(f.service.status(target)).toMatchObject({ state: "unavailable", cursor: { after: 4 } });
    await f.service.sync("relay");
    expect(f.service.status(target)).toMatchObject({ state: "current", cursor: { after: 0 } });
    expect(f.receive).toHaveBeenCalledTimes(1);
  });

  it("hands a run wake to the existing watch before advancing and never treats it as an address", async () => {
    const f = fixture();
    f.thread.comments.nodes = [];
    f.wakes.events = [
      {
        event: "workflow_run",
        repository: target.repository,
        repositoryId: 901,
        sequence: 1,
        workflowRunId: 71,
        runAttempt: 2,
      },
    ];
    f.authority.reconcileCheck.mockRejectedValueOnce(new Error("offline"));
    await f.service.sync("relay");
    expect(f.service.status(target).cursor).toBeNull();
    const next = f.reopen();
    await next.sync("relay");
    expect(f.authority.reconcileCheck.mock.calls[0]).toEqual(
      f.authority.reconcileCheck.mock.calls[1],
    );
    expect(f.authority.reconcileCheck).toHaveBeenCalledWith(
      target,
      expect.objectContaining({ workflowRunId: 71, runAttempt: 2 }),
    );
    expect(next.status(target).cursor).toEqual(cursor);
    expect(f.receive).not.toHaveBeenCalled();
  });

  it("keeps review requests, badge refreshes, archive and undo outside mention intake", async () => {
    const f = fixture();
    await f.service.sync("relay");
    f.wakes.reconcileRequired = false;

    for (const event of ["pull_request", "work_badge", "archive", "undo"]) {
      f.wakes.events = [
        {
          event,
          action: "review_requested",
          number: 5,
          repository: target.repository,
          sequence: ++f.wakes.highWater,
        },
      ];
      f.wakes.nextCursor = f.wakes.highWater;
      await f.service.sync("relay");
    }

    expect(f.app).toHaveBeenCalledTimes(1);
    expect(f.receive).toHaveBeenCalledTimes(1);
  });

  it("supersedes the current offer and withdraws a removed mention before saving", async () => {
    const f = fixture();
    await f.service.sync("refresh");
    const [first] = f.service.views(target);
    f.comment.updatedAt = "2026-01-02T03:04:06Z";
    f.comment.body = "@reviewer is it fixed?";
    await f.service.sync("relay");
    const [second] = f.service.views(target);
    expect(second.draftId).not.toBe(first.draftId);
    expect(second.conversation).toBe(first.conversation);
    expect(second.previousRevision).toBe(first.revision);
    await expect(f.service.save(target, first.draftId, 0, "obsolete", owner)).rejects.toThrow();
    f.comment.updatedAt = "2026-01-02T03:04:07Z";
    f.comment.body = "No reply needed";
    await expect(f.service.save(target, second.draftId, 0, "late", owner)).rejects.toThrow();
    expect(f.service.views(target)).toEqual([]);
    expect(f.db.prepare("SELECT state FROM github_mention_draft ORDER BY rowid").all()).toEqual([
      { state: "superseded" },
      { state: "withdrawn" },
    ]);
    f.comment.body = "@reviewer old";
    f.comment.updatedAt = time;
    await f.service.sync("refresh");
    expect(f.service.views(target)).toEqual([]);
  });

  it("holds ambiguous edits, preserves saved changes, and withdraws deleted comments", async () => {
    const f = fixture();
    await f.service.sync("refresh");
    await f.service.save(target, "draft-A", 0, "Private edits", owner);
    await expect(f.service.save(target, "draft-A", 0, "Lost update", owner)).rejects.toThrow();
    f.service = f.reopen();
    expect(f.service.views(target)[0]).toMatchObject({ body: "Private edits", state: "saved" });
    f.comment.body = "@reviewer new text, same clock";
    await f.service.sync("refresh");
    expect(f.service.status(target).state).toBe("gap");
    expect(f.service.views(target)).toEqual([]);
    f.comment.updatedAt = "2026-01-03T03:04:05Z";
    await f.service.sync("refresh");
    expect(f.receive).toHaveBeenCalledTimes(2);
    expect(f.service.views(target)[0].previousRevision).toBe(time);
    f.thread.comments.nodes = [];
    await f.service.sync("refresh");
    expect(f.service.views(target)).toEqual([]);
  });

  it("rejects a changed audience, grant or target across the handoff", async () => {
    const f = fixture();
    f.receive.mockImplementationOnce(async () => {
      f.authority.resolve.mockResolvedValue([{ ...target, audience: "another" }]);

      return { privateResponse: "private" };
    });
    await f.service.sync("relay");
    expect(f.service.views(target)).toEqual([]);
    expect(f.service.views({ ...target, audience: "another" })).toEqual([]);
    expect(f.service.status(target).cursor).toBeNull();
  });

  it("keeps personal refresh separate and observes provider backoff", async () => {
    const f = fixture();
    f.binding.identity = { mode: "personal", viewerId: "owner" };
    f.personal.mockRejectedValueOnce(
      Object.assign(new Error("rate limited"), { retryAt: Date.now() + 60000 }),
    );
    await f.service.sync("refresh");
    await f.service.sync("refresh");
    expect(f.personal).toHaveBeenCalledTimes(1);
    expect(f.app).not.toHaveBeenCalled();
    expect(f.events).not.toHaveBeenCalled();
    expect(f.service.status(f.binding).state).toBe("unavailable");
  });

  it.each(["bot", "other", "self", "resolved", "wrongRepo", "ambiguous"])(
    "ignores %s",
    async (bad) => {
      const f = fixture();

      if (bad === "bot") f.comment.author.__typename = "Bot";

      if (bad === "other") f.comment.author.id = "stranger";

      if (bad === "self") {
        f.binding.identity = { mode: "personal", viewerId: "human" };
        f.data.viewer.id = "human";
      }

      if (bad === "resolved") f.thread.isResolved = true;

      if (bad === "wrongRepo") f.data.repository.databaseId++;

      if (bad === "ambiguous")
        f.authority.resolve.mockResolvedValue([target, { ...target, assignmentId: "other" }]);
      await f.service.sync("refresh");
      expect(f.receive).not.toHaveBeenCalled();
    },
  );

  it("reads only submitted review text and current issue or PR conversation comments", async () => {
    const f = fixture();

    const response = {
      data: {
        ...f.data,
        repository: {
          ...f.data.repository,
          item: {
            ...f.item,
            comments: {
              ...f.item.comments,
              nodes: [
                { ...f.comment, url: "https://github.com/org/project/pull/5#issuecomment-1" },
              ],
            },
            reviews: {
              ...f.item.reviews,
              nodes: ["PENDING", "COMMENTED"].map((state) => ({
                ...f.comment,
                state,
                id: state,
                submittedAt: state === "PENDING" ? null : time,
                url: "https://github.com/org/project/pull/5#pullrequestreview-3",
              })),
            },
            reviewThreads: { ...f.item.reviewThreads, nodes: [] },
          },
        },
      },
    };

    const reader = async () => response;
    expect(
      (await readMentions(target, { app: reader, personal: f.personal })).map((row) => row.kind),
    ).toEqual(["comment", "review"]);
    response.data.repository.item.comments.nodes[0].url =
      "https://github.com/org/project/issues/5#issuecomment-1";
    expect(
      (await readMentions({ ...target, kind: "issue" }, { app: reader, personal: f.personal })).map(
        (row) => row.kind,
      ),
    ).toEqual(["comment"]);
  });

  it("rejects examples, quotes, code, ambiguous addresses and partial handles", () => {
    for (const text of [
      "> @reviewer",
      "    @reviewer",
      "`@reviewer`",
      "~~~\n@reviewer\n~~~",
      "@reviewer @other",
      "@reviewer-2",
      "me@reviewer",
      "<blockquote>@reviewer</blockquote>",
      "<!-- @reviewer -->",
      "\\@reviewer",
      "@reviewer/team",
    ]) {
      expect(addresses(text, "reviewer")).toBe(false);
    }

    expect(addresses("Hi @Reviewer, check this", "reviewer")).toBe(true);
  });
});
