import { assertStableTransition } from "@omnyo/plugin-sdk/testing/app";
import { checkReadingList } from "./reading-list.jsx";
import { checkMessageDelivery } from "./message-delivery.jsx";
import { checkProjectRefresh } from "../../../plugins/tasks/tests/project-refresh";
import { checkBoardMove } from "../../../plugins/tasks/tests/board-stability";
import { mountProjectBoard } from "../../../plugins/tasks/tests/project-board";
import { mountWorkBoard } from "../../../plugins/tasks/tests/work-board";
import { nextFrame } from "./overlay-interactions.mjs";
import {
  checkLongReplyRefresh,
  checkTimelineRecovery,
} from "./timeline-recovery";

/** A single bad frame must fail even when no React commit sees it. */
async function proveDetector(style, reason) {
  const button = document.createElement("button");
  button.textContent = "Before";

  try {
    await assertStableTransition({
      targets: [
        {
          name: "probe",
          elements: () => [button],
          from: "Before",
          to: "After",
        },
      ],
      mount(commit) {
        document.body.append(button);
        commit();

        return () => button.remove();
      },
      browser: { focus: () => button, holdMs: 0, settleMs: 0 },
      async during() {
        if (style === null) button.blur();
        else Object.assign(button.style, style);
        await nextFrame();
        button.removeAttribute("style");
        button.focus();
        button.textContent = "After";
      },
    });
  } catch (error) {
    if (
      error.message.includes("refresh, frame") &&
      error.message.includes(reason)
    )
      return reason;
    throw error;
  }

  throw new Error("Missed deliberate defect: " + reason);
}

/** A recovered visual jump on an unrelated card must fail the board check. */
async function proveBoardDetector(reason) {
  try {
    await checkBoardMove(
      (commit, browser) => {
        const fixture = mountProjectBoard(commit, browser);

        return {
          ...fixture,
          async refresh(confirmed) {
            await fixture.refresh(confirmed);

            if (confirmed) return;
            const neighbor = document.querySelector(fixture.neighbor);
            const lane = neighbor.closest("[data-board-column]");
            const top = lane.scrollTop;

            if (reason === "lane scroll changed") lane.scrollTop = 0;
            else neighbor.style.transform = "translateY(12px)";
            await nextFrame();
            lane.scrollTop = top;
            neighbor.style.removeProperty("transform");
          },
        };
      },
      true,
      true,
    );
  } catch (error) {
    if (
      error.message.includes("stale refresh while saving, frame") &&
      error.message.includes(reason)
    )
      return reason;
    throw error;
  }

  throw new Error("Missed deliberate board jump");
}

export async function checkStability() {
  await document.fonts.ready;
  await checkReadingList();
  await checkTimelineRecovery();
  await checkLongReplyRefresh();
  await checkMessageDelivery();
  await checkProjectRefresh(true);

  for (const mount of [mountProjectBoard, mountWorkBoard]) {
    await checkBoardMove(mount, true, true);
    await checkBoardMove(mount, false, true);
  }

  return [
    await proveBoardDetector("card y moved"),
    await proveBoardDetector("lane scroll changed"),
    await proveDetector(null, "lost focus"),
    await proveDetector({ opacity: "0.5" }, "opacity dropped"),
    await proveDetector({ transform: "translateY(12px)" }, "y moved"),
    await proveDetector({ width: "2px", overflow: "hidden" }, "label overflow"),
    await proveDetector({ clipPath: "inset(0 60% 0 0)" }, "clipped or covered"),
  ];
}
