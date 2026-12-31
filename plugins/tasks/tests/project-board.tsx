import { Profiler } from "react";
import { act, fireEvent } from "@testing-library/react";
import { renderSlot } from "@omnyo/plugin-sdk/testing/app";
import { TasksRefreshProvider } from "../shell/refresh.js";
import {
  makeTask,
  rpcInput,
  withTasksTooltipProvider,
} from "../test-fixtures.js";
import { BoardView } from "../views/board/index.js";
import { holdBoardWrite, type BoardFixture } from "./board-stability.js";

export function mountProjectBoard(
  onCommit: () => void,
  browser: boolean,
  delayReconnect = false,
): BoardFixture {
  const task = makeTask({ title: "Check sync" });
  const moved = { ...task, status: "in_progress" as const };

  const backlog = Array.from({ length: 16 }, (_, index) =>
    makeTask({
      id: String(index + 2).padStart(26, "0"),
      key: "TSK-" + (index + 2),
      number: index + 2,
      title: "Backlog item " + (index + 2),
      status: "backlog",
    }),
  );

  let reads = 0;
  let writes = 0;
  let saved = false;
  const reconnect = holdBoardWrite();
  const { pending, release } = holdBoardWrite();
  const card = '[data-task-key="TSK-1"]';

  const slot = renderSlot(
    withTasksTooltipProvider({
      component: () => (
        <Profiler id="project-board" onRender={onCommit}>
          <div style={{ height: "100vh" }}>
            <TasksRefreshProvider>
              <BoardView projectId={task.projectId} />
            </TasksRefreshProvider>
          </div>
        </Profiler>
      ),
    }),
    {},
    {
      rpc: {
        listProjects: () => ({ projects: [] }),
        listLabels: () => ({ labels: [] }),
        listAttachments: () => ({ attachments: [] }),
        listTasks: async (input: unknown) => {
          if (rpcInput(input).activeOnly)
            return { tasks: [], nextCursor: null };
          reads++;
          const tasks = [saved ? moved : task, ...backlog];

          if (delayReconnect && reads === 2) await reconnect.pending;

          return {
            tasks,
            nextCursor: null,
          };
        },
        boardMove: async (input: unknown) => {
          const { taskId, status } = rpcInput(input);

          if (taskId !== task.id || status !== moved.status)
            throw new Error("Wrong project card or drop destination");
          writes++;

          if (!(await pending)) throw new Error("Move rejected");

          return { ok: true, task: moved };
        },
      },
    },
  );

  return {
    card,
    title: task.title,
    neighbor: '[data-task-key="TSK-5"]',
    lane: "data-board-column",
    from: task.status,
    to: moved.status,
    loading: "[data-board-loading]",
    unmount: slot.unmount,
    async ready() {
      await slot.findByText(task.title);
    },
    move() {
      const source = slot.container.querySelector<HTMLElement>(card)!;

      const column = slot.container.querySelector<HTMLElement>(
        '[data-board-column="in_progress"]',
      )!;

      // INVARIANT: jsdom has no layout. Chromium uses the real column and card rectangles.
      if (!browser) {
        const board = column.closest<HTMLElement>(
          '[class*="overflow-x-auto"]',
        )!;

        board.getBoundingClientRect = () => new DOMRect(0, 0, 1000, 600);
        column.getBoundingClientRect = () => new DOMRect(200, 0, 100, 100);
      }

      const box = column.getBoundingClientRect();
      const start = source.getBoundingClientRect();
      const pointer = { pointerId: 1, pointerType: "mouse", button: 0 };

      const end = {
        ...pointer,
        clientX: box.x + box.width / 2,
        clientY: box.y + 10,
      };

      fireEvent.pointerDown(source, {
        ...pointer,
        clientX: start.x + 10,
        clientY: start.y + 10,
      });
      fireEvent.pointerMove(window, end);
      fireEvent.pointerUp(window, end);
    },
    async refresh(confirmed) {
      if (saved !== confirmed)
        throw new Error("Unexpected project server state");
      const before = reads;
      await slot.behavior.setRealtimeConnectionState("reconnecting");
      await slot.behavior.setRealtimeConnectionState("connected");

      if (reads <= before) throw new Error("Missing project board refresh");
    },
    async settle(ok) {
      if (writes !== 1)
        throw new Error("Expected one boardMove call, got " + writes);
      saved = ok;
      await act(async () => {
        release(ok);
        await pending;
      });

      if (delayReconnect) {
        await act(async () => {
          reconnect.release(true);
          await reconnect.pending;
        });
      }
    },
  };
}
