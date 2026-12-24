import assert from "node:assert/strict";
import { createRequire } from "node:module";

const playwright = process.env.OMNYO_FRONTEND_PLAYWRIGHT_MODULE;

assert(playwright, "Set OMNYO_FRONTEND_PLAYWRIGHT_MODULE to @playwright/test");

const { chromium, expect } = createRequire(import.meta.url)(playwright);

const input = process.argv[2] ?? "http://127.0.0.1:61019/";

assert.match(input, /^http:\/\/127\.0\.0\.1:\d+\//);

const url = new URL(input);

url.searchParams.delete("design");

const browser = await chromium.launch({
  channel: "chrome",
  chromiumSandbox: true,
  headless: true,
});

try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 880 },
    reducedMotion: "no-preference",
  });

  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: {
        async writeText(text) {
          window.copied = text;
        },
      },
    });
  });
  const copied = () => page.evaluate(() => window.copied);
  const preview = page.frameLocator('iframe[title="Omnyo preview"]');
  const root = preview.locator("html");
  const button = (name) => page.getByRole("button", { name, exact: true });
  const tab = (name) => page.getByRole("radio", { name, exact: true }).click();
  const control = (key) => page.locator("#control-" + key);

  const edit = async (key, value) => {
    await control(key).fill(value);
    await control(key).blur();
  };

  const defaults = async () => {
    await expect(root).toHaveCSS("--canvas", "#0e0e10");

    await expect
      .poll(() =>
        root.evaluate((el) => {
          const duration = getComputedStyle(el).getPropertyValue(
            "--motion-duration-floating",
          );

          return CSSNumericValue.parse(duration).to("ms").value;
        }),
      )
      .toBe(110);
  };

  const edited = async () => {
    await expect(root).toHaveCSS("--canvas", "#123456");
    await expect(root).toHaveCSS("--motion-duration-floating", "420ms");
  };

  await page.goto(url.href);
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute(
    "href",
    /^data:image\/png/,
  );
  await defaults();
  const composer = preview.locator("[data-follow-up-composer-anchor]");
  const glass = page.getByRole("switch", { name: "Glass finish" });
  await expect(glass).toBeChecked();
  await expect(composer).toHaveCSS("background-image", /radial-gradient/);
  await glass.click();
  await expect(composer).toHaveCSS("background-image", "none");
  await glass.click();
  await edit("reflection", "24");
  await expect(root).toHaveCSS("--composer-reflection-strength", "24%");
  await expect(composer).toHaveCSS("background-image", /radial-gradient/);
  await preview.locator('[data-panel-toggle="Glance"]').click();
  await expect(preview.getByRole("region", { name: "Glance" })).toBeVisible();

  const rail = preview.getByRole("navigation", { name: "Primary navigation" });
  const tabs = rail.getByRole("tab");

  const widths = () =>
    tabs.evaluateAll((items) =>
      items.map((el) => el.getBoundingClientRect().width),
    );

  await expect(tabs).toHaveCount(7);
  const initial = await widths();

  for (const name of ["Inbox", "Tasks", "GitHub", "Chats"]) {
    const target = rail.getByRole("tab", { name, exact: true });
    await target.click();
    await expect(target).toHaveAttribute("aria-selected", "true");
    await expect(target).toHaveText("");
    assert.deepEqual(await widths(), initial);
  }

  await preview.getByRole("button", { name: "Chats · All apps" }).click();
  const appSearch = preview.getByLabel("Search apps");
  await appSearch.fill("bot");
  await expect(preview.locator(".picker-cell")).toHaveCount(1);
  await appSearch.press("Escape");
  await expect(appSearch).toBeHidden();

  const panels = preview.locator("[data-app-toast-surface]");
  const titles = preview.getByTestId("app-toast-title");

  const clear = async () => {
    await button("Clear").click();
    await expect(panels).toHaveCount(0);
  };

  await edit("toastDuration", "0");
  await button("Stack").click();
  await expect(panels).toHaveCount(3);
  const stackLink = new URL(page.url());
  assert.equal(stackLink.searchParams.get("toast"), "stack");
  assert.match(stackLink.searchParams.get("design"), /toastDuration-0/);
  await expect(panels.first()).toHaveCSS("backdrop-filter", /blur\(20px\)/);
  await edit("toastBlur", "8");
  await expect(panels.first()).toHaveCSS("backdrop-filter", /blur\(8px\)/);
  await expect(preview.locator("[data-sonner-toaster]")).toHaveAttribute(
    "data-x-position",
    "right",
  );
  await clear();
  await button("Error").click();
  await preview.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(titles).toHaveText(["Draft saved"]);
  await clear();
  await button("Success").click();
  await preview.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(titles).toHaveText(["Chat restored"]);
  await preview.getByRole("button", { name: "Dismiss notification" }).click();
  await expect(panels).toHaveCount(0);

  for (const demo of ["Loading", "Warning", "Message"]) {
    await button(demo).click();
    await expect(panels).toHaveCount(1);
    await clear();
  }

  await button("Message").click();
  await expect(panels).toHaveCount(1);
  await edit("toastDuration", "600");
  await expect(panels).toHaveCount(0);

  await preview.getByRole("button", { name: "Search", exact: true }).click();
  const search = preview.getByLabel("Search chats");
  const rows = preview.locator("[data-sidebar-thread-id]");
  await expect(rows).toHaveCount(8);
  await search.fill("offline");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("Offline map tiles");

  await tab("Layout");
  await expect(control("menuPadding")).toHaveValue("5");
  await edit("menuPadding", "13");
  await tab("Motion");
  await edit("floating", "420");
  await edit("toggle", "330");
  await tab("Colors");
  await edit("canvas", "#123456");
  await edited();
  await expect(search).toHaveValue("offline");
  await search.clear();

  const activity = preview.getByRole("switch", { name: "Show activity" });
  const details = preview.getByRole("button", { name: /Worked for/ });
  await expect(details).toBeVisible();
  await expect(activity.locator('[data-slot="switch-thumb"]')).toHaveCSS(
    "transition-duration",
    "0.33s",
  );
  await activity.click();
  await expect(activity).not.toBeChecked();
  await expect(details).toBeHidden();

  const menu = preview.getByRole("menu");
  await preview.getByRole("button", { name: "All projects" }).click();
  await expect(menu).toHaveCSS("padding-top", "13px");
  await expect(menu).toHaveCSS("animation-duration", "0.42s");
  await expect(menu).not.toHaveCSS("animation-name", "none");
  await expect(
    preview.locator("body > [data-radix-popper-content-wrapper] [role=menu]"),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await button("Replay menu").click();
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name: "Notebook" }).click();
  await expect(rows).toHaveCount(2);

  const original = button("Original");
  await original.click();
  await expect(original).toHaveAttribute("aria-pressed", "true");
  await defaults();
  await original.click();
  await edited();
  await tab("Changes");
  await button("Copy for agent").click();
  await expect.poll(copied).toContain("110ms → 420ms");
  await button("Copy link").click();
  await expect.poll(copied).toBe(page.url());
  const link = new URL(page.url());
  assert.equal(link.origin, url.origin);
  assert(link.searchParams.get("design"));
  await page.goto("about:blank");
  await page.goto(link.href);
  await edited();
  await tab("Layout");
  await expect(control("menuPadding")).toHaveValue("13");
  await button("Reset all").click();
  await defaults();
  await tab("Layout");
  await expect(control("menuPadding")).toHaveValue("5");
  const reset = new URL(url.href);
  reset.searchParams.set("design", "v1");
  await expect(page).toHaveURL(reset.href);
  await tab("Glass");
  await button("Stack").click();
  await expect(panels).toHaveCount(3);
  await button("Reset all").click();
  await expect(panels).toHaveCount(0);
  await expect(page).toHaveURL(reset.href);
  await tab("Layout");
  await expect(composer).toHaveCSS("background-image", "none");

  await edit("menuWidth", "240");
  await rows.first().click({ button: "right" });
  await expect(menu).toContainText("Start a new chat");
  await expect(menu).toHaveCSS("max-width", "240px");
  assert((await menu.boundingBox()).width <= 240);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();

  await tab("Motion");
  await edit("sheet", "470");
  const width = () => root.evaluate((el) => el.clientWidth);
  await button("Phone").click();
  await expect.poll(width).toBeLessThan(500);
  await expect(preview.getByLabel("Message", { exact: true })).toBeVisible();
  await tab("Glass");
  await edit("toastDuration", "0");
  await button("Stack").click();
  await expect(preview.locator("[data-sonner-toaster]")).toHaveAttribute(
    "data-x-position",
    "center",
  );
  await expect(
    preview.locator('[data-sonner-toast][data-visible="true"]'),
  ).toHaveCount(2);
  await clear();
  await button("Replay menu").click();
  const sheet = preview.getByRole("dialog", { name: "Projects" });
  await expect(sheet).toBeVisible();
  await expect(sheet).toHaveCSS("transition-duration", "0.47s");
  await sheet.getByText("Notebook", { exact: true }).click();
  await expect(sheet).toBeHidden();
  await button("Desktop").click();
  await expect.poll(width).toBeGreaterThan(768);
  await page.setViewportSize({ width: 390, height: 844 });
  await tab("Motion");
  await edit("floating", "420");
  await expect(root).toHaveCSS("--motion-duration-floating", "420ms");
  assert(
    await page.evaluate(() => document.documentElement.scrollWidth <= 390),
  );
  assert.deepEqual(errors, []);
  console.log(
    "PASS: fixed icon rail, picker, glass, Glance, actionable toasts, live controls, menu, switch, sharing, reset and phone",
  );
} finally {
  await browser.close();
}
