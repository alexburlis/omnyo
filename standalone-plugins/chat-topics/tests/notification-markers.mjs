import assert from "node:assert/strict";

const DOT_KINDS = ["need", "failed", "blk", "run", "stop", "que", "done", "idle", "ext"];

export async function waitForRowFills(list) {
  await list.locator(".ct-row, .ctf-row-surface").evaluateAll((rows) =>
    Promise.all(
      rows.flatMap((row) =>
        row
          .getAnimations()
          .filter((animation) => animation.transitionProperty === "background-color")
          .map((animation) => animation.finished),
      ),
    ),
  );
}

export async function assertNotificationMarkers(page, list) {
  const snapshot = () =>
    list.locator(".ct-row").evaluateAll(async (rows) => {
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));

      const context = document.createElement("canvas").getContext("2d", {
        willReadFrequently: true,
      });

      const rgba = (color) => {
        context.clearRect(0, 0, 1, 1);
        context.fillStyle = "rgba(0, 0, 0, 0)";
        context.fillStyle = color;
        context.fillRect(0, 0, 1, 1);

        return [...context.getImageData(0, 0, 1, 1).data];
      };

      return rows
        .filter(
          (row) =>
            row.getBoundingClientRect().height > 0 &&
            row.querySelector(".ct-row-link")?.dataset.sidebarThreadId !== undefined,
        )
        .map((row) => {
          const link = row.querySelector(".ct-row-link");
          const dot = link.querySelector(":scope > .ct-dot");
          const style = getComputedStyle(row);
          const titleStyle = getComputedStyle(row.querySelector(".ct-row-title"));
          const unread = row.dataset.unread === "true";

          const interactive =
            row.matches(":hover, :focus-within") || row.querySelector(":hover") !== null;

          return {
            id: link.dataset.sidebarThreadId,
            state: row.dataset.state,
            working: row.hasAttribute("data-working"),
            scoped: row.closest("[data-chat-scope]") !== null,
            opacity: style.opacity,
            active: row.dataset.active === "true",
            asking: row.dataset.asking === "true",
            unread,
            linkUnread: link.dataset.unread === "true",
            marked: link.querySelector(":scope > .ct-unread-dot") !== null,
            interactive,
            height: row.getBoundingClientRect().height,
            meta: row.querySelector(".ct-row-meta, .ct-row-meta-text") !== null,
            dot:
              dot !== null
                ? {
                    kind: dot.dataset.dot ?? null,
                    role: dot.getAttribute("role"),
                    label: dot.getAttribute("aria-label"),
                  }
                : null,
            shadow: style.boxShadow,
            background: rgba(style.backgroundColor),
            title: titleStyle.color,
            titleWeight: titleStyle.fontWeight,
            foreground: style.color,
          };
        });
    });

  const assertRows = (rows) => {
    for (const row of rows) {
      assert.equal(row.opacity, "1", `${row.id}: chat rows keep full opacity while working`);

      if (!row.scoped || row.state === "run" || row.dot !== null) {
        assert.ok(row.dot !== null, `${row.id}: the row link includes a state dot`);
        assert.ok(DOT_KINDS.includes(row.dot.kind), `${row.id}: the dot names a known state`);
        assert.ok(
          row.state === "shelf" ||
            row.dot.kind === row.state ||
            (row.state === "run" && row.dot.kind === "stop") ||
            (row.state === "que" && row.dot.kind === "run"),
          `${row.id}: the dot shows the row state`,
        );
        assert.equal(row.dot.role, "img", `${row.id}: the dot is an image`);
        assert.ok((row.dot.label ?? "").length > 0, `${row.id}: the dot has a label`);
      }

      assert.equal(row.meta, false, `${row.id}: the row has no description line`);
      assert.ok(row.height <= 34, `${row.id}: one line per chat`);
      assert.equal(row.unread, row.linkUnread, `${row.id}: row and link agree on unread`);
      assert.equal(row.marked, row.unread, `${row.id}: only unread rows have an unread dot`);

      if (row.state === "run") assert.equal(row.unread, false, `${row.id}: working hides unread`);
      assert.equal(row.shadow, "none", `${row.id}: no edge bar or outline`);

      if (row.active) {
        const [red, green, blue, alpha] = row.background;

        assert.ok(
          alpha > 0 && Math.max(red, green, blue) - Math.min(red, green, blue) <= 8,
          `${row.id}: the open chat has the soft neutral accent fill`,
        );
      } else if (!row.interactive && row.asking)
        assert.ok(
          row.background[3] > 0,
          `${row.id}: a running chat that asks has the attention tint`,
        );
      else if (!row.interactive)
        assert.equal(row.background[3], 0, `${row.id}: a resting row that is not open has no fill`);

      if (!row.unread)
        assert.notEqual(row.titleWeight, "650", `${row.id}: bold is reserved for unread chats`);
      else {
        assert.equal(row.titleWeight, "650", `${row.id}: an unread title is bold`);

        if (row.state !== "run")
          assert.equal(row.title, row.foreground, `${row.id}: an unread title uses the foreground`);
      }

      if (row.working)
        assert.notEqual(
          row.title,
          row.foreground,
          `${row.id}: working titles are softer than the foreground`,
        );
    }
  };

  const initial = await snapshot();
  assert.ok(initial.length > 0, "The real Chat Topics component must render rows");
  assertRows(initial);

  for (const state of ["need", "done", "run"]) {
    const sample = initial.find((row) => row.state === state);

    if (sample === undefined) continue;
    await list.locator(`[data-sidebar-thread-id="${sample.id}"]`).hover();
    await waitForRowFills(list);
    assertRows(await snapshot());
  }

  await page.mouse.move(1000, 450);

  return initial.map(({ id, state, active, unread }) => ({ id, state, active, unread }));
}
