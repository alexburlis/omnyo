import { describeBlockedPoint } from "../../../packages/plugin-sdk/src/testing/interaction.ts";

export const nextFrame = () =>
  new Promise((resolve) => requestAnimationFrame(() => resolve()));

export async function settle() {
  await nextFrame();
  await nextFrame();
  await Promise.all(
    document
      .getAnimations()
      .filter((a) => a.effect?.getTiming().iterations !== Infinity)
      .map((a) => a.finished.catch(() => undefined)),
  );
  await nextFrame();
}

/** Cut through the rendered panel without moving it, triggering transitions or recording site hits. */
export function assertClipDetected(panel) {
  const { bottom } = panel.getBoundingClientRect();

  const { issues } = window.inspectGeometry(panel, null, {
    height: bottom - 8,
    deliberate: true,
  });

  if (
    !issues.some(
      (issue) =>
        issue.kind === "clipped-panel" && Math.abs(issue.excess - 8) <= 1,
    )
  )
    throw new Error(
      "Missed deliberate clip on " +
        (panel.getAttribute("aria-label") ?? panel.tagName),
    );
}

export function assertReachable(button) {
  if (!button) throw new Error("Missing overlay action");
  const rect = button.getBoundingClientRect();

  assertHitAtPoint(
    button,
    rect.x + rect.width / 2,
    rect.y + rect.height / 2,
    "Unreachable action",
  );
}

export function assertHitAtPoint(
  target,
  x,
  y,
  reason,
  accept = (hit) => target.contains(hit),
) {
  const hit = document.elementFromPoint(x, y);

  if (!accept(hit))
    throw new Error(
      reason + " " + JSON.stringify(describeBlockedPoint(target, x, y)),
    );

  return hit;
}

export const escapeAndRestore = async (target, restore) => {
  target.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Escape",
      code: "Escape",
      cancelable: true,
      bubbles: true,
    }),
  );

  const dismissed = () =>
    (!target.isConnected || target.closest("[inert]")) &&
    document.activeElement === restore;

  for (let i = 0; i < 80 && !dismissed(); i++) await nextFrame();
  await settle();

  if (!dismissed())
    throw new Error(
      "Escape failed to dismiss and restore focus to " + restore.id,
    );
};
