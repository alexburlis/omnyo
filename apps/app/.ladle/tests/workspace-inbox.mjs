import assert from "node:assert/strict";

const sentry = 1;

const upload = 6;

const question = "Omnyo Sentry Auto-Solve";

function inbox(page) {
  const list = page.locator("[data-flow-list]");
  const rows = list.locator("[data-sidebar-thread-id]");
  const row = (id) => list.locator('[data-sidebar-thread-id="' + id + '"]');
  const tab = (name) => page.getByRole("tab", { name, exact: true });

  const group = (name) =>
    list.locator("section").filter({
      has: page.getByRole("button", { name: new RegExp("^" + name) }),
    });

  const action = (name) =>
    page
      .locator("[data-flow-actions]")
      .getByRole("button", { name, exact: true });

  const history = page.locator("[data-timeline-row-list='top-level']");
  const editor = page.getByRole("textbox", { name: "Ask a follow-up" });

  const ids = async () => {
    const result = await rows.evaluateAll((items) =>
      items.map((item) => Number(item.dataset.sidebarThreadId)),
    );

    assert.equal(
      new Set(result).size,
      result.length,
      "One row per visible conversation",
    );

    return result;
  };

  return { list, row, rows, tab, group, action, history, editor, ids };
}

export async function checkWorkspaceInbox(run, expect) {
  async function check(id, test) {
    await run(
      id,
      async (page) => {
        const view = inbox(page);
        await expect(view.list).toHaveAttribute("data-flow-list", "Inbox");
        await expect(view.row(sentry)).toHaveAttribute("aria-current", "page");
        await test(view, page);
        await view.ids();
      },
      "inbox",
    );
  }

  await check("I01", async ({ list, row, group, ids }) => {
    const headings = list.locator("section > button[aria-expanded]");
    await expect(headings).toHaveCount(6);

    const names = [
      "Needs you",
      "Bots",
      "Results",
      "Working",
      "Waiting",
      "Shelf",
    ];

    for (const [index, name] of names.entries()) {
      await expect(headings.nth(index)).toContainText(name);
      await expect(headings.nth(index)).toHaveAttribute(
        "aria-expanded",
        String(index < 3),
      );
    }

    await expect(group("Needs you").getByText(question)).toBeVisible();
    await expect(row(sentry).getByText("BOT", { exact: true })).toBeVisible();
    await expect(row(sentry).getByText("now", { exact: true })).toBeVisible();
    await expect(row(upload)).toContainText(
      "Should retries include large files?",
    );
    await expect(row(10)).toHaveAttribute("data-status", "Failed");
    await expect(row(5)).toHaveAttribute("data-unread", "true");
    assert.deepEqual((await ids()).slice(0, 3), [sentry, upload, 10]);
  });
  await check("I02", async ({ action, editor, history, row, group, list }) => {
    const draft = "Keep this note for my next reply.";
    await editor.fill(draft);
    const timeline = await history.elementHandle();
    const field = await editor.elementHandle();
    await action("Yes, go ahead").click();
    await expect(row(sentry)).toHaveAttribute("data-status", "Working");
    await expect(group("Bots").getByText(question)).toBeVisible();
    await expect(list).toHaveAttribute("data-flow-list", "Inbox");
    await expect(row(sentry)).toHaveAttribute("aria-current", "page");
    await expect(history).toContainText("Investigate the new crash");
    await expect(history).toContainText("Yes, go ahead.");
    await expect(editor).toHaveValue(draft);
    assert(await timeline.evaluate((element) => element.isConnected));
    assert(await field.evaluate((element) => element.isConnected));
  });
  await check("I03", async ({ row, group, action, history }) => {
    await action("Yes, go ahead").click();
    await action("Ask again").click();
    await expect(group("Needs you").getByText(question)).toBeVisible();
    await expect(history).toContainText("Should I include the edge cases");
    await action("No, leave it as is").click();
    await expect(row(sentry)).toHaveAttribute("data-status", "Results");
    await expect(group("Bots").getByText(question)).toBeVisible();
    await expect(history).toContainText("Left unchanged at your request.");
    await expect(action("Finish")).toHaveCount(0);
  });
  await check("I04", async ({ row, editor, group, history, action }) => {
    await action("Yes, go ahead").click();
    await row(upload).click();
    await editor.fill("Yes, include large files too.");
    await editor.press("Enter");
    await expect(action("Finish")).toBeVisible();
    await expect(editor).toHaveValue("");
    await group("Working").locator(":scope > button").click();
    await expect(
      group("Working").getByText("Retry failed uploads"),
    ).toBeVisible();
    await expect(history).toContainText("Yes, include large files too.");
    const draft = "Add coverage for interrupted uploads.";
    await editor.fill(draft);
    await expect(row(sentry)).toHaveAttribute("data-status", "Results", {
      timeout: 12000,
    });
    await expect(row(sentry)).toHaveAttribute("data-unread", "true");
    await expect(row(upload)).toHaveAttribute("data-status", "Results", {
      timeout: 12000,
    });
    await expect(row(upload)).toHaveAttribute("data-unread", "false");
    await expect(
      group("Results").getByText("Retry failed uploads"),
    ).toBeVisible();
    await expect(editor).toHaveValue(draft);
    await expect(editor).toBeFocused();
    await row(sentry).click();
    await expect(row(sentry)).toHaveAttribute("data-unread", "false");
    await expect(history).toContainText("Finished the checks.");
    await row(upload).click();
    await expect(editor).toHaveValue(draft);
  });
  await check("I05", async ({ row, action, group, history }) => {
    await row(10).click();
    await action("Retry").click();
    await action("Wait").click();
    await expect(group("Bots").getByText("CI failure triage")).toBeVisible();
    await expect(row(10)).toHaveAttribute("data-status", "Waiting");
    await action("Resume").click();
    await action("Fail").click();
    await expect(row(10)).toHaveAttribute("data-status", "Failed");
    await expect(
      group("Needs you").getByText("CI failure triage"),
    ).toBeVisible();
    await action("Retry").click();
    await action("Finish").click();
    await expect(row(10)).toHaveAttribute("data-status", "Results");
    await expect(group("Bots").getByText("CI failure triage")).toBeVisible();
    await expect(history).toContainText("The runner disconnected.");
    await expect(history).toContainText("Finished the checks.");
  });
  await check("I06", async ({ row, group, action, ids, tab }) => {
    await tab("Chats").click();
    const before = await ids();
    await tab("Inbox").click();
    await row(7).click();
    await action("Mark unread").click();
    await expect(row(7)).toHaveAttribute("data-unread", "true");
    await action("Shelve").click();
    await expect(row(7)).toHaveCount(0);
    await group("Shelf").locator(":scope > button").click();
    await expect(row(7)).toHaveAttribute("data-status", "Shelf");
    await expect(row(7)).toHaveAttribute("data-unread", "true");
    await action("Unshelve").click();
    await expect(row(7)).toHaveAttribute("data-status", "Results");
    await action("Mark read").click();
    await tab("Chats").click();
    assert.deepEqual(await ids(), before);
  });
  await check("I07", async ({ row, ids, list, tab, action }) => {
    await tab("Bots").click();
    const before = await ids();
    assert.deepEqual(before, [1, 4, 5, 10, 13, 14]);
    await row(5).click();
    await action("Archive").click();
    await expect(row(5)).toHaveCount(0);
    await list.getByRole("button", { name: /^Archived/ }).click();
    assert.deepEqual(await ids(), [5, 16]);
    await action("Restore").click();
    await expect(row(5)).toHaveCount(0);
    await list.getByRole("button", { name: /^Back to bots/ }).click();
    assert.deepEqual(await ids(), before);
    await tab("Chats").click();
    await expect(row(5)).toHaveCount(0);
    await expect(list.getByText("BOT", { exact: true })).toHaveCount(0);
  });
  await check("I08", async ({ row, tab, ids, editor }, page) => {
    const projects = page.locator("[data-scene-projects]");
    await editor.fill("Preserve during project changes.");
    await projects.click();
    await page.getByRole("menuitem", { name: /\bAtlas\b/ }).click();
    await expect(row(sentry)).toHaveCount(0);
    assert.deepEqual(await ids(), [upload, 4]);
    await tab("Bots").click();
    assert.deepEqual(await ids(), [4]);
    await projects.click();
    await page
      .getByRole("menuitem", { name: "All projects", exact: true })
      .click();
    await expect(row(5)).toBeVisible();
    await expect(row(sentry)).toHaveAttribute("aria-current", "page");
    await expect(editor).toHaveValue("Preserve during project changes.");
  });
  await check(
    "I09",
    async ({ row, editor, history, group, action, tab, ids }) => {
      await row(upload).click();
      const timeline = await history.elementHandle();
      await editor.fill("Check the upload timeout.");
      await editor.press("Enter");
      await expect(group("Working").locator(":scope > button")).toHaveAttribute(
        "aria-expanded",
        "false",
      );
      await expect(row(upload)).toHaveCount(0);
      await expect(history).toContainText("Check the upload timeout.");
      assert(await timeline.evaluate((element) => element.isConnected));
      await action("Fail").click();
      await expect(
        group("Needs you").getByText("Retry failed uploads"),
      ).toBeVisible();
      await action("Retry").click();
      await action("Finish").click();
      await expect(
        group("Results").getByText("Retry failed uploads"),
      ).toBeVisible();
      await tab("Chats").click();
      assert.equal((await ids())[0], upload);
      await expect(row(upload).getByText("now")).toBeVisible();
    },
  );
  await check("I10", async ({ row, tab, ids }, page) => {
    await tab("Chats").click();
    const before = await ids();
    await row(7).click();
    await page
      .getByRole("button", { name: "Archive current chat", exact: true })
      .click();
    await expect(row(7)).toHaveCount(0);
    await page
      .locator("[data-chat-notice]")
      .getByRole("button", { name: "Undo" })
      .click();
    assert.deepEqual(await ids(), before);
    await expect(row(7)).toHaveAttribute("aria-current", "page");
    await expect(row(7)).toHaveAttribute("data-unread", "false");
  });
}
