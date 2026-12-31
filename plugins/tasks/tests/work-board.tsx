import { Profiler } from "react";
import { act, fireEvent } from "@testing-library/react";
import { renderSlot } from "@omnyo/plugin-sdk/testing/app";
import { TooltipProvider } from "@/components/ui/tooltip";
import { tasksRpcContract } from "../shared/contract.js";
import { TasksAppShell } from "../shell/app-shell.js";
import { makeTask } from "../test-fixtures.js";
import {
  makeWorkItem,
  WORK_LEDGER,
  WORK_SESSION,
  WORK_SUMMARY,
} from "../views/work/story-fixtures.js";
import { holdBoardWrite, type BoardFixture } from "./board-stability.js";

const filler = Array.from({ length: 18 }, (_, i) =>
  makeWorkItem(`ATL-${801 + i}`, `Merged change ${i + 1}`, "merged"),
);

const items = [...WORK_LEDGER.items, ...filler];

function slip(key: string) {
  const item = items.find((entry) => entry.key === key);

  if (!item) throw new Error(`Missing Work fixture ${key}`);

  return {
    item,
    selector: `[data-work-slip][data-work-item-id="${item.id}"]`,
  };
}

export function mountWorkBoard(
  onCommit: () => void,
  browser: boolean,
): BoardFixture {
  const { item, selector: card } = slip("DLT-88");
  const neighbor = slip("ATL-421").selector;
  const to = "in_review";
  let reads = 0;
  let confirmed = false;
  const { pending, release } = holdBoardWrite();

  function Shell() {
    return (
      <Profiler id="work-board" onRender={onCommit}>
        <TooltipProvider>
          <div style={{ height: "100vh" }}>
            <TasksAppShell subPath="work/all" />
          </div>
        </TooltipProvider>
      </Profiler>
    );
  }

  const slot = renderSlot(
    { component: Shell },
    {},
    {
      rpc: {
        workSession: () => WORK_SESSION,
        workSummary: () => ({
          ...WORK_SUMMARY,
          counts: {
            ...WORK_SUMMARY.counts,
            all: items.length,
            everything: WORK_SUMMARY.counts.everything + filler.length,
            merged: WORK_SUMMARY.counts.merged + filler.length,
            inProgress: WORK_SUMMARY.counts.inProgress - Number(confirmed),
            inReview: WORK_SUMMARY.counts.inReview + Number(confirmed),
          },
        }),
        listWorkItems: () => {
          reads++;

          return {
            ...WORK_LEDGER,
            total: items.length,
            items: items.map((entry) =>
              confirmed && entry.id === item.id
                ? { ...entry, stage: to, status: to, statusSource: "manual" }
                : entry,
            ),
          };
        },
        updateTask: async () => {
          confirmed = await pending;

          return confirmed
            ? {
                ok: true,
                task: makeTask({
                  id: item.id,
                  projectId: item.projectId,
                  key: item.key,
                  number: 88,
                  title: item.title,
                  status: to,
                  statusSource: "manual",
                }),
              }
            : {
                ok: false,
                error: {
                  code: "task_parent_invalid",
                  message: "Move rejected",
                },
              };
        },
      },
    },
  );

  function find(selector: string) {
    const element = slot.container.querySelector<HTMLElement>(selector);

    if (!element) throw new Error(`Missing Work board element ${selector}`);

    return element;
  }

  return {
    card,
    neighbor,
    lane: "data-work-lane",
    from: item.stage,
    to,
    loading: '[data-work-board] [aria-busy="true"]',
    title: item.title,
    unmount: slot.unmount,
    async ready() {
      await slot.findByTitle(item.title);
      await act(async () => {
        await Promise.resolve();
      });
      find(card);
      find(neighbor);
    },
    move() {
      const source = find(card);
      const target = find(`[data-work-lane="${to}"]`);
      const transfer = browser ? new DataTransfer() : null;
      const data = new Map<string, string>();

      // INVARIANT: jsdom has no native drag data store.
      const fallback = {
        get types() {
          return [...data.keys()];
        },
        setData: (type: string, value: string) => data.set(type, value),
        getData: (type: string) => data.get(type) ?? "",
      };

      function drag(element: HTMLElement, type: string) {
        const options = { bubbles: true, cancelable: true };

        const event = transfer
          ? new DragEvent(type, { ...options, dataTransfer: transfer })
          : Object.defineProperty(new Event(type, options), "dataTransfer", {
              value: fallback,
            });

        return fireEvent(element, event);
      }

      drag(source, "dragstart");

      if (drag(target, "dragover")) throw new Error("Work refused the drop");
      drag(target, "drop");
      drag(source, "dragend");

      const writes = slot.inspection.rpcCalls.filter(
        (call) => call.method === "updateTask",
      );

      if (writes.length !== 1)
        throw new Error("Expected one Work status write");
      const input = tasksRpcContract.updateTask.input.parse(writes[0]!.input);

      if (input.taskId !== item.id || input.status !== to)
        throw new Error("Wrong Work status write");
    },
    async refresh(expected) {
      // INVARIANT: Reconnect forces a read while work:changed is deferred.
      const before = reads;
      await slot.behavior.setRealtimeConnectionState("reconnecting");
      await slot.behavior.setRealtimeConnectionState("connected");

      if (reads <= before || confirmed !== expected)
        throw new Error(
          "Expected a Work ledger read with the requested status",
        );
    },
    async settle(ok) {
      const before = reads;
      await act(async () => {
        release(ok);
        await pending;
      });

      if (reads <= before || confirmed !== ok)
        throw new Error("Work did not reconcile the status write");
    },
  };
}
