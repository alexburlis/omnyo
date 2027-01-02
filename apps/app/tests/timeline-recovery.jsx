import { Profiler } from "react";
import { fireEvent, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { assertStableTransition } from "@omnyo/plugin-sdk/testing/app";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { ThreadTimelineRows } from "../src/components/thread/timeline/ThreadTimelineRows";
import { BottomAnchoredScrollBody } from "../src/components/ui/bottom-anchored-scroll-body";
import {
  conversationRow,
  systemRow,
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
}
