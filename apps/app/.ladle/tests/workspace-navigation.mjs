import assert from "node:assert/strict";

export async function checkWorkspaceNavigation(run, expect) {
  const btn = (p, name) => p.getByRole("button", { name, exact: true });
  const row = (p, id) => p.locator('[data-sidebar-thread-id="' + id + '"]');

  const active = (p, id) =>
    expect(row(p, id)).toHaveAttribute("aria-current", "page");

  const input = (p) => p.getByLabel("Ask a follow-up", { exact: true });

  const viewport = (p) =>
    p.locator("[data-thread-window]:visible [data-page-scroll-viewport]");

  const archived = (p) =>
    p
      .getByRole("button", { name: /^Archived/ })
      .first()
      .click();

  const header = (p) => p.locator("h1").first();

  async function project(p) {
    await p.locator("[data-testid=sidebar-project-switcher]").click();
    await p.getByRole("menuitem", { name: /Studio/ }).click();
    await expect(
      p.getByText("No chats in this project", { exact: false }),
    ).toBeVisible();
  }

  async function archive(p, id) {
    await row(p, id).click({ button: "right" });
    await p.getByRole("menuitem", { name: "Archive", exact: true }).click();
  }

  async function send(p) {
    await p
      .getByLabel("New chat message", { exact: true })
      .fill("Design field notes");
    await btn(p, "Start chat").click();
    await expect(header(p)).toHaveText("Design field notes");
    await expect(
      p.locator("[data-flow-list=Chats] [data-sidebar-thread-id]").first(),
    ).toContainText("Design field notes");
  }

  await run("S08", project);
  await run("S09", async (p) => {
    await row(p, 3).click();
    await row(p, 6).click();
    await btn(p, "Back").click();
    await btn(p, "Back").click();
    await active(p, 2);
    await expect(btn(p, "Forward")).toBeEnabled();
  });
  await run("S10", async (p) => {
    await row(p, 3).click();
    await btn(p, "Back").click();
    await row(p, 6).click();
    await expect(btn(p, "Forward")).toBeDisabled();
    await active(p, 6);
  });
  await run("S11", async (p) => {
    await btn(p, "New chat").click();
    await send(p);
  });
  await run("S13", async (p) => {
    await archive(p, 17);
    await expect(row(p, 17)).toHaveCount(0);
    await expect(row(p, 18)).toBeVisible();
    await active(p, 2);
  });
  await run("S14", async (p) => {
    await row(p, 17).click();
    await active(p, 17);
    await expect(header(p)).toHaveText("Map legend contrast");
    await input(p).fill("Keep this draft");
    await btn(p, "Archive chat").click();
    await btn(p, "Undo").click();
    await active(p, 17);
    await expect(input(p)).toHaveValue("Keep this draft");
  });
  await run("S15", async (p) => {
    await archive(p, 7);
    await archived(p);
    await expect(row(p, 7)).toBeVisible();
  });
  await run("S16", async (p) => {
    await archive(p, 7);
    await btn(p, "New chat").click();
    await expect(p.locator("[data-chat-notice]")).toHaveCount(0);
    await expect(p.locator(".nc-dialog")).toBeVisible();
  });
  await run("S17", async (p) => {
    await btn(p, "Show right panel").click();
    const separator = p.getByRole("separator", { name: "Resize sidebar" });
    await separator.hover();
    await p.mouse.down();
    const start = Number(await separator.getAttribute("aria-valuenow"));
    const bounds = await separator.boundingBox();
    await p.mouse.move(bounds.x + bounds.width / 2 + 420 - start, 300, {
      steps: 5,
    });
    await p.mouse.up();
    await expect(separator).toHaveAttribute("aria-valuenow", "420");
    await separator.press("ArrowLeft");
    await expect(separator).toHaveAttribute("aria-valuenow", "408");
    await p.setViewportSize({ width: 955, height: 750 });
    await btn(p, "Hide right panel").click();
    await expect(btn(p, "Show right panel")).toBeVisible();
  });
  await run("S18", async (p) => {
    await btn(p, "Open sidebar").click();
    await expect(row(p, 2)).toBeInViewport();

    for (let i = 0; i < 5; i++) {
      await p.keyboard.press("Tab");
      assert(
        !(await p.evaluate(
          () =>
            document.activeElement?.closest("[data-app-content-shell]") != null,
        )),
      );
    }
  });
  await run("S19", async (p) => {
    await btn(p, "Open sidebar").click();
    await btn(p, "Search").tap();
    const filter = p.getByLabel("Search chats", { exact: true });
    await expect(filter).toBeFocused();
    await filter.fill("legend contrast");
    await expect(
      p.getByText("Map legend contrast", { exact: true }),
    ).toBeInViewport();
    await expect(row(p, 3)).toBeInViewport();
    await expect(row(p, 2)).toHaveCount(0);
    await btn(p, "Search").tap();
    await expect(filter).toHaveCount(0);
    await row(p, 2).tap();
    await expect(
      p.locator('[data-sidebar="panel"][role="dialog"]'),
    ).toHaveAttribute("inert", "");
    await expect(
      p.locator('[data-sidebar="panel"][role="dialog"]'),
    ).toHaveAttribute("data-state", "closed");
    await expect(input(p)).toBeVisible();
  });

  async function readTop(p) {
    const scroll = viewport(p);
    await expect
      .poll(() => scroll.evaluate((el) => el.scrollHeight - el.clientHeight))
      .toBeGreaterThan(30);
    await scroll.hover();
    await p.mouse.wheel(0, -3000);
    await expect
      .poll(() => scroll.evaluate((el) => el.scrollTop))
      .toBeLessThan(3);
  }

  await run("S20", async (p) => {
    await readTop(p);
    await row(p, 6).click();
    await row(p, 2).click();
    await active(p, 2);
    await expect
      .poll(() => viewport(p).evaluate((el) => el.scrollTop))
      .toBeLessThan(3);
  });
  await run("S21", async (p) => {
    await readTop(p);
    await p.setViewportSize({ width: 1060, height: 563 });
    await expect
      .poll(() => viewport(p).evaluate((el) => el.scrollTop))
      .toBeLessThan(3);
  });
  await run("S22", async (p) => {
    await input(p).fill("Check caption");
    await btn(p, "Hide sidebar").click();
    await btn(p, "Show sidebar").click();
    await active(p, 2);
    await expect(input(p)).toHaveValue("Check caption");
  });
  await run(
    "S23",
    async (p) => {
      await archived(p);
      await expect(p.getByText("Nothing archived")).toBeVisible();
    },
    "empty-archive",
  );

  async function confirm(p) {
    await archive(p, 3);
    await expect(p.locator("[data-chat-notice]")).toContainText(
      "2 related chats",
    );
  }

  await run("S24", confirm);

  async function loading(p) {
    await input(p).fill("Draft from pilot");
    await row(p, 6).click();
    await expect(p.locator("[data-chat-notice]")).toContainText("Opening");
    await active(p, 2);
    await expect(input(p)).toHaveValue("Draft from pilot");
  }

  await run("E12", loading, "slow");
  await run(
    "E13",
    async (p) => {
      await p.evaluate(() => {
        const samples = [];

        function capture() {
          const id = document
            .querySelector("[aria-current=page][data-sidebar-thread-id]")
            ?.getAttribute("data-sidebar-thread-id");

          const title = document.querySelector("h1")?.textContent;

          const prompt = document.querySelector(
            "[data-timeline-row-id=u-main]",
          )?.textContent;

          samples.push([id, title, prompt]);
        }

        const observer = new MutationObserver(capture);
        observer.observe(document.body, {
          childList: true,
          subtree: true,
          attributes: true,
          characterData: true,
        });
        let frame;

        function tick() {
          capture();
          frame = requestAnimationFrame(tick);
        }

        tick();
        window.endObservation = () => {
          observer.disconnect();
          cancelAnimationFrame(frame);

          return samples;
        };
      });
      await loading(p);
      await active(p, 6);
      await expect(header(p)).toHaveText("Retry failed uploads");
      const samples = await p.evaluate(() => window.endObservation());
      assert(samples.length > 2);

      for (const [id, title, prompt] of samples)
        assert(
          (id === "2" &&
            title === "Knock Twice pilot" &&
            prompt?.includes("recording")) ||
            (id === "6" &&
              title === "Retry failed uploads" &&
              prompt?.includes("connection drops")),
          "mixed timeline " + id + " " + title + " " + prompt,
        );
    },
    "slow",
  );

  async function failed(p) {
    await input(p).fill("Keep this draft");
    await row(p, 6).click();
    await expect(btn(p, "Retry")).toBeVisible();
    await active(p, 2);
  }

  await run("E14", failed, "load-error");
  await run(
    "E15",
    async (p) => {
      await expect(btn(p, "Start a chat")).toBeVisible();
      await expect(p.locator("[data-sidebar-thread-id]")).toHaveCount(0);
    },
    "first",
  );
  await run(
    "E17",
    async (p) => {
      await btn(p, "Start a chat").click();
      await send(p);
      await expect(p.locator("[data-sidebar-thread-id]")).toHaveCount(1);
    },
    "first",
  );
  await run("E18", async (p) => {
    await project(p);
    await btn(p, "Start a chat").click();
    await send(p);
    await expect(p.locator("[data-app-content-shell]")).toContainText("Studio");
  });
  await run(
    "E19",
    async (p) => {
      await failed(p);
      await btn(p, "Retry").click();
      await active(p, 6);
      await btn(p, "Back").click();
      await expect(input(p)).toHaveValue("Keep this draft");
    },
    "load-error",
  );
  await run("E20", async (p) => {
    await confirm(p);
    await btn(p, "Cancel").click();
    await expect(row(p, 17)).toBeVisible();
  });
  await run("E21", async (p) => {
    await confirm(p);
    await btn(p, "Archive group").click();
    await expect(row(p, 3)).toHaveCount(0);
    await archived(p);
    await archiveRestore(p);
    await p.getByRole("button", { name: /^Back to chats/ }).click();

    for (const id of [3, 17, 18]) await expect(row(p, id)).toBeVisible();
  });

  async function archiveRestore(p) {
    await row(p, 3).click({ button: "right" });
    await p.getByRole("menuitem", { name: "Unarchive", exact: true }).click();
  }

  await run("E22", async (p) => {
    await p.setViewportSize({ width: 350, height: 550 });
    await expect
      .poll(() =>
        viewport(p).evaluate(
          (el) => el.scrollHeight - el.clientHeight - el.scrollTop,
        ),
      )
      .toBeLessThan(4);
  });
}
