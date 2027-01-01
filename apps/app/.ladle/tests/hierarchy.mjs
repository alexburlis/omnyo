import assert from "node:assert/strict";

const list = (page) => page.locator('[data-flow-list="Chats"]');

const parent = (page) => list(page).locator('[data-sidebar-thread-id="3"]');

const disclosure = (page) => list(page).locator('[data-toggle-thread="3"]');

const related = (page) => list(page).locator('[data-child-of="3"]');

const unread = (page) => parent(page).getByRole("img", { name: "Unread" });

const title = (page) => parent(page).locator("[data-thread-title]");

async function alignment(page, expect) {
  await expect(title(page)).toHaveText("Offline map tiles");
  await expect(unread(page)).toBeVisible();

  const [label, dot, glyph, row] = await Promise.all(
    [title(page), unread(page), disclosure(page), parent(page)].map((node) =>
      node.boundingBox(),
    ),
  );

  for (const mark of [dot, glyph]) {
    assert(
      Math.abs(label.y + label.height / 2 - mark.y - mark.height / 2) <= 1,
    );
  }

  assert(dot.x >= label.x + label.width);
  assert(row.x + row.width >= dot.x + dot.width);
  assert(label.width > 95);

  return label;
}

async function search(page, text) {
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const field = page.getByLabel("Search chats", { exact: true });
  await field.fill(text);

  return field;
}

export async function checkHierarchy(run, expect) {
  await run("S01", async (page) => {
    await alignment(page, expect);
    await expect(related(page)).toHaveCount(2);
    await expect(related(page).locator('[data-history="true"]')).toContainText(
      "Earlier tile survey",
    );
    await expect(
      related(page).locator('[title="Earlier chat"] svg'),
    ).toBeVisible();
  });
  await run("S02", async (page) => {
    const button = disclosure(page);
    const cue = button.locator(".op-family-cue");
    await expect(cue).toHaveCSS("width", "8px");
    const before = await alignment(page, expect);
    await button.hover();
    await expect(button.locator(":scope > :first-child")).toHaveCSS(
      "opacity",
      "0",
    );
    await expect(cue.locator("svg")).toHaveCSS("opacity", "1");
    await expect(cue).toHaveCSS("width", "18px");
    const after = await alignment(page, expect);
    assert.equal(after.x, before.x);
    assert.equal(after.width, before.width);
  });
  await run(
    "S03",
    async (page) => {
      const before = await alignment(page, expect);
      assert((await parent(page).boundingBox()).width <= 280);
      await disclosure(page).click();
      await page.mouse.move(900, 400);
      await expect(related(page)).toHaveCount(0);
      await expect(disclosure(page)).toHaveAttribute("aria-expanded", "false");
      assert.equal((await alignment(page, expect)).x, before.x);
    },
    "narrow",
  );
  await run("S04", async (page) => {
    await disclosure(page).press("ArrowLeft");
    await expect(related(page)).toHaveCount(0);
    await disclosure(page).press("ArrowRight");
    await expect(disclosure(page)).toBeFocused();
    await expect(related(page)).toHaveCount(2);
    await expect(list(page).locator('[aria-current="page"]')).toContainText(
      "Knock Twice pilot",
    );
    await expect(unread(page)).toBeVisible();
  });
  await run("S05", async (page) => {
    await search(page, "legend contrast");
    await expect(list(page).locator("[data-sidebar-thread-id]")).toHaveCount(2);
    await expect(parent(page)).toBeVisible();
    await expect(related(page).locator("[data-thread-title]")).toHaveText(
      "Map legend contrast",
    );
  });
  await run("S06", async (page) => {
    await disclosure(page).click();
    const field = await search(page, "Earlier tile");
    await expect(related(page)).toHaveCount(1);
    await field.fill("");
    await expect(disclosure(page)).toHaveAttribute("aria-expanded", "false");
    await expect(related(page)).toHaveCount(0);
    await disclosure(page).click();
    await field.fill("legend contrast");
    await expect(related(page)).toHaveCount(1);
    await field.fill("");
    await expect(related(page)).toHaveCount(2);
  });
  await run("S07", async (page) => {
    await search(page, "no such conversation");
    await expect(list(page).getByText("No matches")).toBeVisible();
    await expect(list(page).locator("[data-sidebar-thread-id]")).toHaveCount(0);
  });
  await run("S12", async (page) => {
    const rows = list(page).locator("[data-sidebar-thread-id]");
    await expect(parent(page)).toBeVisible();
    const initial = await rows.allTextContents();
    await parent(page).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Mark read" }).click();
    await expect(unread(page)).toHaveCount(0);
    assert.deepEqual(await rows.allTextContents(), initial);
    await parent(page).click({ button: "right" });
    await expect(
      page.getByRole("menuitem", { name: "Mark unread" }),
    ).toBeInViewport({ ratio: 0.99 });
  });
}
