import { Profiler } from "react";
import { createStore, Provider } from "jotai";
import { interfaceDetailPreferenceAtom } from "../src/lib/interface-detail";
import { APP_UPDATE_INTERRUPTION_TITLE } from "@omnyo/thread-view";
import { ThreadTimelineSurface } from "../src/components/thread/timeline/ThreadTimelineSurface";
import { ComposerLiveStatus } from "../src/components/promptbox/ComposerLiveStatus";
import { resolveComposerWorkingState } from "../src/components/promptbox/composer-activity";
import { fireEvent, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { assertStableTransition } from "@omnyo/plugin-sdk/testing/app";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { ThreadTimelineRows } from "../src/components/thread/timeline/ThreadTimelineRows";
import { BottomAnchoredScrollBody } from "../src/components/ui/bottom-anchored-scroll-body";
import {
  commandRow,
  conversationRow,
  systemRow,
  turnRow,
} from "../src/test/fixtures/thread-timeline-rows";
import { nextFrame } from "./overlay-interactions.mjs";

export async function checkLongReplyRefresh() {
  const rows = [
    conversationRow({
      id: "long-reply",
      turnId: "done",
      seq: 10,
      phase: "final_answer",
      text:
        "Guide\n\n```markdown\n" +
        "A line of Markdown.\n".repeat(1_585) +
        "```",
    }),
  ];

  const client = new QueryClient();
  let sample = () => {};

  const timeline = (onOpenLink) => (
    <Profiler id="long-reply" onRender={() => sample("commit")}>
      <TooltipProvider>
        <MemoryRouter>
          <QueryClientProvider client={client}>
            <div className="h-screen overflow-y-auto">
              <ThreadTimelineRows
                timelineRows={rows}
                threadRuntimeDisplayStatus="idle"
                onOpenLink={onOpenLink}
              />
            </div>
          </QueryClientProvider>
        </MemoryRouter>
      </TooltipProvider>
    </Profiler>
  );

  const view = render(timeline(() => true));

  try {
    fireEvent.click(await view.findByText(/^Show all \d+ lines$/));
    await nextFrame();
    const scroll = view.container.firstElementChild;
    const block = scroll.querySelector("pre");
    const height = scroll.scrollHeight;
    scroll.scrollTop = Math.floor(height / 2);
    const top = scroll.scrollTop;

    if (!block || top === 0) throw new Error("Cannot scroll expanded reply");
    let failure;

    sample = (phase) => {
      if (
        !block.isConnected ||
        scroll.scrollHeight !== height ||
        scroll.scrollTop !== top
      ) {
        failure ??= new Error(
          `Reply shifted at ${phase}: height ${height} to ${scroll.scrollHeight}, scroll ${top} to ${scroll.scrollTop}, ${scroll.querySelector('[role="status"]')?.textContent}`,
        );
      }
    };

    for (let i = 0; i < 3; i++) {
      view.rerender(timeline(() => true));
      await nextFrame();
      sample("frame");

      if (failure) throw failure;
    }
  } finally {
    view.unmount();
    client.clear();
  }
}

export async function checkTimelineRecovery() {
  const failure = systemRow({
    id: "failed-attempt",
    turnId: "attempt",
    seq: 10,
    systemKind: "error",
    status: "error",
    title: "Connection failed",
    detail: "Bad gateway",
  });

  const reply = conversationRow({
    id: "retry-reply",
    turnId: "retry",
    seq: 20,
    phase: "final_answer",
    text: "Back online",
  });

  const selector =
    '[data-timeline-row-id="failed-attempt"] button[aria-expanded]';

  const client = new QueryClient();
  let finish;

  await assertStableTransition({
    targets: [
      {
        name: "Chat error",
        elements: () =>
          document.querySelectorAll(`${selector} > span:first-child`),
        from: failure.title,
        to: "Recovered",
      },
    ],
    forbiddenStates: {
      "wrong disclosure state": () => {
        const button = document.querySelector(selector);

        return (
          button?.getAttribute("aria-expanded") !==
          String(button?.textContent === failure.title)
        );
      },
    },
    mount(onCommit) {
      const scroller = document.createElement("div");
      document.body.append(scroller);
      scroller.className = "flex h-screen flex-col";

      const timeline = (status) => (
        <Profiler id="chat-recovery" onRender={onCommit}>
          <TooltipProvider>
            <MemoryRouter>
              <QueryClientProvider client={client}>
                <BottomAnchoredScrollBody
                  maxWidthClassName="max-w-3xl"
                  footer={<input aria-label="Message" />}
                >
                  <ThreadTimelineRows
                    timelineRows={[failure, { ...reply, status }]}
                    threadRuntimeDisplayStatus={
                      status === "streaming" ? "active" : "idle"
                    }
                  />
                </BottomAnchoredScrollBody>
              </QueryClientProvider>
            </MemoryRouter>
          </TooltipProvider>
        </Profiler>
      );

      const view = render(timeline("streaming"), { container: scroller });
      finish = () => view.rerender(timeline("completed"));

      return () => {
        view.unmount();
        scroller.remove();
        client.clear();
      };
    },
    async during() {
      finish();
    },
    browser: {
      holdMs: 200,
      settleMs: 350,
      focus: () => document.querySelector('input[aria-label="Message"]'),
    },
  });

  await checkResumedRun();
}

function interruptedAttempt(turnId, seq, update = false) {
  return [
    turnRow({ id: "turn-" + turnId, turnId, seq, status: "interrupted" }),
    systemRow({
      id: "event-" + turnId,
      seq: seq + 1,
      ...(update
        ? {
            turnId: null,
            systemKind: "operation",
            operationKind: "thread-interrupted",
            status: "interrupted",
            title: APP_UPDATE_INTERRUPTION_TITLE,
          }
        : {
            turnId,
            systemKind: "error",
            status: "error",
            errorCode: "host_daemon_restarted",
            title: "Host disconnected",
            detail: "Please retry the thread to continue.",
          }),
    }),
  ];
}

async function checkResumedRun() {
  const prior = localStorage.getItem("omnyo.interfaceDetail");
  const client = new QueryClient();

  const cached = [
    ...interruptedAttempt("one", 1),
    ...interruptedAttempt("update", 4, true),
    ...interruptedAttempt("two", 7),
    conversationRow({
      id: "question",
      turnId: "three",
      seq: 10,
      role: "user",
      text: "Still running?",
      turnRequest: {
        clientRequestId: null,
        isGrouped: false,
        kind: "steer",
        status: "accepted",
      },
    }),
    conversationRow({
      id: "answer",
      turnId: "three",
      seq: 12,
      phase: "commentary",
      text: "Yes, tests are running.",
    }),
    ...interruptedAttempt("three", 14, true),
    conversationRow({
      id: "partial",
      turnId: "four",
      seq: 16,
      phase: "commentary",
      text: "Checking the old attempt…",
    }),
    ...interruptedAttempt("four", 17),
  ];

  const queued = conversationRow({
    id: "queued",
    role: "user",
    turnId: null,
    seq: 20,
    text: "Continue the tests",
    turnRequest: {
      clientRequestId: "request",
      kind: "message",
      status: "pending",
      isGrouped: false,
    },
  });

  const progress = conversationRow({
    id: "progress",
    turnId: "resumed",
    seq: 22,
    phase: "commentary",
    text: "All checks reported. Collecting results.",
  });

  const command = commandRow({
    id: "tests",
    turnId: "resumed",
    seq: 23,
    command: "pnpm test",
    status: "pending",
  });

  let refresh;
  let scroller;

  const store = createStore();
  store.set(interfaceDetailPreferenceAtom, "minimalist");

  try {
    await assertStableTransition({
      targets: [
        {
          name: "Message editor",
          elements: () =>
            scroller.querySelectorAll('input[aria-label="Message"]'),
          from: "",
          to: "",
        },
      ],
      forbiddenStates: {
        "missing or stale live announcement": () => {
          const statuses = scroller.querySelectorAll(
            "[data-composer-live-status] [role=status]",
          );

          const resumed = scroller.textContent.includes(progress.text);

          return (
            statuses.length !== 1 ||
            statuses[0].textContent !==
              (resumed ? "Running pnpm test" : "Reconnecting…") ||
            statuses[0].classList.contains("sr-only") !== resumed
          );
        },
        "wrong interface preset": () =>
          !scroller.querySelector("[data-minimalist-activity]"),
        "stale retry": () =>
          /Please retry|Retry now/i.test(scroller.textContent),
        "stale host error": () =>
          /Host disconnected|host_daemon_restarted/i.test(scroller.textContent),
        "stale update marker": () =>
          /paused for an Omnyo update/i.test(scroller.textContent),
        "stale stopped status": () => /stopped/i.test(scroller.textContent),
        "stale partial reply": () =>
          scroller.textContent.includes("Checking the old attempt"),
        "second live status": () => scroller.textContent.includes("Working"),
        "lost direct answer": () =>
          !scroller.textContent.includes("Yes, tests are running."),
      },
      mount(onCommit) {
        scroller = document.createElement("div");
        document.body.append(scroller);
        scroller.className = "flex h-screen flex-col";

        const timeline = (rows, disconnected) => (
          <Profiler id="resumed-run" onRender={onCommit}>
            <Provider store={store}>
              <TooltipProvider>
                <MemoryRouter>
                  <QueryClientProvider client={client}>
                    <BottomAnchoredScrollBody
                      maxWidthClassName="max-w-3xl"
                      footer={
                        <>
                          <ComposerLiveStatus
                            activity={resolveComposerWorkingState({
                              activeThinking: null,
                              rows,
                              pendingTodos: null,
                              disconnected,
                              hostLastSeenAt: Date.now(),
                            })}
                          />
                          <input aria-label="Message" />
                        </>
                      }
                    >
                      <ThreadTimelineSurface
                        activeThinking={null}
                        contextBoundarySeq={null}
                        isThreadTimelinePending={false}
                        showOngoingIndicator
                        ongoingIndicatorPlacement="composer"
                        timelineError={false}
                        threadId={command.threadId}
                        timelineRows={rows}
                        threadRuntimeDisplayStatus="active"
                      />
                    </BottomAnchoredScrollBody>
                  </QueryClientProvider>
                </MemoryRouter>
              </TooltipProvider>
            </Provider>
          </Profiler>
        );

        const view = render(timeline(cached, true), { container: scroller });
        refresh = async () => {
          view.rerender(timeline(cached, false));
          await new Promise(requestAnimationFrame);
          view.rerender(timeline([...cached, queued], false));
          await new Promise(requestAnimationFrame);
          view.rerender(timeline([...cached, progress, command], false));

          if (!scroller.textContent.includes(progress.text))
            throw new Error("Missing progress after recovery");
        };

        return () => view.unmount();
      },
      during: () => refresh(),
      browser: {
        holdMs: 200,
        settleMs: 350,
        focus: () => scroller.querySelector('input[aria-label="Message"]'),
      },
    });
  } finally {
    scroller?.remove();
    client.clear();

    if (prior === null) localStorage.removeItem("omnyo.interfaceDetail");
    else localStorage.setItem("omnyo.interfaceDetail", prior);
  }
}
