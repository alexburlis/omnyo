import assert from "node:assert/strict";

const button = (page, name) => page.getByRole("button", { name, exact: true });

const field = (page) => page.getByRole("textbox", { name: "Ask a follow-up" });

const tool = (page, kind) => page.locator('[data-tool="' + kind + '"]');

const summary = (page, label) => page.locator('[data-summary="' + label + '"]');

const queue = (page) => page.getByRole("group", { name: "Queued replies" });

const row = (page, id) =>
  page.locator(
    '[data-flow-list="Chats"] [data-sidebar-thread-id="' + id + '"]',
  );

const longDraft = Array.from(
  { length: 28 },
  (_, index) => "Check the timer at width " + (320 + index * 10) + ".",
).join("\n");

const stop = (page) => button(page, "Stop simulated run");

const details = (page) => page.locator(".op-progress-panel");

const selection = (page) =>
  field(page).evaluate((node) => [node.selectionStart, node.selectionEnd]);

const choose = (page, name) =>
  button(page.locator(".op-reply-options"), name).click();

async function attach(page) {
  await tool(page, "add").click();
  await choose(page, "Attach sample image");
}

async function enqueue(page, ...values) {
  for (const value of values) {
    await field(page).fill(value);
    await field(page).press("Enter");
  }
}

async function finish(page) {
  await summary(page, "Glance").click();
  await button(page, "Finish preview").click();
}

async function verifyRecordingWidth(page) {
  const card = page.locator("[data-recording-example]");
  const recording = card.locator(".op-recording");

  const [bounds, controls] = await Promise.all([
    card.boundingBox(),
    recording.boundingBox(),
  ]);

  assert(controls.x >= bounds.x + 16);
  assert(controls.x + controls.width <= bounds.x + bounds.width - 16);
  assert(
    await recording.evaluate(
      (node) => node.scrollWidth <= node.clientWidth + 1,
    ),
  );
}

async function verifyProgress(page, expect, count) {
  const items = page.locator("[data-summary]");
  await expect(items).toHaveCount(count);

  const boxes = await items.evaluateAll((nodes) =>
    nodes.map((node) => {
      const { top, left, width, right } = node.getBoundingClientRect();

      return { top, left, width, right };
    }),
  );

  for (const [index, box] of boxes.entries()) {
    assert.equal(box.top, boxes[0].top);
    assert(box.width > 52);

    if (index) assert(box.left >= boxes[index - 1].right);
  }
}

export async function checkReply(run, expect) {
  await run("P01", async (page) => {
    await verifyProgress(page, expect, 3);
    await expect(field(page)).toHaveValue("");
    await expect(summary(page, "Glance")).toContainText("Ready for review");
  });
  await run(
    "P02",
    async (page) => {
      await expect(field(page)).toBeVisible();
      await expect(page.locator(".op-summaries")).toHaveCount(0);
    },
    "no-progress",
  );
  await run("P03", async (page) => {
    await row(page, 3).click();
    await verifyProgress(page, expect, 1);
    await expect(summary(page, "Glance")).toContainText("Working");
  });
  await run("P04", async (page) => {
    await summary(page, "Glance").click();
    await expect(details(page)).toContainText(
      "12 checks passed across three window sizes",
    );
    await expect(button(page, "View recording overlay")).toBeInViewport();
  });
  await run("P05", async (page) => {
    await summary(page, "Goal").click();
    await button(page, "Pause goal").click();
    await expect(details(page)).toContainText("Paused");
    await expect(summary(page, "Goal")).toHaveAccessibleName(/paused/);
  });
  await run("P06", async (page) => {
    await field(page).fill("Leave my cursor here");
    await field(page).evaluate((node) => node.setSelectionRange(0, 0));
    const before = await selection(page);
    await summary(page, "Goal").click();
    await button(page, "Pause goal").click();
    await button(page, "Resume goal").click();
    await expect(details(page)).toContainText("In progress");
    assert.deepEqual(await selection(page), before);
  });
  await run("P07", async (page) => {
    await summary(page, "To-dos").click();
    await expect(button(page, "Fit the waveform")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(button(page, "Check narrow widths")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await expect(summary(page, "To-dos")).toHaveAccessibleName(
      /1 of 2 complete/,
    );
  });
  await run("P08", async (page) => {
    await summary(page, "To-dos").click();
    await button(page, "Fit the waveform").click();
    await expect(summary(page, "To-dos")).toHaveAccessibleName(
      /Fit the waveform · 0 of 2 complete/,
    );
  });
  await run("P09", async (page) => {
    await summary(page, "To-dos").click();
    await button(page, "Check narrow widths").click();
    await expect(summary(page, "To-dos")).toHaveAccessibleName(
      /All tasks done · 2 of 2 complete/,
    );
    await expect(details(page).locator('[aria-pressed="true"]')).toHaveCount(2);
  });
  await run("P10", async (page) => {
    await summary(page, "Glance").click();
    await summary(page, "Goal").click();
    await expect(details(page)).toHaveCount(1);
    await expect(button(page, "Pause goal")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(summary(page, "Goal")).toBeFocused();
    await expect(details(page)).toHaveCount(0);
  });
  await run(
    "P11",
    async (page) => {
      await verifyRecordingWidth(page);
      await verifyProgress(page, expect, 3);
      await expect(
        summary(page, "To-dos").locator(".op-metric"),
      ).toBeInViewport();
      await expect(stop(page)).toBeInViewport();
    },
    "working",
  );
  await run("P12", async (page) => {
    await summary(page, "Glance").click();
    await button(page, "View recording overlay").click();
    await expect(page.locator("[data-recording-example]")).toBeInViewport();
    await expect(details(page)).toHaveCount(0);
  });
  await run("P13", async (page) => {
    await button(page, "Pause preview").click();
    await button(page, "Expand preview").click();
    const modal = page.getByRole("dialog", { name: "Recording overlay" });
    await expect(button(modal, "Resume preview")).toBeInViewport();
    await expect(button(modal, "End recording preview")).toBeInViewport();
  });
  await run("P14", async (page) => {
    await verifyRecordingWidth(page);
    await button(page, "Pause preview").click();
    await button(page, "Resume preview").click();
    await button(page, "End recording preview").click();
    await button(page, "Restart preview").click();
    await button(page, "Expand preview").click();
    await expect(
      page.getByRole("dialog", { name: "Recording overlay" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(
      page.getByRole("dialog", { name: "Recording overlay" }),
    ).toHaveCount(0);
    await expect(button(page, "Expand preview")).toBeInViewport();
  });
  await run("P15", async (page) => {
    await page.locator('[data-timeline-row-id="a-screen"] summary').click();

    for (const size of ["1440 × 900", "1024 × 768", "390 × 844"])
      await expect(
        page.getByText(size, { exact: false }).first(),
      ).toBeVisible();
  });
  await run("P16", async (page) => {
    await verifyProgress(page, expect, 3);
    const editor = await page.locator(".op-reply-editor").boundingBox();
    const strip = await page.locator(".op-summaries").boundingBox();
    assert(editor.width > 1260);
    assert.equal(strip.width, editor.width);
    assert.equal(strip.x, editor.x);
  });
  await run("R01", async (page) => {
    await field(page).fill(longDraft);
    assert(
      await field(page).evaluate(
        (node) => node.scrollHeight > node.clientHeight,
      ),
    );
    await expect(tool(page, "more")).toBeInViewport();
  });
  await run("R02", async (page) => {
    const text = "\nCheck the timer";
    await field(page).fill(text);
    await field(page).press("Shift+ArrowLeft");
    const before = await selection(page);
    await button(page, "Expand editor").click();
    await tool(page, "model").click();
    await choose(page, "6.3-Astra Ultra");
    await expect(field(page)).toBeFocused();
    await expect(field(page)).toHaveValue(text);
    assert.deepEqual(await selection(page), before);
  });
  await run("R03", async (page) => {
    await field(page).fill("Use this screenshot");
    await attach(page);

    if (await tool(page, "permissions").isVisible())
      await tool(page, "permissions").click();
    else {
      await tool(page, "more").click();
      await choose(page, "Ask for approval");
    }

    await choose(page, "Read only");
    await expect(tool(page, "permissions")).toHaveAttribute(
      "aria-label",
      /Read only/,
    );
    await expect(button(page, "Remove sample image")).toBeVisible();
    await expect(field(page)).toHaveValue("Use this screenshot");
  });
  await run("R04", async (page) => {
    await field(page).fill("Then review.");
    await field(page).evaluate((node) => node.setSelectionRange(0, 0));
    await tool(page, "add").click();
    await choose(page, "Insert sample text");
    await expect(field(page)).toBeFocused();
    await expect(field(page)).toHaveValue(
      "Compare the recording overlay at 390px and 768px. Then review.",
    );
  });
  await run("R05", async (page) => {
    await tool(page, "more").click();
    const options = page.locator(".op-reply-options");

    for (const name of [
      "Fast mode",
      "Mac Pro",
      "main",
      "Ask for approval",
      "Voice input",
    ])
      await expect(button(options, name)).toBeVisible();
    await expect(options).toBeInViewport();
  });
  await run("R06", async (page) => {
    await tool(page, "model").click();
    await choose(page, "6.3-Astra Medium");
    await tool(page, "speed").click();
    await row(page, 3).click();
    await row(page, 2).click();
    await expect(tool(page, "model")).toHaveAttribute("aria-label", /Medium/);
    await expect(tool(page, "speed")).toHaveAttribute("aria-pressed", "false");
  });
  await run("R07", async (page) => {
    await field(page).fill("   ");
    await field(page).press("Enter");
    await expect(field(page)).toHaveValue("   ");
    await expect(button(page, "Send in mockup")).toBeDisabled();
    await expect(stop(page)).toHaveCount(0);
  });
  await run("R08", async (page) => {
    await field(page).fill("録音");
    await field(page).dispatchEvent("keydown", {
      key: "Enter",
      code: "Enter",
      isComposing: true,
    });
    await expect(field(page)).toHaveValue("録音");
    await expect(stop(page)).toHaveCount(0);
  });
  await run("R09", async (page) => {
    await tool(page, "machine").click();
    await choose(page, "Shilu Macbook Pro");
    await tool(page, "branch").click();
    await choose(page, "launcher/dock");
    await button(page, "Chat details").click();
    const info = page.locator("[data-chat-details]");

    for (const [kind, value] of [
      ["machine", "Shilu Macbook Pro"],
      ["branch", "launcher/dock"],
    ]) {
      await expect(info).toContainText(value);
      await expect(tool(page, kind)).toContainText(value);
    }
  });
  await run("R10", async (page) => {
    await tool(page, "context").click();
    await expect(
      page.getByText("29% used in this sample chat."),
    ).toBeInViewport();
  });
  await run("R11", async (page) => {
    await field(page).fill("Recording details");
    await attach(page);
    await button(page, "Expand editor").click();
    await row(page, 3).click();
    await expect(field(page)).toHaveValue("");
    await expect(button(page, "Remove sample image")).toHaveCount(0);
    await field(page).fill("Map details");
    await row(page, 2).click();
    await expect(field(page)).toHaveValue("Recording details");
    await expect(button(page, "Restore editor size")).toBeVisible();
    await expect(button(page, "Remove sample image")).toBeVisible();
  });
  await run(
    "R12",
    async (page) => {
      await field(page).fill("LongToken".repeat(90));
      await button(page, "Chat details").click();
      const info = page.locator("[data-chat-details]");
      await expect(info).toContainText("RecordingOverlay".repeat(12));

      for (const item of [info, field(page)])
        assert(await item.evaluate((n) => n.scrollWidth <= n.clientWidth + 1));
    },
    "long-title",
  );
  await run("R13", async (page) => {
    const literal = '<button id="sample-button">Click</button> & "quotes"';
    await field(page).fill(literal);
    await field(page).press("Enter");
    await expect(
      page.locator(".op-transcript").getByText(literal, { exact: true }),
    ).toBeVisible();
    await expect(page.locator("#sample-button")).toHaveCount(0);
  });

  const busy = (id, fn) => run(id, fn, "working");
  await busy("Q01", async (page) => {
    await expect(summary(page, "Glance")).toHaveAccessibleName(
      /Checking the preview/,
    );
    await expect(stop(page)).toBeInViewport();
    await expect(button(page, "Queue message in mockup")).toBeDisabled();
  });
  await busy("Q02", async (page) => {
    await enqueue(page, "First", "Second", "Third", "Fourth", "Last");
    await expect(queue(page).locator("span").last()).toHaveText("Last");
    assert(
      await queue(page).evaluate(
        (n) =>
          n.scrollTop > 0 && n.scrollTop + n.clientHeight >= n.scrollHeight - 1,
      ),
    );
    await expect(button(page, "Queue message in mockup")).toBeInViewport();
  });
  await busy("Q03", async (page) => {
    await enqueue(page, "First", "Second", "Third");
    await button(page, "Remove queued message").nth(1).click();
    await expect(queue(page).locator("span")).toHaveText(["First", "Third"]);
    await expect(field(page)).toBeFocused();
  });
  await busy("Q04", async (page) => {
    await enqueue(page, "Start here", "Then review");
    await field(page).fill("Leave this draft");
    await finish(page);
    await expect(queue(page).locator("span")).toHaveText(["Then review"]);
    await expect(
      page.locator(".op-transcript").getByText("Start here", { exact: true }),
    ).toBeVisible();
    await expect(field(page)).toHaveValue("Leave this draft");
    await expect(stop(page)).toBeVisible();
  });
  await busy("Q05", async (page) => {
    await enqueue(page, "First", "Second");
    await field(page).fill("Pending");
    await stop(page).click();
    const restored = "First\n\nSecond\n\nPending";
    await expect(field(page)).toHaveValue(restored);
    await expect(field(page)).toBeFocused();
    assert.deepEqual(await selection(page), [restored.length, restored.length]);
    await expect(queue(page)).toHaveCount(0);
  });
  await busy("Q06", async (page) => {
    await enqueue(page, "Pending");
    await stop(page).click();
    await expect(field(page)).toHaveValue("Pending");
    await expect(button(page, "Send in mockup")).toBeEnabled();
    await expect(queue(page)).toHaveCount(0);
    await expect(stop(page)).toHaveCount(0);
  });
  await busy("Q07", async (page) => {
    await enqueue(page, "Queued for a narrow screen");
    await attach(page);
    await field(page).fill(longDraft);
    await button(page, "Expand editor").click();
    await summary(page, "Glance").click();
    await expect(button(page, "Finish preview")).toBeInViewport();
  });
  await busy("Q08", async (page) => {
    await enqueue(page, "First queued reply");
    await field(page).fill("Pending");
    await row(page, 3).click();
    await expect(field(page)).toHaveValue("");
    await row(page, 2).click();
    await expect(queue(page)).toContainText("First queued reply");
    await expect(field(page)).toHaveValue("Pending");
    await expect(stop(page)).toBeVisible();
  });
  await busy("Q09", async (page) => {
    await finish(page);
    await expect(button(page, "Send in mockup")).toBeVisible();
    await expect(stop(page)).toHaveCount(0);
    await verifyProgress(page, expect, 3);
  });
  await busy("Q10", async (page) => {
    await enqueue(page, "One queued reply");
    await attach(page);
    await field(page).fill(longDraft);
    await button(page, "Expand editor").click();
    await expect(queue(page)).toBeInViewport();
    await expect(button(page, "Remove sample image")).toBeInViewport();
    await expect(stop(page)).toBeInViewport();
    assert(
      await field(page).evaluate(
        (n) => n.scrollHeight - n.clientHeight - n.scrollTop < 2,
      ),
    );
  });
  await run(
    "E08",
    async (page) => {
      await verifyProgress(page, expect, 2);
      await expect(summary(page, "Glance")).toHaveCount(0);
      await expect(summary(page, "Goal")).toBeVisible();
      await expect(summary(page, "To-dos")).toBeVisible();
    },
    "two",
  );
  await run(
    "E09",
    async (page) => {
      await verifyProgress(page, expect, 1);
      await expect(summary(page, "To-dos")).toBeVisible();
    },
    "one",
  );

  const lastTask = (page) =>
    details(page).getByRole("button", { name: /^Verify that the timer/ });

  await run(
    "E10",
    async (page) => {
      await summary(page, "To-dos").click();
      await expect(summary(page, "To-dos")).toHaveAccessibleName(
        /11 of 12 complete/,
      );
      const task = lastTask(page);
      await task.scrollIntoViewIfNeeded();
      await expect(task).toBeInViewport();
      assert((await task.boundingBox()).height > 40);
    },
    "long-tasks",
  );
  await run(
    "E11",
    async (page) => {
      await verifyProgress(page, expect, 2);
      await expect(summary(page, "To-dos")).toHaveCount(0);
    },
    "empty-tasks",
  );
  await run(
    "E23",
    async (page) => {
      await summary(page, "To-dos").click();
      const task = lastTask(page);
      await task.click();
      await expect(task).toHaveAttribute("aria-pressed", "true");
      await expect(task).toBeInViewport();
      await expect(button(page, "Close details")).toBeInViewport();
      await expect(summary(page, "To-dos")).toHaveAccessibleName(
        /12 of 12 complete/,
      );
    },
    "long-tasks",
  );
  await busy("E24", async (page) => {
    await summary(page, "Glance").click();
    await expect(button(page, "Finish preview")).toBeInViewport();
    await page.mouse.click(10, 8);
    await expect(details(page)).toHaveCount(0);
    await expect(stop(page)).toBeInViewport();
  });
}
