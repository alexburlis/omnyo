import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildTree,
  chatMarker,
  countReachable,
  groupProjects,
  inboxRoots,
  inboxSections,
  isStopping,
  rootAttention,
  rootsInProject,
  sectionProject,
  showsUnread,
} from "../lib/grouping.ts";
import { rowLine } from "../lib/feed.ts";
import { chat, work } from "./work-fixtures.ts";

const cases = [
  ["needs-you", "need"],
  ["failed", "failed"],
  ["working", "run"],
  ["blocked", "blk"],
  ["waiting", "que"],
  ["open", "idle"],
  ["external", "ext"],
  ["ready-to-archive", "done"],
] as const;

describe("shared work grouping", () => {
  it("starts Projects with Needs you above an expanded Working section", () => {
    const tree = buildTree([
      chat("open", "open"),
      chat("run", "working"),
      chat("need", "needs-you"),
    ]);

    const project = sectionProject(tree.roots);
    const inbox = inboxSections(tree);
    assert.deepEqual(
      project.map((section) => [section.label, section.folded, section.entries[0]?.node.thread.id]),
      [
        ["Needs you", false, "need"],
        ["Working", false, "run"],
        ["Chats", false, "open"],
      ],
    );
    assert.equal(inbox[0]?.label, "Running");
    assert.equal(inbox[0]?.folded, false);
    assert.equal(inbox[0]?.roots[0]?.thread.id, "run");
    assert.deepEqual(
      new Set(inbox.slice(1).map((section) => section.label)),
      new Set(["Needs you", "Open"]),
    );
  });

  for (const [label, state] of cases) {
    it(`renders ${label} identically in Inbox and Projects`, () => {
      const tree = buildTree([chat("one", label)]);
      assert.equal(tree.nodes.get("one")?.own, state);
      assert.equal(inboxSections(tree)[0]?.roots[0]?.own, state);
      assert.equal(sectionProject(tree.roots)[0]?.entries[0]?.node.own, state);
    });
  }

  it("orders open and finished chats inside Chats, puts external chats in folded Waiting, and keeps them apart in the Inbox", () => {
    const tree = buildTree([
      chat("done", "ready-to-archive", { createdAt: 1 }),
      chat("ext", "external", { createdAt: 2 }),
      chat("open", "open", { createdAt: 3 }),
      chat("wait", "waiting", { createdAt: 4 }),
    ]);

    assert.deepEqual(
      sectionProject(tree.roots).map((section) => [
        section.label,
        section.folded,
        section.entries.map((entry) => entry.node.thread.id),
      ]),
      [
        ["Chats", false, ["open", "done"]],
        ["Waiting", true, ["ext", "wait"]],
      ],
    );
    assert.deepEqual(
      inboxSections(tree).map((section) => [section.label, section.roots[0]?.thread.id]),
      [
        ["Waiting", "wait"],
        ["Open", "open"],
        ["External", "ext"],
        ["Ready to archive", "done"],
      ],
    );
  });

  it("uses the server label even when obsolete runtime indicators disagree", () => {
    const tree = buildTree([
      chat("one", "working", {
        status: "error",
        indicator: "open",
        hasPendingInteraction: true,
      }),
    ]);

    assert.equal(tree.nodes.get("one")?.own, "run");
  });

  it("marks a working root as stopping based on its own status", () => {
    const stopping = buildTree([chat("one", "working", { status: "stopping" })]).nodes.get("one");

    const active = buildTree([chat("root", "working", { status: "active" })]).nodes.get("root");

    const idle = buildTree([chat("one", "open", { status: "stopping" })]).nodes.get("one");

    assert.ok(stopping !== undefined && active !== undefined && idle !== undefined);
    assert.equal(isStopping(stopping.thread, stopping.state), true);
    assert.equal(isStopping(active.thread, active.state), false);
    assert.equal(isStopping(idle.thread, idle.state), false);
  });

  it("shows a speed only on its own active Working row and preserves unread results", () => {
    const active = { status: "active", experimental_serviceTier: "fast" } as const;

    assert.equal(chatMarker(active, true, false), "fast");
    assert.equal(
      chatMarker({ ...active, experimental_serviceTier: "ultrafast" }, true, false),
      "ultrafast",
    );
    assert.equal(chatMarker({ ...active, experimental_serviceTier: "default" }, true, false), null);
    assert.equal(chatMarker({ ...active, experimental_serviceTier: "other" }, true, false), null);
    assert.equal(chatMarker({ status: "active" }, true, false), null);
    assert.equal(chatMarker(undefined, true, false), null);
    assert.equal(chatMarker(active, false, false), null);
    assert.equal(chatMarker({ ...active, status: "idle" }, true, false), null);
    assert.equal(chatMarker({ ...active, status: "stopping" }, true, false), null);
    assert.equal(chatMarker({ ...active, status: "idle" }, false, true), "unread");
  });

  it("keeps an active chat in Working while its summary is missing", () => {
    for (const count of [0, 3]) {
      const thread = chat("one", "working", {
        status: "active",
        runtimeStatus: "active",
        activity: { experimental_subagents: count },
        isUnread: true,
        work: null,
      });

      const { roots } = buildTree([thread]);
      const [root] = roots;
      assert.ok(root);
      assert.equal(sectionProject(roots)[0]?.key, "run");
      assert.equal(root.state, "run");
      assert.equal(rootAttention(root).running, true);
      assert.equal(showsUnread(root), false);
    }
  });

  it("does not promote idle chats, disconnected hosts or chats with a server label", () => {
    const { roots } = buildTree([
      chat("idle", "open", { work: null, activity: { experimental_subagents: 3 } }),
      chat("offline", "open", { work: null, status: "active", runtimeStatus: "waiting-for-host" }),
      chat("question", "needs-you", { status: "active", runtimeStatus: "active" }),
      chat("open", "open", { status: "active", runtimeStatus: "active" }),
    ]);

    assert.deepEqual(
      sectionProject(roots).map(({ key, entries }) => [
        key,
        entries.map(({ node }) => node.thread.id),
      ]),
      [
        ["need", ["question"]],
        ["open", ["idle", "offline", "open"]],
      ],
    );
  });

  it("marks unread results in every state except Working without changing read state", () => {
    for (const [label, state] of cases) {
      const read = buildTree([chat("one", label)]).nodes.get("one");
      const unread = buildTree([chat("one", label, { isUnread: true })]).nodes.get("one");
      assert.ok(read && unread);
      assert.equal(read.own, state);
      assert.equal(unread.own, state);
      assert.equal(showsUnread(read), false);
      assert.equal(unread.thread.isUnread, true);
      assert.equal(showsUnread(unread), state !== "run");
      assert.equal(rootAttention(unread).unread, state !== "run");
    }
  });

  it("keeps work visible on the Shelf without inferring postponement", () => {
    const tree = buildTree([chat("one", "working", { shelvedAt: 50 })]);
    assert.equal(tree.roots.length, 0);
    assert.equal(tree.shelf[0]?.own, "run");
    assert.equal(tree.shelf[0]?.thread.work?.postponement, null);
  });

  it("preserves required input alongside advancing activity", () => {
    const summary = work("needs-you", {
      requiredInput: [{ id: "q", kind: "question", label: "Choose the release scope" }],
      activity: [
        {
          id: "job",
          kind: "plugin",
          phase: "running",
          label: "Release job running",
          actor: { kind: "agent", id: "producer", label: "Release job" },
        },
      ],
    });

    const [node] = buildTree([chat("one", "needs-you", { work: summary, isUnread: true })]).roots;
    assert.ok(node);
    assert.equal(node.own, "need");
    assert.equal(node.thread.work?.activity[0]?.id, "job");
    assert.equal(showsUnread(node), false);
    assert.equal(rootAttention(node).unread, false);
  });

  it("nests child chats and keeps root on its own work summary", () => {
    const tree = buildTree([
      chat("root", "open", { createdAt: 1, isUnread: true }),
      chat("older", "working", { parentThreadId: "root", createdAt: 2 }),
      chat("newer", "open", { parentThreadId: "root", createdAt: 3, isUnread: true }),
    ]);

    const [root] = tree.roots;
    assert.ok(root);
    assert.equal(root.state, "idle");
    assert.equal(showsUnread(root), true);
    assert.deepEqual(
      root.children.map((child) => child.thread.id),
      ["newer", "older"],
    );
    assert.equal(countReachable(tree.roots), 3);
  });

  it("hides child and grandchild input from the parent and project sections", () => {
    const tree = buildTree([
      chat("root"),
      chat("child", "needs-you", { parentThreadId: "root" }),
      chat("grandchild", "needs-you", { parentThreadId: "child" }),
    ]);

    assert.equal(tree.nodes.get("root")?.own, "idle");
    assert.equal(tree.nodes.get("root")?.state, "idle");
    assert.deepEqual(
      inboxRoots(tree).map((node) => node.thread.id),
      ["root"],
    );
    assert.deepEqual(
      inboxSections(tree).map((section) => [
        section.id,
        section.roots.map((node) => node.thread.id),
      ]),
      [["idle", ["root"]]],
    );
    assert.equal(tree.roots[0]?.children[0]?.thread.id, "child");
    assert.equal(tree.nodes.get("child")?.children[0]?.thread.id, "grandchild");
    assert.equal(countReachable(inboxRoots(tree)), 3);
  });

  it("uses the shared family priority while retaining every child's evidence", () => {
    const running = work("working", {
      activity: [
        {
          id: "job",
          kind: "plugin",
          phase: "running",
          label: "Release job running",
          actor: { kind: "agent", id: "producer", label: "Release job" },
        },
      ],
    });

    const failed = work("blocked", {
      failures: [{ code: "job-failed", text: "The earlier job failed", sourceId: "earlier" }],
    });

    const tree = buildTree([
      chat("root", "ready-to-archive"),
      chat("failed", "blocked", { parentThreadId: "root", work: failed }),
      chat("running", "working", { parentThreadId: "root", work: running }),
    ]);

    assert.equal(tree.nodes.get("root")?.own, "done");
    assert.equal(tree.nodes.get("root")?.state, "done");
    assert.equal(tree.nodes.has("failed"), true);
    assert.equal(tree.nodes.has("running"), true);
  });

  it("keeps the project section independent of nested agent-spawned children", () => {
    const tree = buildTree([
      chat("root", "ready-to-archive"),
      chat("child", "open", { parentThreadId: "root" }),
    ]);

    assert.equal(tree.nodes.get("root")?.own, "done");
    assert.equal(tree.nodes.get("root")?.state, "done");
    assert.equal(tree.nodes.has("child"), true);
    assert.equal(sectionProject(tree.roots)[0]?.key, "open");
  });

  it("nests children without changing parent attention or exposing lifecycle-only threads", () => {
    const tree = buildTree([
      chat("root", "open", { isUnread: true }),
      chat("child", "needs-you", { parentThreadId: "root" }),
      chat("owned", "working", { lifecycleOwnerThreadId: "missing", isUnread: true }),
    ]);

    const root = tree.nodes.get("root");

    assert.ok(root);
    assert.equal(tree.nodes.has("child"), true);
    assert.equal(tree.nodes.has("owned"), false);
    assert.equal(root.state, "idle");
    assert.deepEqual(rootAttention(root), {
      state: "idle",
      unread: true,
      running: false,
      asking: false,
      reason: root.thread.work?.primary.reason.text ?? null,
    });
    assert.equal(sectionProject(tree.roots)[0]?.key, "open");
  });

  it("keeps hidden, archived, and unreachable threads out of the tree", () => {
    const tree = buildTree([
      chat("hidden", "working", { isHidden: true }),
      chat("archived", "blocked", { isArchived: true }),
      chat("orphan", "open", { parentThreadId: "archived" }),
      chat("cycle-a", "open", { parentThreadId: "cycle-b" }),
      chat("cycle-b", "working", { parentThreadId: "cycle-a" }),
    ]);

    assert.equal(tree.nodes.size, 0);
    assert.equal(countReachable(tree.roots), 0);
  });

  it("nests cross-project children only under visible owners", () => {
    const tree = buildTree([
      chat("missing-owner-child", "failed", { parentThreadId: "missing", projectId: "b" }),
      chat("hidden", "open", { isHidden: true }),
      chat("hidden-owner-child", "blocked", { parentThreadId: "hidden", projectId: "b" }),
      chat("archived", "open", { isArchived: true }),
      chat("archived-owner-child", "failed", { parentThreadId: "archived", projectId: "b" }),
      chat("owner", "working", { projectId: "a" }),
      chat("cross-project-child", "failed", { parentThreadId: "owner", projectId: "b" }),
      chat("independent", "failed", { projectId: "b" }),
    ]);

    const sections = sectionProject(rootsInProject(tree.roots, "b"));
    assert.deepEqual(
      sections
        .find((section) => section.key === "failed")
        ?.entries.map(({ node }) => node.thread.id),
      ["independent"],
    );
    assert.equal(
      sections.find((section) => section.key === "open"),
      undefined,
    );
    assert.deepEqual(
      inboxSections(tree)
        .find((section) => section.id === "failed")
        ?.roots.map((node) => node.thread.id),
      ["independent"],
    );
    assert.equal(tree.nodes.get("missing-owner-child"), undefined);
    assert.equal(tree.nodes.get("hidden-owner-child"), undefined);
    assert.equal(tree.nodes.get("archived-owner-child"), undefined);
    assert.equal(tree.nodes.get("owner")?.children[0]?.thread.id, "cross-project-child");
    assert.equal(tree.nodes.get("owner")?.state, "run");
  });

  it("hides lifecycle-owned chats without a sidebar parent", () => {
    const tree = buildTree([
      chat("lifecycle-owned", "failed", { lifecycleOwnerThreadId: "parent" }),
      chat("independent", "failed"),
    ]);

    assert.deepEqual(
      sectionProject(tree.roots)
        .find((section) => section.key === "failed")
        ?.entries.map(({ node }) => node.thread.id),
      ["independent"],
    );
    assert.equal(tree.nodes.get("lifecycle-owned"), undefined);
  });

  it("orders projects by activity including shelves and keeps every node in input shelf order", () => {
    const tree = buildTree([
      chat("active", "open", { projectId: "b", createdAt: 1 }),
      chat("other", "open", { projectId: "c", createdAt: 2 }),
      chat("later", "open", { projectId: "b", createdAt: 1, shelvedAt: 2, lastMessageAt: 3 }),
      chat("only", "open", { projectId: "a", createdAt: 3, shelvedAt: 3 }),
      chat("earlier", "open", { projectId: "b", createdAt: 1, shelvedAt: 1 }),
    ]);

    const active = tree.nodes.get("active");
    const earlier = tree.nodes.get("earlier");
    const later = tree.nodes.get("later");
    assert.ok(active && earlier && later);

    const groups = groupProjects({
      ...tree,
      roots: [...tree.roots, active],
      shelf: [earlier, ...tree.shelf],
    });

    assert.deepEqual(
      groups.map((group) => group.projectId),
      ["a", "b", "c"],
    );
    assert.deepEqual(groups[0].sections, []);
    assert.equal(groups[0].shelf?.entries[0].node, tree.nodes.get("only"));
    assert.equal(groups[2].shelf, null);

    const entries = groups[1].sections[0].entries;
    const shelf = groups[1].shelf?.entries;
    assert.equal(entries.length, 2);
    assert.equal(entries[0].node, active);
    assert.equal(entries[1].node, active);
    assert.equal(shelf?.length, 3);
    assert.equal(shelf?.[0].node, earlier);
    assert.equal(shelf?.[1].node, later);
    assert.equal(shelf?.[2].node, earlier);
  });

  it("retains project grouping and pinning without duplicating cross-project children", () => {
    const tree = buildTree([
      chat("root", "working", { projectId: "a" }),
      chat("child", "blocked", { parentThreadId: "root", projectId: "b" }),
      chat("pinned", "open", { projectId: "b", isPinned: true }),
    ]);

    assert.equal(groupProjects(tree).length, 2);
    assert.deepEqual(
      rootsInProject(tree.roots, "b").map((node) => node.thread.id),
      ["pinned"],
    );
    assert.equal(
      sectionProject(tree.roots).find((section) => section.key === "pinned")?.entries[0]?.node
        .thread.id,
      "pinned",
    );
  });
});

it("keeps a running chat with only an optional text box out of Needs you", () => {
  const summary = work("working", {
    optionalInput: [{ id: "q", kind: "question", label: "Any notes?", textOnly: true }],
  });

  const tree = buildTree([chat("one", "working", { work: summary })]);
  const root = tree.roots[0];
  assert.ok(root);
  assert.equal(rootAttention(root).state, "run");
  assert.equal(rootAttention(root).asking, false);
  assert.equal(rootAttention(root).reason, "Any notes?");
});

it("keeps an optional question on a failed chat out of Needs you", () => {
  const summary = work("failed", {
    optionalInput: [{ id: "q", kind: "question", label: "Optional choice" }],
  });

  const { roots } = buildTree([chat("one", "failed", { work: summary })]);
  assert.equal(sectionProject(roots)[0]?.key, "failed");
});

it("keeps questions in Needs you and failures in Failed", () => {
  const tree = buildTree([chat("failed", "failed"), chat("question", "needs-you")]);
  assert.deepEqual(
    sectionProject(tree.roots).map((section) => [
      section.label,
      section.entries.map((entry) => entry.node.thread.id),
    ]),
    [
      ["Needs you", ["question"]],
      ["Failed", ["failed"]],
    ],
  );
});

it("nests a blocked child and leaves its parent waiting", () => {
  const tree = buildTree([
    chat("root", "waiting"),
    chat("child", "blocked", { parentThreadId: "root" }),
  ]);

  assert.equal(tree.roots[0]?.state, "que");
  assert.equal(tree.nodes.get("child")?.parentId, "root");
});

it("moves only a running chat's optional choice into Needs you, leaving family state alone", () => {
  const expected = [
    ["open", "idle", "idle", "open", false, false],
    ["working", "run", "need", "need", true, true],
    ["failed", "failed", "failed", "failed", false, false],
    ["needs-you", "need", "need", "need", false, false],
  ] as const;

  for (const [label, family, state, section, running, asking] of expected) {
    const summary = work(label, {
      optionalInput: [{ id: "optional", kind: "question", label: "Optional choice" }],
      requiredInput:
        label === "needs-you"
          ? [{ id: "required", kind: "question", label: "Required choice" }]
          : [],
    });

    const tree = buildTree([chat("one", label, { work: summary })]);
    const root = tree.roots[0];
    assert.ok(root);
    assert.equal(root.state, family, label);
    assert.equal(rootAttention(root).state, state, label);
    assert.equal(rootAttention(root).running, running, label);
    assert.equal(rootAttention(root).asking, asking, label);
    assert.equal(
      rootAttention(root).reason,
      label === "failed" || label === "needs-you" ? `Recorded ${label} reason` : "Optional choice",
      label,
    );
    assert.equal(sectionProject(tree.roots)[0]?.key, section, label);
    assert.equal(root.thread.work?.optionalInput[0]?.id, "optional");
  }
});

const runningTurnActivity = [
  {
    id: "turn:1",
    kind: "turn" as const,
    phase: "running" as const,
    label: "The agent is working.",
    actor: { kind: "agent" as const, id: null, label: "Agent" },
  },
];

it("keeps all Needs you chats sorted newest to oldest without hoisting older asking chats", () => {
  const question = (id: string) => [{ id, kind: "question" as const, label: `Question ${id}` }];

  const tree = buildTree([
    chat("idle-need", "needs-you", {
      createdAt: 3_000_000,
      work: work("needs-you", { requiredInput: question("idle") }),
    }),
    chat("asks-optional", "working", {
      createdAt: 1_000_000,
      work: work("working", { activity: runningTurnActivity, optionalInput: question("optional") }),
    }),
    chat("asks-required", "needs-you", {
      createdAt: 2_000_000,
      work: work("needs-you", {
        activity: runningTurnActivity,
        requiredInput: question("required"),
      }),
    }),
    chat("plain-run", "working", { work: work("working", { activity: runningTurnActivity }) }),
    chat("pinned-asks", "working", {
      isPinned: true,
      work: work("working", { activity: runningTurnActivity, optionalInput: question("pinned") }),
    }),
  ]);

  const sections = sectionProject(tree.roots);

  assert.deepEqual(
    sections.map((section) => [section.key, section.entries.map(({ node }) => node.thread.id)]),
    [
      ["need", ["idle-need", "asks-required", "asks-optional"]],
      ["run", ["plain-run"]],
      ["pinned", ["pinned-asks"]],
    ],
  );
  assert.deepEqual(
    ["idle-need", "asks-required", "asks-optional", "plain-run", "pinned-asks"].map(
      (id) => rootAttention(tree.nodes.get(id)!).asking,
    ),
    [false, true, true, false, true],
  );
});

it("keeps a sub-chat's question off the parent row", () => {
  const tree = buildTree([
    chat("root", "working", { work: work("working", { activity: runningTurnActivity }) }),
    chat("child", "working", {
      parentThreadId: "root",
      work: work("working", {
        activity: runningTurnActivity,
        optionalInput: [{ id: "optional", kind: "question", label: "Optional choice" }],
      }),
    }),
  ]);

  const root = tree.nodes.get("root");
  assert.ok(root);
  assert.equal(rowLine(root).verb, "Working");
  assert.doesNotMatch(rowLine(root).reason ?? "", /Optional choice/u);
  assert.equal(rootAttention(root).asking, false);
  assert.equal(tree.nodes.get("child")?.parentId, "root");
  assert.equal(sectionProject(tree.roots)[0]?.key, "run");
});

it("keeps required and failed family state ahead of optional siblings", () => {
  for (const label of ["needs-you", "failed"] as const) {
    const tree = buildTree([
      chat("root", label),
      chat("optional", "open", {
        parentThreadId: "root",
        work: work("open", {
          optionalInput: [{ id: "optional", kind: "question", label: "Optional choice" }],
        }),
      }),
      chat("running", "working", { parentThreadId: "root" }),
    ]);

    assert.equal(tree.roots[0]?.state, label === "needs-you" ? "need" : "failed");
  }
});

it("orders Working by creation time while other sections and projects keep activity order", () => {
  const tree = buildTree([
    chat("run-newer-created", "working", {
      projectId: "proj_b",
      createdAt: 500,
      latestAttentionAt: 500,
    }),
    chat("run-middle", "working", {
      projectId: "proj_a",
      createdAt: 350,
      latestAttentionAt: 850,
    }),
    chat("run-resumed-older", "working", {
      projectId: "proj_a",
      createdAt: 100,
      latestAttentionAt: 100,
      lastMessageAt: 900,
    }),
    chat("need-older-created-active", "needs-you", {
      projectId: "proj_a",
      createdAt: 200,
      latestAttentionAt: 800,
    }),
    chat("need-newer-created", "needs-you", {
      projectId: "proj_a",
      createdAt: 400,
      latestAttentionAt: 400,
    }),
    chat("open-resumed", "open", {
      projectId: "proj_a",
      createdAt: 50,
      latestAttentionAt: 50,
      lastMessageAt: 750,
    }),
    chat("open-fresh", "open", {
      projectId: "proj_a",
      createdAt: 300,
      latestAttentionAt: 300,
    }),
    chat("child-resumed", "open", {
      projectId: "proj_a",
      parentThreadId: "open-resumed",
      createdAt: 60,
      latestAttentionAt: 60,
      lastMessageAt: 950,
    }),
    chat("child-newer", "open", {
      projectId: "proj_a",
      parentThreadId: "open-resumed",
      createdAt: 500,
      latestAttentionAt: 500,
    }),
  ]);

  const projects = groupProjects(tree);
  assert.deepEqual(
    projects.map((p) => p.projectId),
    ["proj_a", "proj_b"],
  );

  const projASections = projects[0]?.sections ?? [];
  assert.deepEqual(
    projASections.map((s) => [s.key, s.entries.map((e) => e.node.thread.id)]),
    [
      ["need", ["need-older-created-active", "need-newer-created"]],
      ["run", ["run-middle", "run-resumed-older"]],
      ["open", ["open-resumed", "open-fresh"]],
    ],
  );

  assert.deepEqual(
    tree.nodes.get("open-resumed")?.children.map((child) => child.thread.id),
    ["child-resumed", "child-newer"],
  );

  assert.deepEqual(
    inboxSections(tree).map((s) => [s.id, s.roots.map((r) => r.thread.id)]),
    [
      ["run", ["run-newer-created", "run-middle", "run-resumed-older"]],
      ["need", ["need-older-created-active", "need-newer-created"]],
      ["idle", ["open-resumed", "open-fresh"]],
    ],
  );
});
