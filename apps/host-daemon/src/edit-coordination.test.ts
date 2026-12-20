import { describe, expect, it } from "vitest";
import { encodeClientTurnRequestIdNumber, turnScope } from "@omnyo/domain";
import {
  makeWorkspaceStatus,
  makeWorkspaceWorkingTree,
} from "@omnyo/test-helpers";
import { EditCoordination } from "./edit-coordination.js";

const status = makeWorkspaceStatus({
  workingTree: makeWorkspaceWorkingTree({
    files: [{ path: "index.ts", status: "M", insertions: 1, deletions: 1 }],
  }),
});

const input = [{ type: "text", text: "continue", mentions: [] }] as const;

const request = encodeClientTurnRequestIdNumber({ value: 2 });

function fixture() {
  let now = 1;
  const edits = new EditCoordination(() => now);

  const event = (threadId: string) => ({
    threadId,
    providerThreadId: "provider",
    scope: turnScope(threadId),
  });

  function start(
    thread: string,
    root = "/repo",
    repository = "/repo/.git/objects",
    project = "p",
  ) {
    edits.register(thread, project, thread, root);
    edits.observe(thread, repository, {
      ...event(thread),
      type: "turn/started",
    });
  }

  function change(
    thread: string,
    after: string,
    line = 12,
    before = "original",
    file = "index.ts",
    failed = false,
  ) {
    edits.observe(thread, "/repo/.git/objects", {
      ...event(thread),
      type: "item/completed",
      item: {
        id: "item",
        type: "fileChange",
        status: failed ? "failed" : "completed",
        approvalStatus: null,
        changes: [
          {
            path: file,
            kind: "update",
            diff:
              "@@ -" +
              line +
              " +" +
              line +
              " @@\n-" +
              before +
              "\n+" +
              after +
              "\n",
          },
        ],
      },
    });
  }

  function accept(thread: string) {
    edits.observe(thread, "/repo/.git/objects", {
      ...event(thread),
      type: "turn/input/accepted",
      clientRequestId: request,
    });
    edits.observe(thread, "/repo/.git/objects", {
      ...event(thread),
      type: "turn/completed",
      status: "completed",
    });
  }

  const receive = (thread: string) =>
    edits.input(thread, request, [{ ...input[0], mentions: [] }]);

  const review = () => edits.review("a", "/repo", status).editReview;
  start("a");
  start("b");

  return {
    change,
    start,
    edits,
    event,
    receive,
    accept,
    review,
    expire: () => {
      now += 31 * 60_000;
    },
  };
}

describe("overlapping edits", () => {
  it("only sends on an existing input, retries until accepted and leaves a single review item if still unresolved", () => {
    const f = fixture();
    f.change("a", "version one", 12, "original", "/repo/index.ts");
    f.change("b", "version two");
    expect(f.review()).toBeUndefined();

    for (const thread of ["a", "b"]) {
      const first = f.receive(thread);
      expect(first).toMatchObject([
        input[0],
        { visibility: "agent-only", text: expect.stringContaining("index.ts") },
      ]);
      expect(JSON.stringify(first)).not.toContain("version one");
      expect(f.receive(thread)).toEqual(first);
      f.accept(thread);
      expect(f.receive(thread)).toEqual(input);
    }

    expect(f.review()?.shared).toMatchObject([{ path: "index.ts", line: 12 }]);
    f.start("b");
    f.change("b", "reconciled", 12, "version two");
    expect(f.review()).toBeUndefined();
  });

  it("ignores reads, repeats, non-overlap, failed or out-of-root writes and expired ownership", () => {
    const f = fixture();
    expect(f.receive("a")).toEqual(input);
    f.change("a", "new");
    f.change("b", "new");
    f.change("b", "different", 13);
    f.change("b", "failed", 12, "original", "index.ts", true);
    f.change("b", "outside", 12, "original", "../index.ts");
    expect(f.receive("b")).toEqual(input);
    f.expire();
    f.start("b");
    f.change("b", "another");
    expect(f.receive("b")).toEqual(input);
  });

  it("reviews an unresolved edit when both finish without another prompt", () => {
    const f = fixture();
    f.change("a", "first");
    f.change("b", "second");

    for (const id of ["a", "b"]) {
      expect(f.review()).toBeUndefined();
      f.edits.observe(id, null, {
        ...f.event(id),
        type: "turn/completed",
        status: "completed",
      });
    }

    expect(f.review()?.shared).toHaveLength(1);
  });

  it("forgets pending and received conflicts when either chat switches checkouts", () => {
    const f = fixture();
    f.change("a", "first");
    f.change("b", "second");
    f.start("a", "/linked");
    expect(f.receive("a")).toEqual(input);
    expect(f.receive("b")).toEqual(input);
    expect(f.review()?.shared ?? []).toEqual([]);
  });

  it("tracks the active parent across nested turns and compares multiline edits by line", () => {
    const f = fixture();
    f.edits.observe("a", null, {
      ...f.event("a"),
      type: "turn/completed",
      scope: turnScope("child"),
      status: "completed",
    });
    f.edits.observe("a", null, {
      ...f.event("a"),
      type: "item/completed",
      item: {
        type: "fileChange",
        id: "first",
        status: "completed",
        approvalStatus: null,
        changes: [
          {
            path: "index.ts",
            kind: "update",
            diff: "@@ -11,2 +11,2 @@\n-unchanged\n-original\n+unchanged\n+first\n",
          },
        ],
      },
    });
    f.change("b", "second");
    expect(f.receive("a")).toHaveLength(2);
    expect(f.receive("b")).toHaveLength(2);
  });

  it("keeps peer worktrees review-only and excludes unrelated workspaces", () => {
    const f = fixture();
    f.start("b", "/linked");
    f.start("c", "/clone", "/clone/.git/objects");
    f.start("d", "/private", "/repo/.git/objects", "p2");
    f.change("a", "one");
    f.change("b", "two");
    expect(f.receive("a")).toEqual(input);
    expect(f.receive("b")).toEqual(input);
    expect(f.review()).toEqual({
      environmentId: "a",
      peers: ["b"],
      shared: [],
    });
  });
});
