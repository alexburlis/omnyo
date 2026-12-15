import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import { z } from "zod";
import {
  savedSnapshotRefSchema,
  snapshotSummarySchema,
  storedSnapshotSchema,
  type SnapshotPayload,
} from "../contract";
import plugin from "../server";

function startPlugin() {
  const host = createFakePluginHost({ pluginId: "self-improvement" });

  plugin(host.api);

  return host;
}

function makeSnapshot(overrides: Partial<SnapshotPayload> = {}): SnapshotPayload {
  const selection = overrides.selection ?? {
    tag: "div",
    role: "generic",
    name: "",
    context: ["Thread"],
    hooks: ["[data-testid]"],
    selector: "div > div",
    label: "",
    text: "",
    rect: { x: 654, y: 934, width: 804, height: 96 },
    pathname: "/projects/proj_1/threads/thr_1",
    threadId: "thr_1",
  };

  return {
    version: 1,
    capturedAt: overrides.capturedAt ?? "2026-12-10T10:30:00.000Z",
    capturedAtMs: overrides.capturedAtMs ?? 1796898600000,
    truncated: false,
    selection,
    meta: {
      url: {
        origin: "https://app.omnyo.link",
        pathname: selection.pathname,
        search: "",
        hash: "",
      },
      threadId: selection.threadId,
      viewport: { width: 1440, height: 900, devicePixelRatio: 2, scrollX: 0, scrollY: 0 },
      document: {
        title: "Omnyo",
        visibilityState: "visible",
        htmlClasses: "dark",
        htmlDataAttributes: {},
        bodyClasses: "",
        activeElement: null,
      },
      performance: { nowMs: 1234, domNodeCount: 512 },
    },
    element: {
      tag: selection.tag,
      id: "",
      className: "h-24 w-full rounded-2xl",
      role: selection.role,
      accessibleName: selection.name,
      attributes: { "data-testid": "route-loading-skeleton" },
      inlineStyle: "",
      box: {
        rect: {
          x: 654,
          y: 934,
          width: 804,
          height: 96,
          top: 934,
          right: 1458,
          bottom: 1030,
          left: 654,
        },
        clientWidth: 804,
        clientHeight: 96,
        offsetWidth: 804,
        offsetHeight: 96,
        scrollWidth: 804,
        scrollHeight: 96,
        scrollTop: 0,
        scrollLeft: 0,
        isScrollableX: false,
        isScrollableY: false,
      },
      computedStyle: { display: "block", height: "96px" },
      text: "",
    },
    ancestors: [],
    subtree: { siblings: [], children: [], totalDescendants: 0, truncated: false },
    react: { components: [{ name: "RouteLoadingSkeleton" }] },
    diagnostics: { scrollContainers: [], recentErrors: [], longTasks: [] },
    ...overrides,
  };
}

test("defaults read as null until saved, so the dialog opens with the composer's usual choices", async () => {
  const { harness } = startPlugin();

  try {
    assert.equal(await harness.callRpc("config"), null);
    assert.deepEqual(await harness.runCli(["config", "--json"]), {
      exitCode: 0,
      stdout: "null",
      stderr: "",
    });
  } finally {
    await harness.dispose();
  }
});

test("saved defaults are read back", async () => {
  const config = {
    environmentId: "env-1",
    providerId: "claude-code",
    model: "opus",
    reasoningLevel: "medium",
  };

  const { api, harness } = startPlugin();

  try {
    await api.storage.kv.set("config", config);
    assert.deepEqual(await harness.callRpc("config"), config);
  } finally {
    await harness.dispose();
  }
});

test("click-time snapshots round-trip through RPC and CLI including section filtering and list ordering", async () => {
  const { harness } = startPlugin();

  try {
    const older = savedSnapshotRefSchema.parse(
      await harness.callRpc(
        "saveSnapshot",
        makeSnapshot({ capturedAt: "2026-12-10T10:00:00.000Z", capturedAtMs: 1796896800000 }),
      ),
    );

    const newer = savedSnapshotRefSchema.parse(
      await harness.callRpc(
        "saveSnapshot",
        makeSnapshot({ capturedAt: "2026-12-10T10:05:00.000Z", capturedAtMs: 1796897100000 }),
      ),
    );

    assert.match(older.id, /^snap_[0-9a-f]{12}$/);
    assert.match(newer.id, /^snap_[0-9a-f]{12}$/);

    const stored = storedSnapshotSchema
      .nullable()
      .parse(await harness.callRpc("snapshot", { id: newer.id }));

    assert(stored);
    assert.equal(stored.id, newer.id);
    assert.equal(stored.element.attributes["data-testid"], "route-loading-skeleton");
    assert.deepEqual(stored.react.components, [{ name: "RouteLoadingSkeleton" }]);

    const summaries = z
      .array(snapshotSummarySchema)
      .parse(await harness.callRpc("snapshots", { limit: 10 }));

    assert.deepEqual(
      summaries.map((item) => item.id),
      [newer.id, older.id],
    );

    const cliFull = await harness.runCli(["snapshot", newer.id, "--json"]);
    assert.equal(cliFull.exitCode, 0);
    assert.equal(storedSnapshotSchema.parse(JSON.parse(cliFull.stdout)).id, newer.id);

    const cliSection = await harness.runCli(["snapshot", newer.id, "--section", "react", "--json"]);
    assert.equal(cliSection.exitCode, 0);
    assert.deepEqual(JSON.parse(cliSection.stdout), {
      id: newer.id,
      capturedAt: "2026-12-10T10:05:00.000Z",
      section: "react",
      data: { components: [{ name: "RouteLoadingSkeleton" }] },
    });

    const cliList = await harness.runCli(["snapshots", "--limit", "1", "--json"]);
    assert.equal(cliList.exitCode, 0);
    const listed = z.array(snapshotSummarySchema).parse(JSON.parse(cliList.stdout));
    assert.equal(listed.length, 1);
    assert.equal(listed[0]?.id, newer.id);

    const missing = await harness.runCli(["snapshot", "snap_doesnotexist"]);
    assert.equal(missing.exitCode, 1);
    assert.match(missing.stderr, /Snapshot not found/);

    const badSection = await harness.runCli(["snapshot", newer.id, "--section", "bogus"]);
    assert.equal(badSection.exitCode, 1);
    assert.match(badSection.stderr, /Invalid section/);
  } finally {
    await harness.dispose();
  }
});

test("snapshot storage prunes older entries beyond the retention cap", async () => {
  const { harness } = startPlugin();

  try {
    const ids: string[] = [];

    for (let index = 0; index < 55; index += 1) {
      const saved = savedSnapshotRefSchema.parse(
        await harness.callRpc(
          "saveSnapshot",
          makeSnapshot({
            capturedAt: new Date(1796896800000 + index * 1000).toISOString(),
            capturedAtMs: 1796896800000 + index * 1000,
          }),
        ),
      );

      ids.push(saved.id);
    }

    const listed = z
      .array(snapshotSummarySchema)
      .parse(await harness.callRpc("snapshots", { limit: 100 }));

    assert.equal(listed.length, 50);
    assert.equal(listed[0]?.id, ids[54]);
    assert.equal(await harness.callRpc("snapshot", { id: ids[0] ?? "" }), null);
  } finally {
    await harness.dispose();
  }
});

test("retrying a full batch keeps every original snapshot reference readable", async () => {
  const { harness } = startPlugin();

  try {
    const snapshots = Array.from({ length: 50 }, (_, index) =>
      makeSnapshot({ capturedAtMs: 1796896800000 + index }),
    );

    const save = async (item: SnapshotPayload) =>
      savedSnapshotRefSchema.parse(await harness.callRpc("saveSnapshot", item)).id;

    const ids = await Promise.all(snapshots.map(save));
    assert.deepEqual(await Promise.all(snapshots.map(save)), ids);

    for (const id of ids) assert(await harness.callRpc("snapshot", { id }));
  } finally {
    await harness.dispose();
  }
});
