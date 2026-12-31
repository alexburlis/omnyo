import { assertStableTransition } from "@omnyo/plugin-sdk/testing/app";
import { checkProjectRefresh } from "../../../plugins/tasks/tests/project-refresh";
import { nextFrame } from "./overlay-interactions.mjs";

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

export async function checkStability() {
  await document.fonts.ready;
  await checkProjectRefresh(true);

  return [
    await proveDetector(null, "lost focus"),
    await proveDetector({ opacity: "0.5" }, "opacity dropped"),
    await proveDetector({ transform: "translateY(12px)" }, "y moved"),
    await proveDetector({ width: "2px", overflow: "hidden" }, "label overflow"),
    await proveDetector({ clipPath: "inset(0 60% 0 0)" }, "clipped or covered"),
  ];
}
