import assert from "node:assert/strict";

const button = (root, name) => root.getByRole("button", { name, exact: true });

const input = (page) => page.getByLabel("New chat message", { exact: true });

const search = (page) =>
  page.getByRole("combobox", { name: "Search projects or machines" });

const start = (page) => page.locator(".nc-send");

const option = (page, name) => button(page.locator(".nc-menu"), name);

const project = (page, name) => button(page, "Project · " + name);

const host = (page, name) => button(page, "Machine · " + name);

const allProjects = (page) =>
  button(page, "Browse all projects or choose No project");

const model = (page) => page.locator(".nc-model");

const longText = Array.from(
  { length: 28 },
  (_, index) => "Line " + index + " of my draft.",
).join("\n");

const caret = (el) => [el.selectionStart, el.selectionEnd];

async function reachable(locator) {
  assert(
    await locator.evaluate((el) => {
      const rect = el.getBoundingClientRect();

      return (
        rect.width > 0 &&
        rect.height > 0 &&
        rect.left >= 0 &&
        rect.right <= innerWidth + 1 &&
        rect.top >= 0 &&
        rect.bottom <= innerHeight + 1 &&
        el.contains(
          document.elementFromPoint(
            rect.x + rect.width / 2,
            rect.y + rect.height / 2,
          ),
        )
      );
    }),
    "Control must be fully visible and receive input.",
  );
}

export async function checkNewChat(run, expect) {
  async function open(page) {
    await page.keyboard.press("Control+n");
    await expect(input(page)).toBeFocused();
    await expect(start(page)).toBeInViewport({ ratio: 1 });

    const width = await page.locator(".nc-dialog").evaluate((element) => ({
      dialog: element.clientWidth,
      viewport: innerWidth,
      overflow: element.scrollWidth - element.clientWidth,
    }));

    assert(width.overflow <= 1, "New Chat must not scroll horizontally");
    assert(
      Math.abs(width.dialog - Math.min(748, width.viewport - 18)) <= 2,
      "New Chat must use available width up to 748px",
    );
    await reachable(start(page));
  }

  async function test(id, check, scenario) {
    await run(
      id,
      async (page) => {
        await open(page);
        await check(page);
      },
      scenario,
    );
  }

  async function attach(page) {
    await button(page, "Attach a sample image").click();
    await expect(button(page, "Remove sample image")).toBeVisible();
    await expect(input(page)).toBeFocused();
  }

  async function chooseWorkspace(page) {
    await button(page, "Workspace · main").click();
    await option(page, "launcher/dock").click();
    await expect(input(page)).toBeFocused();
    await expect(button(page, "Workspace · launcher/dock")).toBeVisible();
  }

  async function send(page, text) {
    await input(page).fill(text);
    await start(page).click();
    await expect(
      page.getByRole("heading", { name: text.slice(0, 45) }),
    ).toBeVisible();
    await expect(page.locator(".nc-dialog")).toHaveCount(0);
  }

  async function find(page, query) {
    await page.keyboard.press("Control+f");
    await expect(search(page)).toBeFocused();
    await search(page).fill(query);
  }

  await test("N01", async (page) => {
    await expect(start(page)).toBeDisabled();
    await expect(search(page)).toHaveCount(0);
  });
  await test("N02", async (page) => {
    await page.keyboard.type("Map");
    await expect(input(page)).toHaveValue("Map");
    await expect(start(page)).toBeEnabled();
  });
  await test("N03", async (page) => {
    await input(page).fill("   ");
    await page.keyboard.press("Enter");
    await expect(start(page)).toBeDisabled();
  });
  await test("N04", async (page) => {
    await page.keyboard.type("First");
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type("Second");
    await attach(page);
    await expect(input(page)).toHaveValue("First\nSecond");
    assert.deepEqual(await input(page).evaluate(caret), [12, 12]);
  });
  await test("N05", async (page) => {
    await input(page).fill(longText);
    assert(
      await input(page).evaluate((el) => el.scrollHeight > el.clientHeight),
    );
    await reachable(start(page));
  });
  await test("N06", async (page) => {
    await input(page).fill("\nRead me");
    await attach(page);
    await input(page).evaluate((el) => el.setSelectionRange(1, 5));
    await page.keyboard.press("Escape");
    await expect(page.locator(".nc-dialog")).toHaveCount(0);
    await open(page);
    await expect(input(page)).toHaveValue("\nRead me");
    assert.deepEqual(await input(page).evaluate(caret), [1, 5]);
    await expect(button(page, "Remove sample image")).toBeVisible();
  });
  await test("N07", async (page) => {
    await input(page).fill("Select this");
    await page.keyboard.press("Control+Shift+ArrowLeft");
    const [a, b] = await input(page).evaluate(caret);
    assert(a < b);
    await expect(project(page, "Omnyo")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });
  await test("N08", async (page) => {
    await input(page).fill("入力");
    await input(page).dispatchEvent("keydown", {
      key: "Enter",
      isComposing: true,
    });
    await expect(input(page)).toHaveValue("入力");
  });
  await run("N09", async (page) => {
    const opener = button(page, "New chat");
    await opener.click();
    await expect(input(page)).toBeFocused();

    for (const key of ["Tab", "Shift+Tab", "Shift+Tab", "Shift+Tab", "Tab"]) {
      await page.keyboard.press(key);
      await expect(page.locator(".nc-dialog :focus")).toHaveCount(1);
    }

    await page.keyboard.press("Escape");
    await expect(opener).toBeFocused();
  });
  await test("N10", async (page) => {
    await input(page).fill("Keep my work");
    await model(page).click();
    await option(page, "6.3-Astra High").click();
    await expect(input(page)).toBeFocused();
    await expect(input(page)).toHaveValue("Keep my work");
    await expect(model(page)).toHaveAttribute("aria-label", /High/);
  });
  await test("N11", async (page) => {
    await input(page).fill("Hi");
    await button(page, "More chat options").click();
    const last = option(page, "Start chat");
    await last.scrollIntoViewIfNeeded();
    await reachable(last);
  });
  await test("N12", async (page) => {
    await input(page).fill("BeforeAfter");
    await input(page).evaluate((el) => el.setSelectionRange(6, 6));
    await button(page, "Voice input").click();
    await option(page, "Insert sample transcript").click();
    await expect(input(page)).toHaveValue(/^Before Try pausing.*\. After$/);
    await expect(input(page)).toBeFocused();
  });
  await test("N13", async (page) => {
    await input(page).fill("Keep this");
    await attach(page);
    await button(page, "Remove sample image").click();
    await expect(input(page)).toBeFocused();
    await expect(input(page)).toHaveValue("Keep this");
    await expect(page.locator(".nc-file")).toHaveCount(0);
  });
  await run("N14", async (page) => {
    const reply = page.getByLabel("Ask a follow-up", { exact: true });
    await reply.fill("Follow-up");
    await open(page);
    await input(page).fill("Separate");
    await page.keyboard.press("Escape");
    await expect(reply).toBeFocused();
    await expect(reply).toHaveValue("Follow-up");
  });
  await test(
    "N15",
    async (page) => {
      const labels = page.locator(".nc-choice[aria-pressed=true] .truncate");
      await expect(labels).toHaveCount(2);
      assert(
        await labels.evaluateAll((nodes) =>
          nodes.every(
            (el) =>
              el.clientWidth < el.scrollWidth &&
              el.parentElement.scrollWidth <= el.parentElement.clientWidth,
          ),
        ),
      );
    },
    "long-names",
  );

  await test("D01", async (page) => {
    await allProjects(page).click();
    await expect(search(page)).toBeFocused();
    await expect(
      page.getByRole("option", { name: "Project · No project" }),
    ).toHaveCount(1);
    await expect(input(page)).toBeVisible();
  });
  await test("D02", async (page) => {
    await find(page, "a");
    await expect(
      page.getByRole("option", { name: "Project · Atlas" }),
    ).toContainText("Project");
    await expect(
      page.getByRole("option", { name: "Machine · Mac Pro" }),
    ).toContainText("Machine");
  });
  await test("D03", async (page) => {
    await input(page).fill("Test");
    await find(page, "not-found-in-fixture");
    await page.keyboard.press("Enter");
    await expect(page.getByText("No projects or machines found")).toBeVisible();
    await expect(input(page)).toHaveValue("Test");
  });
  await test("D04", async (page) => {
    await find(page, "Atlas");
    await button(page, "Clear search").click();
    await expect(search(page)).toHaveValue("");
    await page.keyboard.press("Escape");
    await expect(input(page)).toBeFocused();
    await expect(search(page)).toHaveCount(0);
  });
  await test("D05", async (page) => {
    await allProjects(page).click();
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Enter");
    await expect(project(page, "No project")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(page.locator(".nc-workspace")).toHaveCount(0);
  });
  await test("D06", async (page) => {
    await project(page, "Atlas").click();
    await host(page, "Shilu Macbook Pro").click();

    for (const row of [
      project(page, "Atlas"),
      host(page, "Shilu Macbook Pro"),
    ]) {
      await expect(row).toHaveAttribute("aria-pressed", "true");
    }

    await expect(input(page)).toBeFocused();
  });
  await test("D07", async (page) => {
    await host(page, "3090 Fedora · Needs setup").click();
    await expect(page.locator(".nc-menu")).toContainText("needs project setup");
    await expect(
      page.locator('[aria-label="Machine · Mac Pro"]'),
    ).toHaveAttribute("aria-pressed", "true");
  });
  await test("D08", async (page) => {
    await input(page).fill("Keep this");
    await find(page, "Fedora");
    await page.keyboard.press("Enter");
    await expect(page.locator(".nc-menu")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(search(page)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(input(page)).toBeFocused();
    await expect(input(page)).toHaveValue("Keep this");
  });
  await test("D09", async (page) => {
    await chooseWorkspace(page);
    await host(page, "Shilu Macbook Pro").click();
    await expect(button(page, "Workspace · main")).toBeVisible();
    await host(page, "Mac Pro").click();
    await expect(button(page, "Workspace · launcher/dock")).toBeVisible();
  });
  await test("D10", async (page) => {
    await button(page, "Choose machine").click();
    await button(page, "Workspace · main").click();
    await reachable(option(page, "New worktree"));
  });
  await test("D11", async (page) => {
    await project(page, "Omnyo").focus();
    await page.keyboard.press("ArrowRight");
    await expect(host(page, "Mac Pro")).toBeFocused();
  });
  await test("D12", async (page) => {
    await chooseWorkspace(page);
    await host(page, "Shilu Macbook Pro").click();
    await chooseWorkspace(page);
    await model(page).click();
    await option(page, "6.3-Astra Medium").click();
    await button(page, "Fast mode").click();

    for (const [label, value] of [
      ["Mode Chat", "Plan"],
      ["Permissions Ask for approval", "Read only"],
    ]) {
      await button(page, "More chat options").click();
      await option(page, label).click();
      await option(page, value).click();
      await expect(input(page)).toBeFocused();
    }

    await send(page, "Review the layout");

    const tool = (name) =>
      page.locator('[data-tool-id="' + name + '"] button').first();

    await expect(tool("Model")).toHaveAttribute("aria-label", /Medium/);

    for (const [name, value] of [
      ["Permissions", /Read only/],
      ["Machine", /Shilu Macbook Pro/],
      ["Branch", /launcher\/dock/],
      ["Session options", /Plan/],
      ["Fast mode", /false/],
    ]) {
      const trigger = tool(name);

      if (
        !(await trigger.isVisible()) &&
        (await tool("More").getAttribute("aria-expanded")) !== "true"
      )
        await tool("More").click();

      if (name === "Permissions")
        await expect(trigger).toHaveAttribute("aria-label", value);
      else if (name === "Fast mode")
        await expect(trigger).toHaveAttribute("aria-pressed", value);
      else await expect(trigger).toContainText(value);
    }
  });
  await test("D13", async (page) => {
    await project(page, "No project").click();
    await send(page, "Start without scope");
    await page.locator('[data-tool-id="More"] button').click();
    await expect(
      page.getByText("Customize toolbar…", { exact: true }),
    ).toBeVisible();
    await expect(page.locator('[data-tool-id="Branch"]')).toHaveCount(0);
  });
  await test("D14", async (page) => {
    await page.keyboard.press("Control+k");
    await option(page, "Search projects or machines").click();
    await expect(search(page)).toBeFocused();
    await page.keyboard.type("machine shilu");
    await page.keyboard.press("Enter");
    await expect(host(page, "Shilu Macbook Pro")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });
  await test("D15", async (page) => {
    await input(page).fill(longText);
    await attach(page);
    await button(page, "Choose machine").click();
    await host(page, "Shilu Macbook Pro").click();
    await reachable(host(page, "Shilu Macbook Pro"));
    await reachable(start(page));
  });
  await test("D16", async (page) => {
    const size = page.viewportSize();
    await host(page, "Shilu Macbook Pro").click();
    await page.setViewportSize({ width: 390, height: 700 });
    await expect(button(page, "Choose machine")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await page.setViewportSize(size);
    await expect(host(page, "Shilu Macbook Pro")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  await test(
    "E01",
    async (page) => {
      await input(page).fill("Work while loading");
      await expect(start(page)).toBeDisabled();
      await expect(page.getByText("Finding available machines…")).toBeVisible();
    },
    "loading",
  );
  await test(
    "E02",
    async (page) => {
      await input(page).fill("Hold the draft");
      await button(page, "Show results").click();
      await expect(input(page)).toHaveValue("Hold the draft");
      await expect(host(page, "Shilu Macbook Pro")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await expect(start(page)).toBeEnabled();
    },
    "loading",
  );

  for (const id of ["E03", "E04"]) {
    await test(
      id,
      async (page) => {
        await input(page).fill("Later");
        await page.keyboard.press("Enter");
        await expect(start(page)).toBeDisabled();
        await expect(page.getByText("No machines online")).toBeVisible();

        if (id === "E04") {
          await button(page, "Retry").click();
          await expect(input(page)).toBeFocused();
          await expect(input(page)).toHaveValue("Later");
          await expect(start(page)).toBeEnabled();
        }
      },
      "offline",
    );
  }

  await test(
    "E05",
    async (page) => {
      await expect(project(page, "No project")).toHaveAttribute(
        "aria-pressed",
        "true",
      );
      await expect(page.locator(".nc-workspace")).toHaveCount(0);
      await send(page, "First draft");
    },
    "no-projects",
  );

  for (const id of ["E06", "E07"]) {
    await test(
      id,
      async (page) => {
        await input(page).fill("Only once");
        await attach(page);
        await start(page).click();
        await expect(page.locator(".nc-error")).toBeVisible();
        await expect(input(page)).toHaveValue("Only once");
        await expect(page.locator(".nc-file")).toBeVisible();

        if (id === "E07") {
          await button(page, "Retry").click();
          await expect(
            page.getByRole("heading", { name: "Only once" }),
          ).toBeVisible();
          await expect(
            page
              .locator("[data-flow-list=Chats] [data-thread-title]")
              .filter({ hasText: "Only once" }),
          ).toHaveCount(1);
          await expect(
            page.getByRole("button", {
              name: "recording-overlay.png",
              exact: true,
            }),
          ).toBeVisible();
        }
      },
      "send-error",
    );
  }

  await test("E16", async (page) => {
    await input(page).fill(longText);
    await button(page, "Choose machine").click();
    await host(page, "Shilu Macbook Pro").click();
    await reachable(start(page));
    await start(page).click();
    await expect(page.getByRole("dialog", { name: "New chat" })).toHaveCount(0);

    const sheet = page
      .locator('[role="dialog"]')
      .filter({ has: page.locator(".nc-dialog") });

    await expect(sheet).toHaveAttribute("data-state", "closed");
    await expect(sheet).toHaveAttribute("inert", "");
    await expect(sheet).toHaveCSS("opacity", "0");

    const timeline = page.locator(
      "[data-timeline-row-list='top-level']:visible",
    );

    await expect(timeline).toContainText("Line 0 of my draft");
    await timeline.getByText("Show more", { exact: true }).click();
    await expect(timeline).toContainText("Line 27 of my draft");
    const dock = page.locator("[data-workspace-footer]:visible");
    await expect(dock).toHaveCSS("background-color", "rgb(14, 14, 16)");
    await reachable(button(page, "Ask again"));
    await expect(button(page, "Queue message in mockup")).toBeInViewport();
  });
}
