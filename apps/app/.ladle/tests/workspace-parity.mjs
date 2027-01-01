import assert from "node:assert/strict";

async function menuMetrics(surface, names, expect) {
  await expect(surface).toBeVisible();

  for (const name of names) {
    await expect(
      surface.getByText(name, { exact: true }).first(),
    ).toBeVisible();
  }

  const metrics = await surface.evaluate(async (panel, names) => {
    await document.fonts.ready;
    const style = getComputedStyle(panel);
    const rows = [];

    for (const node of panel.querySelectorAll('[role="menuitem"], button')) {
      const label = names.find((name) =>
        node.textContent.trim().startsWith(name),
      );

      if (!label || !node.offsetHeight) continue;
      const row = getComputedStyle(node);
      const icon = node.querySelector("[data-icon-root]");
      rows.push({
        label,
        icon: icon?.getAttribute("data-icon"),
        iconSize: icon && getComputedStyle(icon).width,
        height: node.offsetHeight,
        padding: row.padding,
        gap: row.columnGap,
        font: [row.fontFamily, row.fontSize, row.fontWeight, row.lineHeight],
      });
    }

    return { padding: style.padding, radius: style.borderRadius, rows };
  }, names);

  assert.deepEqual(
    metrics.rows.map(({ label }) => label).sort(),
    [...names].sort(),
  );

  for (const row of metrics.rows) {
    assert(
      row.iconSize && row.iconSize !== "0px",
      "Missing " + row.label + " icon",
    );
  }

  return metrics;
}

async function menus(page, expect) {
  const app = page.frameLocator('iframe[title="Omnyo preview"]');
  const results = {};

  async function close(layer) {
    await page.keyboard.press("Escape");
    await expect(layer).toBeHidden();
  }

  const title = app.getByRole("button", { name: /· All apps$/ });
  await title.click();
  const picker = app.getByTestId("nav-rail-app-switcher");
  await expect(
    picker.getByRole("combobox", { name: "Search apps" }),
  ).toBeVisible();
  await expect(picker.getByRole("grid", { name: "All apps" })).toBeVisible();
  await expect(picker.getByRole("button", { name: "Edit pins" })).toBeVisible();
  await close(picker);

  await app.getByTestId("sidebar-project-switcher").click();
  const menu = app.getByRole("menu");
  await expect(menu.locator("[data-rail-scope-target]").nth(1)).toBeVisible();
  results.projects = await menuMetrics(menu, ["All projects"], expect);
  await close(menu);

  await app.getByTestId("rail-account-button").click();
  const profile = app.getByTestId("account-card");
  results.account = await menuMetrics(
    profile,
    ["Settings", "Shortcut Guide", "Theme"],
    expect,
  );
  await profile.getByRole("button", { name: /^Theme/ }).click();
  await expect(profile.getByRole("menuitemradio")).toHaveText([
    "System",
    "Light",
    "Dark",
  ]);
  await profile.getByRole("button", { name: /^Theme/ }).click();
  await close(profile);

  const common = ["Copy link", "Rename", "Archive"];
  await app
    .getByRole("button", { name: "Thread actions", exact: true })
    .click();
  results.thread = await menuMetrics(
    menu,
    [...common, "New chat beside"],
    expect,
  );
  await close(menu);

  await app
    .locator("[data-sidebar-thread-id]:visible")
    .first()
    .click({ button: "right" });
  results.row = await menuMetrics(menu, common, expect);
  await close(menu);

  return results;
}

async function usageMeter(app, expect) {
  const meter = app
    .getByTestId("sidebar-footer-bar")
    .locator('[data-usage-layout="rings"]');

  await expect(meter.locator("[data-usage-ring]")).toHaveCount(2);

  return meter.evaluate(async (row) => {
    await document.fonts.ready;
    const trigger = row.closest("button");
    const viewport = trigger.closest(".overflow-x-auto");

    return {
      readings: Array.from(row.children, (item) =>
        item.innerText.replace(/\s/g, ""),
      ),
      width: trigger.offsetWidth,
      height: trigger.offsetHeight,
      fits: !viewport || viewport.scrollWidth <= viewport.clientWidth + 1,
    };
  });
}

async function chatLinks(page, url, expect, baseline) {
  const app = page.frameLocator('iframe[title="Omnyo preview"]');

  for (const name of ["pilot", "narrow"]) {
    await page.goto(new URL("?composer=inbox&case=" + name, url).href);
    await expect(app.locator('[data-flow-list="Chats"]')).toBeVisible();
    await expect(app.locator('[data-summary="Glance"]')).toBeVisible();
    const meter = await usageMeter(app, expect);
    assert.deepEqual(
      meter.readings,
      baseline.readings.map((text) => text.replace("≈", "")),
    );
    assert(
      meter.fits &&
        meter.width < baseline.width &&
        meter.height >= baseline.height,
    );
  }

  await page.goto(new URL("?composer=inbox&case=new-chat", url).href);
  const input = app.getByLabel("New chat message", { exact: true });
  await expect(input).toBeFocused();
  await page.keyboard.type("Draft");
  await expect(input).toHaveValue("Draft");
  await page.keyboard.press("Escape");
  await expect(input).not.toBeVisible();
  await expect(app.locator('[data-flow-list="Chats"]')).toBeVisible();
}

export async function checkParity(browser, url, expect) {
  const page = await browser.newPage({
    viewport: { width: 1660, height: 1060 },
    reducedMotion: "reduce",
  });

  page.setDefaultTimeout(30_000);

  try {
    await page.goto(url.href);
    await expect(
      page.getByRole("button", { name: "Current app" }),
    ).toHaveAttribute("aria-pressed", "true");
    const baseline = await menus(page, expect);

    const usage = await usageMeter(
      page.frameLocator('iframe[title="Omnyo preview"]'),
      expect,
    );

    assert(usage.readings.some((text) => text.includes("≈")));
    await page.goto(new URL("?view=prototype", url).href);
    await expect(
      page.getByRole("button", { name: "Prototype" }),
    ).toHaveAttribute("aria-pressed", "true");
    const prototype = await menus(page, expect);

    for (const name of Object.keys(baseline)) {
      assert.deepEqual(
        prototype[name],
        baseline[name],
        name + " menu differs from Current app",
      );
    }

    await chatLinks(page, url, expect, usage);
    console.log("PASS: chat links, first keystroke and compact weekly usage");
    console.log(
      "PASS: app picker, project, account, thread and sidebar menus match",
    );
  } finally {
    await page.close();
  }
}
