import assert from "node:assert/strict";
import { checkRequests } from "./request-cases.mjs";

const sentry = 1;

const upload = 6;

const question = "Omnyo Sentry Auto-Solve";

const sentryPrompt = "Should I add a regression test and prepare a fix?";

const followUp = "Should I include the edge cases in the next check?";

const decision = (page) =>
  page.getByRole("region", { name: "Needs you", exact: true });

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

  const editor = page.getByRole("textbox", {
    name: /^(Your answer|Ask a follow-up)$/,
  });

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
  await adaptiveCases(run, expect);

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

  await check(
    "I01",
    async ({ list, row, group, ids, history, editor }, page) => {
      const prompt = decision(page).getByRole("heading", {
        name: sentryPrompt,
      });

      await expect(prompt).toBeVisible();
      await expect(prompt).toHaveCSS("font-size", "20px");
      await expect(history).not.toContainText(sentryPrompt);
      await expect(history).toContainText("I found 12 crashes");
      await expect(editor).toHaveAccessibleName("Your answer");
      await expect(group("Needs you").locator(".op-group-count")).toHaveText(
        "3",
      );
      await expect(
        row(sentry).locator("[data-icon=CircleQuestion]"),
      ).toBeVisible();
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
    },
  );
  await check(
    "I02",
    async ({ action, editor, history, row, group, list }, page) => {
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
      await expect(history).toContainText(sentryPrompt);
      await expect(decision(page)).toHaveCount(0);
      await expect(group("Needs you").locator(".op-group-count")).toHaveText(
        "2",
      );
      await expect(editor).toHaveValue(draft);
      assert(await timeline.evaluate((element) => element.isConnected));
      assert(await field.evaluate((element) => element.isConnected));
    },
  );
  await check("I03", async ({ row, group, action, history }, page) => {
    await action("Yes, go ahead").click();
    await action("Ask again").click();
    await expect(group("Needs you").getByText(question)).toBeVisible();
    await expect(decision(page)).toContainText(followUp);
    await expect(history).not.toContainText(followUp);
    await action("No, leave it as is").click();
    await expect(row(sentry)).toHaveAttribute("data-status", "Results");
    await expect(group("Bots").getByText(question)).toBeVisible();
    await expect(history).toContainText(followUp);
    await expect(history).toContainText("Left unchanged at your request.");
    await expect(decision(page)).toHaveCount(0);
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
    const projects = page.locator("[data-testid=sidebar-project-switcher]");
    await editor.fill("Preserve during project changes.");
    await projects.click();
    await page.getByRole("menuitem", { name: /\bAtlas\b/ }).click();
    await expect(row(sentry)).toHaveCount(0);
    assert.deepEqual(await ids(), [upload, 4]);
    await tab("Bots").click();
    assert.deepEqual(await ids(), [4]);
    await projects.click();
    await page.getByRole("menuitem", { name: /^All projects/ }).click();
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
      .getByRole("button", { name: "Archive chat", exact: true })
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

  for (const id of ["I11", "I12"]) {
    await run(
      id,
      async (page) => {
        const panel = decision(page);
        const { action, editor } = inbox(page);
        await expect(panel).toBeInViewport({ ratio: 0.99 });
        await expect(panel.getByRole("heading")).toHaveText(sentryPrompt);
        await expect(editor).toBeInViewport({ ratio: 0.99 });
        await expect(
          panel.getByRole("button", { name: "Open sidebar" }),
        ).toBeInViewport();

        for (const name of ["Yes, go ahead", "No, leave it as is"]) {
          const answer = action(name);
          await expect(answer).toBeInViewport({ ratio: 0.99 });
          await answer.tap({ trial: true });
          assert(
            await answer.evaluate(
              (el) =>
                el.clientHeight >= 42 && el.scrollWidth <= el.clientWidth + 1,
            ),
          );
        }

        if (id === "I12") {
          await action("Yes, go ahead").tap();
          await expect(panel).toHaveCount(0);
          await action("Ask again").tap();
          await expect(panel).toContainText(followUp);
          await expect(panel).toBeInViewport({ ratio: 0.99 });
        }
      },
      "inbox",
    );
  }

  await check("I13", async ({ action, editor, history, row }, page) => {
    const draft = "Yes, go ahead.";
    await editor.fill(draft);
    await action("Yes, go ahead").focus();
    await page.keyboard.press("Enter");
    await expect(row(sentry)).toHaveAttribute("data-status", "Working");
    await expect(editor).toBeFocused();
    await expect(editor).toHaveValue(draft);
    await expect(history).toContainText(draft);
    await action("Fail").click();
    await expect(decision(page)).toHaveCount(0);
    await expect(action("Retry")).toBeInViewport();
    await expect(editor).toHaveValue(draft);
  });

  await check("I14", async ({ row, action, editor, history }, page) => {
    await row(upload).click();
    const card = decision(page);
    const prompt = "Should retries include large files?";
    await expect(card).toContainText(prompt);
    await expect(history).not.toContainText(prompt);
    await editor.fill("Only over Wi-Fi.");
    await page
      .getByRole("button", { name: "Archive chat", exact: true })
      .click();
    await expect(card).toHaveCount(0);
    await expect(history).toContainText(prompt);
    await action("Restore").click();
    await expect(card).toContainText(prompt);
    await expect(history).not.toContainText(prompt);
    await expect(editor).toHaveValue("Only over Wi-Fi.");
  });
}

async function adaptiveCases(run, expect) {
  function sample(id, scenario, check) {
    return run(
      id,
      async (page, capture) => {
        const view = inbox(page);
        const panel = page.locator("[data-flow-actions]").first();
        await expect(panel).toBeInViewport({ ratio: 0.99 });
        await expect(view.history).toBeVisible();

        const bounds = await panel.evaluate((el) => {
          const top = el
            .closest("[data-scroll-footer]")
            .getBoundingClientRect().top;

          const messages = [
            ...document.querySelectorAll("[data-message-column]"),
          ];

          return {
            height: el.offsetHeight,
            chat: top / innerHeight,
            visible: messages.some((item) => {
              const rect = item.getBoundingClientRect();

              return rect.bottom > 12 && rect.top < top - 12;
            }),
          };
        });

        assert(
          bounds.chat >= 0.25 && bounds.visible,
          "Chat context should remain visible " + JSON.stringify(bounds),
        );
        await check({ ...view, page, panel, capture, height: bounds.height });
      },
      scenario,
    );
  }

  await checkRequests(sample, expect);

  await sample("I15", "optional", async ({ height, panel, page }) => {
    assert(height < 58);
    await expect(panel).toContainText("Optional");
    await expect(
      page.getByRole("button", { name: "Queue message in mockup" }),
    ).toBeVisible();
  });
  await sample("I16", "permission", async ({ page, action, history }) => {
    await page
      .getByRole("textbox", { name: "Ask about this command" })
      .fill("Is this a local test?");
    await page.keyboard.press("Enter");
    await expect(history).toContainText("Is this a local test?");
    await expect(action("Allow once")).toBeEnabled();
    await expect(decision(page)).toContainText("captions.test.ts");
  });
  await sample(
    "I17",
    "choices",
    async ({ page, action, editor, history, capture }) => {
      await capture();
      await editor.fill("Are these sections searchable?");
      await editor.press("Enter");
      await expect(history).toContainText("Are these sections searchable?");
      await expect(decision(page).getByRole("radio")).toHaveCount(3);
      await expect(action("Next")).toBeDisabled();
    },
  );
  await sample("I18", "choices", async ({ page, action, row, editor }) => {
    await editor.fill("Keep search visible.");
    const choice = decision(page).getByRole("radio", { name: /Sidebar/ });
    await choice.click();
    await action("Next").click();
    await action("Models").click();
    await action("Machines").click();
    await row(1).click();
    await row(20).click();
    await expect(action("Models")).toHaveAttribute("aria-pressed", "true");
    await action("Back").click();
    await expect(choice).toHaveAttribute("aria-checked", "true");
    await action("Next").click();
    await expect(action("Machines")).toHaveAttribute("aria-pressed", "true");
    await expect(editor).toHaveValue("Keep search visible.");
  });
  await sample("I19", "plan", async ({ panel, height, action }) => {
    assert(height > 200);
    await expect(panel.getByRole("listitem")).toHaveCount(3);
    await expect(action("Approve plan")).toBeInViewport();
  });
  await sample(
    "I20",
    "plan",
    async ({ page, panel, editor, action, history }) => {
      const transcript = await history.elementHandle();
      await editor.fill("Only over Wi-Fi.");
      await action("Minimize request").focus();
      await page.keyboard.press("Escape");
      await expect(action("Review")).toBeFocused();
      assert(await panel.evaluate((el) => el.offsetHeight < 68));
      await action("Review").click();
      await expect(action("Minimize request")).toBeFocused();
      await expect(editor).toHaveValue("Only over Wi-Fi.");
      await action("Minimize request").click();
      assert(await transcript.evaluate((el) => el.isConnected));
    },
  );
  await sample("I21", "choices", async ({ page, action, editor, history }) => {
    await editor.fill("Separate draft");
    await decision(page).getByRole("radio", { name: "One page" }).click();
    await action("Next").click();
    await action("Keyboard shortcuts").click();
    await action("Send answers").click();
    await expect(history).toContainText("Layout — One page");
    await expect(history).toContainText("Quick access — Keyboard shortcuts");
    await expect(editor).toHaveValue("Separate draft");
    await expect(action("Finish")).toBeVisible();
  });
  await sample("I22", "choices", async ({ page, action }) => {
    const choice = decision(page).getByRole("radio", { name: "Top tabs" });
    await choice.tap();
    await action("Next").tap();
    await action("Back").tap();
    await expect(choice).toHaveAttribute("aria-checked", "true");
  });
  await sample("I23", "plan", async ({ page, panel, action }) => {
    await panel.getByText("Resume on Wi-Fi").tap();
    await expect(panel.getByText(/Check the file fingerprint/)).toBeVisible();
    await expect(panel.locator("details[open]")).toBeInViewport({
      ratio: 0.99,
    });
    await expect(action("Approve plan")).toBeInViewport();
    await expect(decision(page)).toBeInViewport({ ratio: 0.99 });
  });
  await sample("I24", "permission", async ({ page, panel, action }) => {
    const code = panel.locator("code");
    await expect(code).toBeInViewport({ ratio: 0.99 });
    await page.getByRole("textbox", { name: "Ask about this command" }).tap();
    await expect(action("Review")).toBeInViewport();
    await expect(
      page.getByRole("group", { name: "Reply controls" }),
    ).toBeVisible();
    await action("Review").tap();
    await expect(action("Deny")).toBeInViewport();
    await expect(code).toBeInViewport({ ratio: 0.99 });
  });
  await sample("I25", "choices", async ({ page, action }) => {
    await decision(page).getByRole("radio", { name: "One page" }).tap();
    await action("Next").tap();
    await action("Models").tap();
    await expect(action("Send answers")).toBeInViewport();
  });
  await sample("I26", "retry", async ({ action, page, history }) => {
    await expect(page.locator('[data-flow-status="Failed"]')).toBeInViewport();
    await expect(history).toContainText("timed out");
    await action("Retry").click();
    await action("Fail").click();
    await expect(action("Retry")).toBeInViewport();
  });
}
