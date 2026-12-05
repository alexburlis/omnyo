// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderSlot, type PluginRpcTestHandlers } from "@omnyo/plugin-sdk/testing/app";
import { CompactViewportOverrideProvider } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import type { Board, CanvasNode } from "../contract.ts";
import type { CanvasRpcContract } from "../contract.ts";
import type { CanvasAccessResult } from "../access-contract.ts";
import { itemRealtimeChannel, type CanvasItem } from "../lib/item-contract.ts";
import { CanvasAccessProvider } from "../components/access-data.ts";
import { NodeInspector } from "../components/node-inspector.tsx";
import { NodeCard } from "../components/node.tsx";
import { ItemShareButton, StandaloneItemsPanel } from "../components/item-share.tsx";
import { team } from "./caller.ts";

const itemId = "ci_00000000-0000-4000-8000-000000000001";

const commentItemId = "ci_00000000-0000-4000-8000-000000000002";

const editItemId = "ci_00000000-0000-4000-8000-000000000003";

const versionOne = "a".repeat(64);

const versionTwo = "b".repeat(64);

const noteNode: CanvasNode = {
  id: "node-alpha",
  kind: "note",
  order: 1,
  section: "Work",
  title: "Launch brief",
  body: "Coordinate rollout notes.",
  tone: "neutral",
  pinned: false,
  wide: false,
  href: null,
  language: null,
  html: null,
  options: [],
  recommended: null,
  progress: null,
  state: null,
  assetId: null,
  position: null,
  createdRevision: 1,
  updatedRevision: 1,
  updatedAt: 1000,
  width: null,
};

const board: Board = {
  threadId: "sec_board-alpha",
  revision: 1,
  seenRevision: 1,
  sections: [],
  nodes: [noteNode],
  edges: [],
};

const originalHasPointerCapture = Element.prototype.hasPointerCapture;

const originalScrollIntoView = Element.prototype.scrollIntoView;

beforeEach(() => {
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ workspaceName: "Northwind Studio", members: team })),
  );
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
});

afterEach(() => {
  cleanup();
  Element.prototype.hasPointerCapture = originalHasPointerCapture;
  Element.prototype.scrollIntoView = originalScrollIntoView;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function makeItem(overrides: Partial<CanvasItem> & { itemId: string }): CanvasItem {
  return {
    level: "view",
    version: versionOne,
    node: {
      kind: "note",
      title: "Launch brief",
      body: "Coordinate rollout notes.",
      tone: "neutral",
      href: null,
      language: null,
      html: null,
      options: [],
      recommended: null,
      progress: null,
      state: null,
      assetId: null,
    },
    comments: [],
    ...overrides,
    itemId: overrides.itemId,
  };
}

function makeAccess(level: "owner" | "edit" | "view"): CanvasAccessResult {
  return {
    projectId: "p-item-ui",
    ownerUserId: "local-owner",
    ownerName: "Riley Chen",
    visibility: "people",
    teamLevel: "edit",
    people: [],
    peopleCount: 2,
    level,
    roster: level === "owner" ? team : null,
  };
}

function selectOption(triggerLabel: string | RegExp, optionText: string) {
  fireEvent.click(screen.getByRole("combobox", { name: triggerLabel }));
  const listbox = screen.getByRole("listbox");
  fireEvent.click(within(listbox).getByText(optionText));
}

it("lets owner open Share item on a selected node, add, update, and remove teammates", async () => {
  let members: Array<{ userId: string; level: "view" | "comment" | "edit" }> = [];

  type Contract = Pick<CanvasRpcContract, "item.access.get" | "item.access.set">;

  const rpc: PluginRpcTestHandlers<Contract> = {
    "item.access.get": () => ({ itemId, members }),
    "item.access.set": (input) => {
      members = input.members;

      return { itemId, members };
    },
  };

  function InspectorHarness() {
    return (
      <CompactViewportOverrideProvider isCompactViewport={false}>
        <NodeInspector
          node={noteNode}
          board={board}
          sources={[]}
          busy={false}
          actions={{
            readHistory: async () => {
              throw new Error("Unused");
            },
            loadHistory: async () => {},
            refreshHistory: async () => {},
            inspect: async () => ({
              node: noteNode,
              boardRevision: 1,
              fieldVersions: { title: 1, body: 1 },
            }),
            edit: async () => {},
            verify: async () => ({ nodeId: noteNode.id, current: true, issues: [], report: null }),
            undo: async () => {},
            redo: async () => {},
            duplicate: async () => {},
            compose: async () => {},
            move: async () => {},
            reference: () => {},
            pin: async () => {},
            hide: async () => {},
            resetPosition: async () => {},
            saveSource: async () => {},
            refreshSource: async () => {},
            pauseSource: async () => {},
            pushDataset: async () => {},
            addModule: async () => {},
          }}
        />
      </CompactViewportOverrideProvider>
    );
  }

  const view = renderSlot<Record<string, never>, Contract>(
    { component: InspectorHarness },
    {},
    { pluginId: "canvas", rpc },
  );

  const shareBtn = await view.findByRole("button", { name: "Share item" });
  expect(view.rpcCalls.filter((c) => c.method === "item.access.get")).toHaveLength(0);

  fireEvent.click(shareBtn);
  const dialog = await screen.findByRole("dialog");
  await within(dialog).findByText("Only you can see this item.");
  expect(view.rpcCalls.filter((c) => c.method === "item.access.get")).toHaveLength(1);

  selectOption("Permission level", "Can comment");
  fireEvent.click(within(dialog).getByRole("button", { name: "Add" }));

  await within(dialog).findByText("Priya Shah");
  expect(view.rpcCalls.find((c) => c.method === "item.access.set")?.input).toEqual({
    itemId,
    members: [{ userId: "u_priya", level: "comment" }],
  });

  selectOption("Permission for Priya Shah", "Can edit");
  await waitFor(() =>
    expect(view.rpcCalls.filter((c) => c.method === "item.access.set")).toHaveLength(2),
  );
  expect(members).toEqual([{ userId: "u_priya", level: "edit" }]);

  fireEvent.click(within(dialog).getByRole("button", { name: "Remove Priya Shah" }));
  await within(dialog).findByText("Only you can see this item.");
  expect(members).toEqual([]);
});

it("rolls back optimistic share changes on definite errors and surfaces Checking status on timeout reconciliation", async () => {
  let members: Array<{ userId: string; level: "view" | "comment" | "edit" }> = [
    { userId: "u_priya", level: "view" },
  ];

  let setMode: "fail-definite" | "timeout-reconcile" = "fail-definite";

  interface PendingReconcile {
    resolve: ((val: { itemId: string; members: typeof members }) => void) | null;
  }

  const pendingReconcile: PendingReconcile = { resolve: null };

  type Contract = Pick<CanvasRpcContract, "item.access.get" | "item.access.set">;

  const rpc: PluginRpcTestHandlers<Contract> = {
    "item.access.get": () => {
      if (setMode === "timeout-reconcile" && pendingReconcile.resolve === null) {
        return new Promise((resolve) => {
          pendingReconcile.resolve = resolve;
        });
      }

      return { itemId, members };
    },
    "item.access.set": () => {
      if (setMode === "fail-definite") {
        throw new Error("Only the canvas owner can share items");
      }

      throw new Error("Request timed out");
    },
  };

  function Harness() {
    return (
      <CompactViewportOverrideProvider isCompactViewport={false}>
        <ItemShareButton
          boardThreadId="sec_board-alpha"
          nodeId="node-alpha"
          nodeTitle="Launch brief"
        />
      </CompactViewportOverrideProvider>
    );
  }

  renderSlot<Record<string, never>, Contract>(
    { component: Harness },
    {},
    { pluginId: "canvas", rpc },
  );

  fireEvent.click(screen.getByRole("button", { name: "Share item" }));
  const dialog = await screen.findByRole("dialog");
  await within(dialog).findByText("Priya Shah");

  fireEvent.click(within(dialog).getByRole("button", { name: "Remove Priya Shah" }));
  const alert = await within(dialog).findByRole("alert");
  expect(alert.textContent).toContain("Only the canvas owner can share items");
  expect(within(dialog).getByText("Priya Shah")).toBeTruthy();
  expect(within(dialog).getByRole("combobox", { name: "Permission for Priya Shah" })).toBeTruthy();

  setMode = "timeout-reconcile";
  fireEvent.click(within(dialog).getByRole("button", { name: "Remove Priya Shah" }));
  const statusBanner = await within(dialog).findByRole("status");
  expect(statusBanner.textContent).toContain("Checking status");

  if (!pendingReconcile.resolve) throw new Error("Expected reconciliation get call");
  members = [];
  pendingReconcile.resolve({ itemId, members: [] });

  await within(dialog).findByText("Only you can see this item.");
  expect(within(dialog).queryByRole("status")).toBeNull();
});

it("shows Share item in selected NodeCard toolbar for owner and hides it for non-owners", async () => {
  type Contract = Pick<CanvasRpcContract, "access.get" | "item.access.get" | "item.access.set">;

  function BoardAccessHarness({ accessLevel }: { accessLevel: "owner" | "edit" | "view" }) {
    const rpc: PluginRpcTestHandlers<Contract> = {
      "access.get": () => makeAccess(accessLevel),
      "item.access.get": () => ({ itemId, members: [] }),
      "item.access.set": (input) => ({ itemId, members: input.members }),
    };

    const view = renderSlot<Record<string, never>, Contract>(
      {
        component: () => (
          <CompactViewportOverrideProvider isCompactViewport={false}>
            <CanvasAccessProvider projectId="p-item-ui">
              <NodeCard
                threadId="sec_board-alpha"
                node={noteNode}
                change={null}
                selected
                workspace={{ environmentId: null, hostId: null }}
                actions={{ choose: async () => {} }}
                onSelect={() => {}}
              />
            </CanvasAccessProvider>
          </CompactViewportOverrideProvider>
        ),
      },
      {},
      { pluginId: "canvas", rpc },
    );

    return view;
  }

  const ownerView = BoardAccessHarness({ accessLevel: "owner" });
  expect(await ownerView.findByRole("button", { name: "Share item" })).toBeTruthy();
  cleanup();

  const editorView = BoardAccessHarness({ accessLevel: "edit" });
  await editorView.findByText("Launch brief");
  expect(editorView.queryByRole("button", { name: "Share item" })).toBeNull();
  cleanup();

  const viewerView = BoardAccessHarness({ accessLevel: "view" });
  await viewerView.findByText("Launch brief");
  expect(viewerView.queryByRole("button", { name: "Share item" })).toBeNull();
});

it("renders standalone recipient item views with level gating, live revocation, and zero board chrome", async () => {
  let currentEditItem = makeItem({
    itemId: editItemId,
    level: "edit",
    node: {
      kind: "note",
      title: "Editable spec",
      body: "Initial body copy.",
      tone: "info",
      href: null,
      language: null,
      html: null,
      options: [],
      recommended: null,
      progress: null,
      state: null,
      assetId: null,
    },
  });

  const viewItem = makeItem({
    itemId,
    level: "view",
    node: {
      kind: "note",
      title: "Read-only summary",
      body: "Visible only.",
      tone: "neutral",
      href: null,
      language: null,
      html: null,
      options: [],
      recommended: null,
      progress: null,
      state: null,
      assetId: null,
    },
  });

  const commentItem = makeItem({
    itemId: commentItemId,
    level: "comment",
    node: {
      kind: "note",
      title: "Feedback item",
      body: "Leave feedback below.",
      tone: "positive",
      href: null,
      language: null,
      html: null,
      options: [],
      recommended: null,
      progress: null,
      state: null,
      assetId: null,
    },
  });

  const byId = new Map<string, CanvasItem>([
    [itemId, viewItem],
    [commentItemId, commentItem],
    [editItemId, currentEditItem],
  ]);

  let editShouldFail = false;

  type Contract = Pick<CanvasRpcContract, "item.list" | "item.get" | "item.edit" | "item.comment">;

  const rpc: PluginRpcTestHandlers<Contract> = {
    "item.list": () => Array.from(byId.values()),
    "item.get": ({ itemId: target }) => {
      const found = byId.get(target);

      if (!found) throw new Error("Item not found");

      return found;
    },
    "item.comment": ({ itemId: target, body }) => {
      const found = byId.get(target);

      if (!found || found.level === "view") throw new Error("Cannot comment");

      const updated: CanvasItem = {
        ...found,
        comments: [
          ...found.comments,
          { id: `c_${found.comments.length + 1}`, userId: "u_priya", body, createdAt: 10 },
        ],
      };

      byId.set(target, updated);

      return updated;
    },
    "item.edit": ({ itemId: target, expectedVersion, fields }) => {
      if (editShouldFail) throw new Error("Version conflict");
      const found = byId.get(target);

      if (!found || found.level !== "edit") throw new Error("Cannot edit");

      if (found.version !== expectedVersion) throw new Error("Version conflict");

      currentEditItem = {
        ...found,
        version: versionTwo,
        node: {
          ...found.node,
          title: fields.title ?? found.node.title,
          body: fields.body ?? found.node.body,
        },
      };
      byId.set(target, currentEditItem);

      return currentEditItem;
    },
  };

  const view = renderSlot<Record<string, never>, Contract>(
    { component: StandaloneItemsPanel },
    {},
    { pluginId: "canvas", rpc },
  );

  const list = await view.findByRole("list", { name: "Shared items list" });
  expect(within(list).getByText("Read-only summary")).toBeTruthy();
  expect(within(list).getByText("Feedback item")).toBeTruthy();
  expect(within(list).getByText("Editable spec")).toBeTruthy();

  expect(view.queryByRole("button", { name: /Share board/i })).toBeNull();
  expect(view.queryByRole("button", { name: "Sources" })).toBeNull();
  expect(view.queryByRole("button", { name: "Add to project canvas" })).toBeNull();
  expect(view.queryByRole("button", { name: "Undo" })).toBeNull();

  fireEvent.click(within(list).getByText("Read-only summary"));
  await view.findByText("Visible only.");
  expect(view.queryByRole("button", { name: "Edit item" })).toBeNull();
  expect(view.queryByRole("textbox", { name: "Add comment" })).toBeNull();

  fireEvent.click(view.getByRole("button", { name: "Shared items" }));
  await view.findByRole("list", { name: "Shared items list" });
  fireEvent.click(view.getByText("Feedback item"));
  await view.findByText("Leave feedback below.");
  expect(view.queryByRole("button", { name: "Edit item" })).toBeNull();

  fireEvent.change(view.getByRole("textbox", { name: "Add comment" }), {
    target: { value: "Looks ready!" },
  });
  fireEvent.click(view.getByRole("button", { name: "Post comment" }));
  await view.findByText("Looks ready!");

  fireEvent.click(view.getByRole("button", { name: "Shared items" }));
  await view.findByRole("list", { name: "Shared items list" });
  fireEvent.click(view.getByText("Editable spec"));
  await view.findByText("Initial body copy.");

  fireEvent.click(view.getByRole("button", { name: "Edit item" }));
  fireEvent.change(view.getByLabelText("Title"), { target: { value: "Conflicted title" } });
  editShouldFail = true;
  fireEvent.click(view.getByRole("button", { name: "Save changes" }));
  const conflictAlert = await view.findByRole("alert");
  expect(conflictAlert.textContent).toContain("Version conflict");
  expect(view.getByLabelText("Title")).toHaveProperty("value", "Editable spec");

  editShouldFail = false;
  fireEvent.change(view.getByLabelText("Title"), { target: { value: "Updated spec" } });
  fireEvent.click(view.getByRole("button", { name: "Save changes" }));
  await view.findByRole("heading", { name: "Updated spec" });

  byId.delete(editItemId);
  view.emitRealtime(itemRealtimeChannel, { itemId: editItemId, item: null });
  await view.findByRole("heading", { name: "Item not available" });
});
