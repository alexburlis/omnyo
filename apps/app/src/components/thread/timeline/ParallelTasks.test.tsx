// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { makeThreadListEntry } from "@omnyo/test-helpers/domain-fixtures";
import type { ThreadListEntry } from "@omnyo/domain";
import { delegationRow, turnRow } from "@/test/fixtures/thread-timeline-rows";
import { ParallelTasks } from "./ParallelTasks";
import {
  isManagedTask,
  managedTask,
  splitDelegations,
  taskGroups,
} from "./parallel-tasks";

const send = vi.fn();

const stop = vi.fn();

const details = new Map<string, ThreadListEntry>();

vi.mock("@/hooks/queries/thread-queries", () => ({
  useThread: (id: string) => ({ data: details.get(id) }),
  useThreadTimeline: () => ({ data: { rows: [] } }),
}));

vi.mock("@/hooks/mutations/thread-runtime-mutations", () => ({
  useSendThreadMessage: () => ({ mutateAsync: send }),
  useStopThread: () => ({ mutate: stop }),
}));

vi.mock("./ConversationMessageContent", () => ({
  ConversationMessageContent: () => null,
}));

afterEach(() => {
  cleanup();
  details.clear();
  vi.resetAllMocks();
});

function child(id: string, overrides: Partial<ThreadListEntry> = {}) {
  const task = makeThreadListEntry({
    id,
    parentThreadId: "main",
    lifecycleOwnerThreadId: "main",
    originPluginId: "omnyo-guide",
    status: "active",
    runtime: { displayStatus: "active" },
    environmentName: id,
    title: "Billing",
    ...overrides,
  });

  details.set(id, task);

  return task;
}

function view(children: ThreadListEntry[], writable = true) {
  return (
    <MemoryRouter>
      <ParallelTasks
        managed={{ children, writable, progress: new Map() }}
        native={[]}
        renderNative={() => null}
      />
    </MemoryRouter>
  );
}

it("only controls children with a matching direct parent and lifecycle owner", () => {
  const valid = child("one");
  expect(isManagedTask(valid, "main")).toBe(true);

  for (const change of [
    { originPluginId: null },
    { originKind: "fork" as const },
    { lifecycleOwnerThreadId: "other" },
    { lifecycleOwnerThreadId: null },
    { parentThreadId: "other" },
    { archivedAt: 1 },
    { deletedAt: 1 },
    { shelvedAt: 1 },
  ])
    expect(isManagedTask({ ...valid, ...change }, "main")).toBe(false);
});

it("reserves space for active work behind a decision despite a backlog of failures", () => {
  const failed = Array.from({ length: 9 }, (_, i) =>
    child(String(i), { runtime: { displayStatus: "error" } }),
  );

  const tasks = [
    ...failed,
    child("a"),
    child("b"),
    child("c"),
    child("ask", { hasPendingInteraction: true }),
  ].map((item) => managedTask(item));

  const group = taskGroups(tasks);
  expect(group.shown.map((task) => task.location)).toEqual([
    "ask",
    "a",
    "b",
    "c",
    "0",
  ]);
  expect(group.more).toHaveLength(8);
  expect(taskGroups(tasks, tasks[7]!.key).shown[4]?.location).toBe("7");
});

it("keeps historical and nested activity intact when lifting the current provider tasks", () => {
  const row = delegationRow({
    threadId: "main",
    turnId: "now",
    id: "direct",
    status: "pending",
    childRows: [delegationRow({ id: "nested" })],
  });

  const earlier = delegationRow({
    threadId: "main",
    turnId: "earlier",
    id: "old",
  });

  const turn = turnRow({
    threadId: "main",
    turnId: "now",
    status: "pending",
    children: [row],
  });

  const split = splitDelegations([earlier, turn], "main");
  expect(split.delegations).toEqual([row]);
  expect(split.rows[0]).toBe(earlier);
  expect(turn.children).toEqual([row]);
});

it("keeps an in-flight redirect scoped to its exact target when siblings move", async () => {
  const a = child("site");
  const b = child("mobile");
  const { rerender } = render(view([a, b]));
  fireEvent.click(screen.getByText(/site/));
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "Keep the button" },
  });
  rerender(view([b, a]));
  let resolve!: (value: { delivery: "sent" }) => void;
  send.mockImplementationOnce(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  fireEvent.click(
    screen.getByRole("button", { name: /Send to Billing · site/ }),
  );
  expect(send).toHaveBeenCalledWith({
    id: "site",
    expectedEnvironmentId: a.environmentId ?? undefined,
    mode: "steer-if-active",
    input: [{ type: "text", text: "Keep the button", mentions: [] }],
  });
  fireEvent.click(screen.getByText(/mobile/));
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "Keep the icon" },
  });
  await act(async () => resolve({ delivery: "sent" }));
  expect(screen.getByDisplayValue("Keep the icon")).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: /Stop Billing · mobile/ }),
  );
  expect(stop).toHaveBeenCalledWith("mobile");
  fireEvent.click(screen.getByText(/site/));
  expect(screen.queryByDisplayValue("Keep the button")).toBeNull();
});

it("preserves drafts and removes controls when a child disappears or changes owners", () => {
  const a = child("site");
  const { rerender } = render(view([a]));
  fireEvent.click(screen.getByText("Billing"));
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "Saved draft" },
  });
  rerender(view([]));
  expect(screen.getByDisplayValue("Saved draft")).toBeTruthy();
  const replacement = child("site", { createdAt: a.createdAt + 1 });
  rerender(view([replacement]));
  expect(screen.queryByRole("button", { name: /Send to/ })).toBeNull();
  rerender(view([a]));
  expect(
    screen.getByRole("button", { name: /Send to/ }).hasAttribute("disabled"),
  ).toBe(true);
  expect(screen.queryByRole("button", { name: /Stop Billing/ })).toBeNull();
  details.set(a.id, a);
  rerender(view([a], false));
  expect(screen.getByDisplayValue("Saved draft").hasAttribute("readonly")).toBe(
    true,
  );
  expect(screen.queryByRole("button", { name: /Stop Billing/ })).toBeNull();
  expect(send).not.toHaveBeenCalled();
});
