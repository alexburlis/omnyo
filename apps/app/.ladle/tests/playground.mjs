import assert from "node:assert/strict";
import { createRequire } from "node:module";

/**
 * A computed blur can still sample an empty backdrop. Solid fields should
 * change the panel's tint, while fine lines should lose their sharp edges.
 */
async function assertGlass(page, preview, surfaces) {
  const column = preview.locator(".op-transcript [data-page-content-column]");

  const pattern = await column.evaluateHandle((el) => {
    const sheet = document.createElement("style");
    sheet.textContent = `
      .op-transcript [data-page-content-column] { position: relative; }
      .op-transcript [data-page-content-column]::after {
        content: ""; position: absolute; inset: 0; pointer-events: none;
        background: var(--test-pattern);
      }`;
    el.append(sheet);

    return sheet;
  });

  const boxes = await Promise.all(
    surfaces.map((surface) => surface.boundingBox()),
  );

  const samples = [];

  try {
    for (const fill of [
      "black",
      "white",
      "repeating-linear-gradient(90deg, black 0 4px, white 4px 8px)",
    ]) {
      await column.evaluate(
        (el, color) => el.style.setProperty("--test-pattern", color),
        fill,
      );
      const frame = await page.screenshot();
      samples.push(
        await page.evaluate(
          async ({ png, bounds }) => {
            const image = new Image();
            image.src = "data:image/png;base64," + png;
            await image.decode();
            const canvas = document.createElement("canvas");
            canvas.height = 1;
            const ctx = canvas.getContext("2d", { willReadFrequently: true });

            return bounds.map(({ x, y, width, height }) => {
              canvas.width = Math.floor(width / 2);
              ctx.drawImage(
                image,
                -Math.round(x + width / 4),
                -Math.round(y + (height * 2) / 3),
              );

              return Array.from(
                ctx
                  .getImageData(0, 0, canvas.width, 1)
                  .data.filter((_, i) => i % 4 === 0),
              );
            });
          },
          { png: frame.toString("base64"), bounds: boxes },
        ),
      );
    }
  } finally {
    await pattern.evaluate((el) => {
      el.parentElement.style.removeProperty("--test-pattern");
      el.remove();
    });
    await pattern.dispose();
  }

  for (const [i, surface] of surfaces.entries()) {
    const [dark, light, lines] = samples.map((capture) => capture[i]);
    const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length;
    const tint = mean(light) - mean(dark);

    const signal = lines.map((value, j) => value - (dark[j] + light[j]) / 2);

    const edges = mean(
      signal.slice(1).map((value, j) => Math.abs(value - signal[j])),
    );

    assert(tint > 5, `${surface} blocked the backdrop (${tint})`);
    assert(
      edges < tint / 16,
      `${surface} showed sharp lines (${edges} of ${tint})`,
    );
  }
}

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

  await page.goto(url.href, { timeout: 60_000 });
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute(
    "href",
    /^data:image\/png/,
  );
  await defaults();
  const composer = preview.locator("[data-follow-up-composer-anchor]");
  const editor = composer.locator("[data-promptbox]");

  await expect(editor).toHaveCSS("backdrop-filter", "none");
  await expect(editor).toHaveCSS("background-image", "none");
  await expect(editor).toHaveCSS("box-shadow", "none");
  await expect(control("reflection")).toHaveValue("5");
  const glass = page.getByRole("switch", { name: "Glass finish" });
  await expect(glass).toBeChecked();
  const refraction = page.getByRole("switch", { name: "Edge refraction" });
  await expect(refraction).toBeChecked();
  await expect(composer).toHaveCSS("backdrop-filter", /omnyo-glass-edge/);
  await refraction.click();
  await expect(composer).toHaveCSS("backdrop-filter", /^blur\(24px\) saturate/);
  await refraction.click();
  await expect(composer).toHaveCSS("backdrop-filter", /omnyo-glass-edge/);
  await root.evaluate((el) => el.setAttribute("data-slow-frames", ""));
  await expect(composer).toHaveCSS("backdrop-filter", /^blur\(24px\) saturate/);
  await root.evaluate((el) => el.removeAttribute("data-slow-frames"));
  await expect(composer).toHaveCSS("backdrop-filter", /omnyo-glass-edge/);
  const map = preview.locator("[data-atlas-map]");

  const overlaps = async () => {
    const [art, dock] = await Promise.all([
      map.boundingBox(),
      composer.boundingBox(),
    ]);

    return art.y < dock.y && art.y + art.height > dock.y + dock.height / 2;
  };

  await expect.poll(overlaps).toBe(true);
  await glass.click();
  await expect(composer).toHaveCSS("background-image", "none");
  await expect(composer).toHaveCSS("backdrop-filter", "none");
  await glass.click();
  await edit("composerBlur", "13");
  await expect(composer).toHaveCSS("backdrop-filter", /blur\(13px\)/);
  await edit("composerBlur", "24");
  await edit("composerOpacity", "67");
  await expect(composer).toHaveCSS("background-color", /0\.67/);
  await edit("composerOpacity", "56");
  await edit("reflection", "24");
  await expect(root).toHaveCSS("--composer-reflection-strength", "24%");
  await expect(composer).toHaveCSS("background-image", /radial-gradient/);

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
  await expect(button("Stack")).toHaveAttribute("aria-pressed", "true");
  const stackLink = new URL(page.url());
  assert.equal(stackLink.searchParams.get("toast"), "stack");
  assert.match(stackLink.searchParams.get("design"), /toastDuration-0/);
  const toast = preview.locator("[data-sonner-toast].omnyo-app-toast");
  await expect(toast.first()).toHaveCSS("filter", "none");
  await expect(toast.first()).toHaveCSS("backdrop-filter", /blur\(20px\)/);
  await expect(toast.first()).toHaveCSS("backdrop-filter", /omnyo-glass-edge/);
  await expect(toast.last()).toHaveCSS("opacity", "1");
  await toast.evaluateAll(async (items) => {
    await Promise.all(
      items.flatMap((el) =>
        el.getAnimations().map((animation) => animation.finished),
      ),
    );
  });
  await assertGlass(page, preview, [
    ...(await toast.all()),
    composer,
    preview.locator(".chat-page-header"),
  ]);
  await edit("toastBlur", "8");
  await expect(toast.first()).toHaveCSS("backdrop-filter", /blur\(8px\)/);
  await expect(preview.locator("[data-sonner-toaster]")).toHaveAttribute(
    "data-x-position",
    "right",
  );
  await clear();
  await preview.getByRole("button", { name: "Jump to latest" }).click();
  await expect.poll(overlaps).toBe(false);
  const glance = preview.locator('[data-panel-toggle="Glance"]');
  const band = preview.locator("[data-composer-banner-band]");

  const settled = () =>
    expect.poll(() => band.evaluate((node) => node.style.height)).toBe("");

  await tab("Motion");
  await edit("expand", "490");
  await edit("collapse", "390");
  await expect(root).toHaveCSS("--motion-duration-collapse", "390ms");
  await glance.click();
  await expect(band).toHaveCSS("transition-duration", "0.49s");
  await expect(preview.getByRole("region", { name: "Glance" })).toBeVisible();
  await settled();
  await glance.press("Escape");
  await expect(band).toHaveCSS("transition-duration", "0.39s");
  await settled();
  await expect(glance).toHaveAttribute("aria-expanded", "false");
  await edit("expand", "0");
  await expect(root).toHaveCSS("--motion-duration-expand", "0ms");
  await glance.click();
  await expect(preview.getByRole("region", { name: "Glance" })).toBeVisible();
  await settled();
  await edit("expand", "130");
  await edit("collapse", "100");
  await tab("Glass");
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

  await edit("toastDuration", "0");
  await button("Needs you").click();
  await expect(titles).toHaveText([
    "Needs you · Weekend timetable",
    "Preview ready",
  ]);
  assert.equal(new URL(page.url()).searchParams.get("toast"), "needs");
  await expect(toast.first()).toHaveAttribute("data-x-position", "right");
  await expect(
    panels.first().getByRole("button", { name: "Dismiss notification" }),
  ).toHaveCount(0);
  await edit("toastDuration", "600");
  await expect(titles).toHaveText(["Needs you · Weekend timetable"]);
  await preview.getByRole("button", { name: "Include buses" }).click();
  await expect(titles).toHaveText(["Preview answer"]);
  await clear();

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
  await expect(composer).toHaveCSS("backdrop-filter", /blur\(24px\)/);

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
  const mobileToast = await toast.first().boundingBox();
  const mobilePanel = await panels.first().boundingBox();
  assert(Math.abs(mobileToast.width - mobilePanel.width) < 1);
  await clear();
  await button("Needs you").click();
  await expect(panels).toHaveCount(2);
  await preview.getByRole("button", { name: "Trains only" }).click();
  await expect(titles).toHaveText(["Preview answer", "Preview ready"]);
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
