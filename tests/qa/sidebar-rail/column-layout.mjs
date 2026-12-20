import assert from "node:assert/strict";

export async function measureColumn(page) {
  return page.locator('[data-sidebar="panel"]').evaluate((panel) => {
    const bounds = (element) => {
      if (element === null) return null;
      const rect = element.getBoundingClientRect();

      return {
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        bottom: rect.bottom,
        right: rect.right,
      };
    };

    const byTestId = (id) => panel.querySelector(`[data-testid="${id}"]`);

    return {
      panel: bounds(panel),
      apps: bounds(byTestId("app-nav-rail")),
      list: bounds(byTestId("app-sidebar-body")),
      foot: bounds(
        byTestId("sidebar-footer-bar") ?? byTestId("sidebar-bottom-rail"),
      ),
      documentWidth: document.documentElement.scrollWidth,
      viewportWidth: innerWidth,
    };
  });
}

export function assertColumnLayout(measurement, { compact }) {
  const failures = [];
  const { panel, apps, list, foot } = measurement;

  if (apps === null || list === null || foot === null)
    assert.fail("The app strip, chat list and foot must all render");

  if (apps.width < list.width * 0.8 || apps.height > apps.width)
    failures.push(
      `The app strip is ${apps.width}x${apps.height}px outside the expected column proportions`,
    );

  if (compact ? apps.y < list.bottom - 1 : apps.bottom > list.y + 1)
    failures.push(
      compact
        ? "The phone app bar must sit below the chat list"
        : "The app strip must sit above the chat list",
    );

  if (list.bottom > foot.y + 1) failures.push("The list overlaps the foot");

  if (foot.bottom < panel.bottom - 48)
    failures.push("The foot leaves the bottom of the sidebar");

  for (const [name, box] of Object.entries({ apps, list, foot }))
    if (box.x < panel.x - 1 || box.right > panel.right + 1)
      failures.push(`${name} leaves the sidebar sideways`);

  if (measurement.documentWidth > measurement.viewportWidth + 1)
    failures.push("The page overflows horizontally");

  assert.deepEqual(failures, [], failures.join("\n"));
}
