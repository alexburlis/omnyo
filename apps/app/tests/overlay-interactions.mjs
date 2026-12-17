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

export function assertReachable(button) {
  if (!button) throw new Error("Missing overlay action");
  const rect = button.getBoundingClientRect();

  if (
    !rect.width ||
    !button.contains(
      document.elementFromPoint(
        rect.x + rect.width / 2,
        rect.y + rect.height / 2,
      ),
    )
  )
    throw new Error(
      "Unreachable action " + button.id + " " + JSON.stringify(rect),
    );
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
