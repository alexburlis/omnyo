import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { checkManagedPreview } from "./managed-preview.mjs";
import { checkParity } from "./workspace-parity.mjs";
import { checkWorkspace } from "./workspace.mjs";
import { checkInbox } from "./inbox.mjs";
import { checkRowActions } from "./row-actions.mjs";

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

url.search = "";

const browser = await chromium.launch({
  channel: "chrome",
  chromiumSandbox: true,
  headless: true,
});

try {
  if (!process.argv[2]) await checkManagedPreview(browser, url, expect);

  if (!process.argv[2]) await checkParity(browser, url, expect);

  if (!process.argv[2]) await checkWorkspace(browser, url, expect);
  await checkInbox(browser, url, expect);
  await checkRowActions(browser, url, expect);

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

  const toolbarToggleGlance = page
    .locator(".lab-bar")
    .getByRole("button", { name: "Toggle Glance", exact: true });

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
  await expect(button("Current app")).toHaveAttribute("aria-pressed", "true");
  await expect(preview.getByTestId("sidebar-footer-bar")).toBeVisible({
    timeout: 30000,
  });
  await expect(
    preview.getByText("What should we check on a smaller screen?"),
  ).toBeVisible();
  await expect(preview.locator("body")).not.toContainText("1970");
  await expect(preview.locator("body")).not.toContainText("Couldn’t sync tabs");
  await preview
    .locator('[data-sidebar-thread-id="thr_atlas_testflight"]')
    .first()
    .click();
  const sample = preview.getByText(/This is a sample conversation/);
  await expect(sample).toBeVisible();
  await button("Phone").click();
  await button("Sidebar").click();
  await expect(
    preview.locator('[data-sidebar-thread-id="thr_op_permission"]').first(),
  ).toBeInViewport();
  await button("Desktop").click();
  await button("Prototype").click();
  await expect(preview.locator("[data-flow-list=Inbox]")).toBeVisible();
  await button("Studies").click();
  await expect(preview.locator("[data-atlas-map]")).toBeVisible();
  await button("Current app").click();
  await expect(sample).toBeVisible();
  await button("Studies").click();
  await defaults();
  const composer = preview.locator("[data-follow-up-composer-anchor]");
  const editor = composer.locator("[data-promptbox]");

  await expect(editor).toHaveCSS("backdrop-filter", "none");
  await expect(editor).toHaveCSS("background-image", "none");
  // INVARIANT: Only the dock applies glass. The editor's inset focus ring must preserve its bounds.
  const hairline = / 0px 0px 0px 1px inset$/;
  await expect(editor).toHaveCSS("box-shadow", hairline);

  const idleEdge = await editor.evaluate(
    (el) => getComputedStyle(el).boxShadow,
  );

  const idleBox = await editor.boundingBox();
  const field = editor.getByRole("textbox");
  await field.focus();
  await expect(editor).not.toHaveCSS("box-shadow", idleEdge);
  await expect(editor).toHaveCSS("box-shadow", hairline);
  assert.deepEqual(await editor.boundingBox(), idleBox);
  await field.blur();
  await expect(editor).toHaveCSS("box-shadow", idleEdge);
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

  const settleToasts = () =>
    toast.evaluateAll(async (items) => {
      await Promise.all(
        items.flatMap((el) =>
          el.getAnimations().map((animation) => animation.finished),
        ),
      );
    });

  await settleToasts();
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

  await preview.locator("[data-page-scroll-viewport]").evaluate((vp) => {
    const row = vp.querySelector('[data-timeline-row-id="a1"]');

    if (row) {
      vp.scrollTop +=
        row.getBoundingClientRect().top - vp.getBoundingClientRect().top - 48;
      vp.dispatchEvent(new Event("scroll"));
    }
  });
  await preview.getByRole("button", { name: "Jump to latest" }).click();
  await expect.poll(overlaps).toBe(false);
  const glance = preview.locator('[data-panel-toggle="Glance"]');
  const band = preview.locator("[data-composer-banner-band]");

  const settled = () =>
    expect.poll(() => band.evaluate((node) => node.style.height)).toBe("");

  await toolbarToggleGlance.click();
  await expect(preview.getByRole("region", { name: "Glance" })).toBeVisible();
  await settled();
  await toolbarToggleGlance.click();
  await expect(glance).toHaveAttribute("aria-expanded", "false");
  await settled();

  async function checkGlide(action, duration) {
    const capture = await band.evaluateHandle((node) => {
      const durations = [];

      const observer = new MutationObserver(() => {
        const style = getComputedStyle(node);

        if (style.transitionProperty === "height" && node.style.height)
          durations.push(style.transitionDuration);
      });

      observer.observe(node, { attributes: true, attributeFilter: ["style"] });

      return { observer, durations };
    });

    try {
      await action();
      await expect
        .poll(() => capture.evaluate(({ durations }) => durations))
        .toContain(duration);
    } finally {
      await capture.evaluate(({ observer }) => observer.disconnect());
      await capture.dispose();
    }
  }

  await tab("Motion");
  await checkGlide(() => button("Previous (250 / 250 ms)").click(), "0.25s");
  await expect(root).toHaveCSS("--motion-duration-expand", "250ms");
  await expect(preview.getByRole("region", { name: "Glance" })).toBeVisible();
  await settled();
  await checkGlide(() => button("New (130 / 100 ms)").click(), "0.1s");
  await expect
    .poll(() =>
      root.evaluate((el) => {
        const duration = getComputedStyle(el).getPropertyValue(
          "--motion-duration-expand",
        );

        return CSSNumericValue.parse(duration).to("ms").value;
      }),
    )
    .toBe(130);
  await expect(glance).toHaveAttribute("aria-expanded", "false");
  await settled();
  await edit("expand", "490");
  await edit("collapse", "390");
  await expect(root).toHaveCSS("--motion-duration-collapse", "390ms");
  await checkGlide(() => glance.click(), "0.49s");
  await expect(preview.getByRole("region", { name: "Glance" })).toBeVisible();
  await settled();
  await checkGlide(() => glance.press("Escape"), "0.39s");
  await settled();
  await expect(glance).toHaveAttribute("aria-expanded", "false");
  await edit("expand", "0");
  await expect(root).toHaveCSS("--motion-duration-expand", "0ms");
  await glance.click();
  await expect(preview.getByRole("region", { name: "Glance" })).toBeVisible();
  await settled();
  await glance.press("Escape");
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
  const headings = preview.locator(".ctf-heading button[aria-expanded]");
  await expect(headings).toHaveCount(5);

  for (const header of await headings.all()) {
    const [label, arrow, count] = await header.evaluate((button) =>
      Array.from(button.children, (node) => {
        const { x, y, width, height } = node.getBoundingClientRect();

        return { x, right: x + width, center: y + height / 2 };
      }),
    );

    assert(Math.abs(label.center - arrow.center) < 1);
    assert(Math.abs(label.center - count.center) < 1);
    assert(label.right <= arrow.x && arrow.right < count.x);
  }

  const working = headings.filter({ hasText: "Working" });
  const activeRow = rows.filter({ hasText: "Offline map tiles" });
  const mark = activeRow.locator('[data-tone="active"]');
  await expect(mark).toBeVisible();
  const badgeBox = await activeRow.locator(".ctf-row-project").boundingBox();
  assert(badgeBox.x + badgeBox.width < (await mark.boundingBox()).x);
  await working.click();
  await expect(working).toHaveAttribute("aria-expanded", "false");
  await expect(activeRow).toBeHidden();
  await working.press("Enter");
  await expect(activeRow).toBeVisible();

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

  const footer = preview.getByTestId("sidebar-footer-bar");
  await expect(footer.locator("[data-usage-ring]")).toHaveCount(2);
  await expect(footer.getByRole("switch")).toHaveCount(0);

  for (const name of ["Profile", "Machines", "Customize Omnyo", "Settings"]) {
    await expect(footer.getByRole("button", { name })).toBeVisible();
  }

  await footer.getByRole("button", { name: "Settings" }).click();
  const activity = preview.getByRole("switch", { name: "Show activity" });
  const details = preview.getByRole("button", { name: /Worked for/ });
  await expect(details).toBeVisible();
  await expect(activity.locator('[data-slot="switch-thumb"]')).toHaveCSS(
    "transition-duration",
    "0.33s",
  );
  await activity.click();
  await expect(activity).not.toBeChecked();
  await page.keyboard.press("Escape");
  await expect(activity).toHaveCount(0);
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
  await expect(
    preview.locator("[data-app-content-shell][data-compact-chat-chromeless]"),
  ).toHaveCount(1);

  await toolbarToggleGlance.click();
  await expect(preview.getByRole("region", { name: "Glance" })).toBeVisible();
  await settled();
  await toolbarToggleGlance.click();
  await expect(glance).toHaveAttribute("aria-expanded", "false");
  await settled();

  await preview.locator("[data-page-scroll-viewport]").evaluate(async (vp) => {
    vp.scrollTop = Math.max(0, vp.scrollHeight - vp.clientHeight - 40);
    vp.dispatchEvent(new Event("scroll"));
    await new Promise((resolve) => setTimeout(resolve, 50));
    vp.dispatchEvent(new WheelEvent("wheel", { deltaY: -120, bubbles: true }));
    vp.scrollTop = Math.max(0, vp.scrollTop - 160);
    vp.dispatchEvent(new Event("scroll"));
  });
  const scrollTitle = preview.locator("[data-compact-scroll-title]");
  await expect(scrollTitle).toHaveAttribute("data-state", "open");

  const scrollTitleStyle = await scrollTitle.evaluate((el) => {
    const pseudo = getComputedStyle(el, "::before");
    const btn = el.querySelector("button");

    return {
      backdropFilter: pseudo.backdropFilter || pseudo.webkitBackdropFilter,
      backgroundColor: pseudo.backgroundColor,
      buttonHeight: btn?.getBoundingClientRect().height ?? 0,
    };
  });

  assert(
    /blur\(/.test(scrollTitleStyle.backdropFilter),
    `CompactScrollTitle missing blur backdrop: ${JSON.stringify(scrollTitleStyle)}`,
  );
  assert(
    scrollTitleStyle.buttonHeight <= 36,
    `CompactScrollTitle not vertically compact: ${scrollTitleStyle.buttonHeight}`,
  );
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
  await expect(scrollTitle).toHaveCSS("opacity", "0");

  await expect(toast.first()).toHaveAttribute("data-mounted", "true");
  await settleToasts();

  const mobileToastBox = await preview.locator("html").evaluate(() => {
    const toaster = document.querySelector("[data-sonner-toaster]");
    const firstToast = document.querySelector("[data-sonner-toast]");
    const firstPanel = document.querySelector("[data-app-toast-surface]");

    return {
      innerWidth: window.innerWidth,
      toasterRight: toaster?.getBoundingClientRect().right ?? 0,
      toastTop: firstToast?.getBoundingClientRect().top ?? 0,
      toastWidth: firstToast?.getBoundingClientRect().width ?? 0,
      panelWidth: firstPanel?.getBoundingClientRect().width ?? 0,
    };
  });

  assert(
    mobileToastBox.toasterRight <= mobileToastBox.innerWidth + 1,
    `Mobile toaster overflows viewport: ${JSON.stringify(mobileToastBox)}`,
  );
  assert(
    Math.abs(mobileToastBox.toastTop - 52) <= 2,
    `Mobile toast top should be ~52px (44px safe-area + 8px), got ${mobileToastBox.toastTop}`,
  );
  assert(Math.abs(mobileToastBox.toastWidth - mobileToastBox.panelWidth) < 1);
  await clear();

  await preview.locator("[data-page-scroll-viewport]").evaluate((vp) => {
    vp.dispatchEvent(new WheelEvent("wheel", { deltaY: 120, bubbles: true }));
    vp.scrollTop += 40;
    vp.dispatchEvent(new Event("scroll"));
  });
  await expect(scrollTitle).toHaveAttribute("data-state", "closed");
  await button("Needs you").click();
  await expect(panels).toHaveCount(2);
  await preview.getByRole("button", { name: "Trains only" }).click();
  await expect(titles).toHaveText(["Preview answer", "Preview ready"]);
  await clear();
  await button("Sidebar").click();
  await expect(
    preview
      .getByRole("dialog", { name: "Projects" })
      .or(preview.getByRole("button", { name: "Hide sidebar" })),
  ).toBeVisible();
  await preview.getByRole("button", { name: "Hide sidebar" }).click();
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
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(new URL("?composer=queued", url).href);
  const strip = preview.locator("[data-composer-strip]");
  const queue = preview.getByRole("region", { name: "Queued messages" });
  const draft = preview.getByLabel("Message", { exact: true });
  const archive = strip.locator("[data-mobile-archive-button]");
  const editorHeight = () => editor.evaluate((el) => el.offsetHeight);

  async function checkRotation(mark) {
    await expect(mark).toBeVisible();

    const angle = () =>
      mark.evaluate((el) => {
        const { transform, rotate } = getComputedStyle(el);

        return [transform, rotate];
      });

    if (
      await mark.evaluate(
        () => matchMedia("(prefers-reduced-motion: reduce)").matches,
      )
    ) {
      await expect(mark).toHaveCSS("animation-name", "none");
      await expect(mark).toHaveCSS("transform", "none");

      return;
    }

    const first = await angle();
    await expect.poll(angle).not.toEqual(first);
  }

  async function checkStrip() {
    await expect(strip).toBeVisible();
    await expect
      .poll(() =>
        strip.evaluate((el) => {
          const row = el.getBoundingClientRect();

          const frame = el
            .closest("[data-follow-up-composer-anchor]")
            .getBoundingClientRect();

          if (row.width < frame.width - 1 || row.height > 41) return false;

          return [...el.querySelectorAll("button")].every((control) => {
            const { left, top, width, height } =
              control.getBoundingClientRect();

            const hit = document.elementFromPoint(
              left + width / 2,
              top + height / 2,
            );

            return (
              left >= row.left - 1 &&
              left + width <= row.right + 1 &&
              control.contains(hit)
            );
          });
        }),
      )
      .toBe(true);
  }

  for (const viewport of [1440, 390, 320]) {
    await page.setViewportSize({ width: viewport, height: 844 });
    await button(viewport === 1440 ? "Desktop" : "Phone").click();
    await button("Queue").click();
    const toggle = preview.locator("[data-preview-queue-toggle]");
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
    await expect(toggle).toHaveAccessibleName("Show all 3 queued messages");
    await checkStrip();
    const compactHeight = await editorHeight();

    await original.click();
    await expect(
      preview.locator('[data-preview-layout="original"]'),
    ).toBeVisible();
    assert((await editorHeight()) > compactHeight);
    await original.click();
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    const items = queue.locator("[data-queued-message-row]");
    await expect(items).toHaveCount(3);
    await expect(queue.locator("[data-queued-messages-scroll]")).toHaveCSS(
      "mask-image",
      "none",
    );
    await expect(toggle).toHaveText("3 queued");
    const count = preview.getByLabel("Messages in next send");
    await expect(count).toHaveText("1");
    await preview
      .getByRole("button", { name: "Include one more message in next send" })
      .click();
    await expect(count).toHaveText("2");
    await expect(items.nth(1)).toHaveAttribute(
      "data-queued-message-group-boundary-row",
      "",
    );
    await preview
      .getByRole("button", { name: "Remove last message from next send" })
      .click();
    await expect(count).toHaveText("1");

    if (viewport === 1440) {
      const rail = (i) => items.nth(i).locator("[data-queued-message-actions]");
      await items
        .first()
        .getByRole("button", { name: "Reorder queued message 1" })
        .press("Tab");
      await expect(rail(0)).toHaveCSS("opacity", "1");
      await toggle.focus();
      await items.first().hover();
      const bounds = await rail(0).boundingBox();
      await items.nth(1).hover();
      await expect(rail(0)).toHaveCSS("opacity", "0");
      await expect(rail(1)).toHaveCSS("opacity", "1");
      assert(Math.abs(bounds.x - (await rail(1).boundingBox()).x) < 1);
      await expect(rail(1)).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
      assert.equal(
        await rail(1).evaluate(
          (el) => getComputedStyle(el, "::before").content,
        ),
        "none",
      );

      for (const action of await rail(1).getByRole("button").all()) {
        await action.hover();
        await expect(action).toBeInViewport();
        assert(
          await action.evaluate((el) => {
            const { x, y, width, height } = el.getBoundingClientRect();

            return el.contains(
              document.elementFromPoint(x + width / 2, y + height / 2),
            );
          }),
        );
      }

      const removeFirst = async () => {
        await items.first().hover();
        await items
          .first()
          .getByRole("button", { name: "Delete queued message 1" })
          .click();
      };

      await removeFirst();
      await expect(toggle).toHaveText("2 queued");
      await removeFirst();
      await expect(toggle).toHaveCount(0);
      await expect(items).toHaveCount(1);
      await removeFirst();
      await expect(queue).toHaveCount(0);
    } else {
      await items
        .nth(1)
        .getByRole("button", { name: "Queued message 2 actions" })
        .click();
      await expect(
        items.nth(1).getByRole("button", { name: "Edit queued message 2" }),
      ).toBeInViewport();
    }

    await button("Working").click();
    await checkRotation(
      strip.locator('[data-composer-strip-main] svg[data-tone="active"]'),
    );
    await expect(queue).toHaveCount(0);
    await checkStrip();
    await strip.locator("[data-composer-strip-overflow]").click();
    await expect(strip.getByRole("region", { name: "Waiting" })).toBeVisible();
    await page.keyboard.press("Escape");
    await checkStrip();

    if (viewport < 768) {
      await archive.click();
      await expect(archive).toHaveAttribute("aria-pressed", "true");
      await checkStrip();
      await page.keyboard.press("Escape");
      await expect(archive).toHaveAttribute("aria-pressed", "false");
    }

    await button("Idle").click();
    await checkStrip();
    await glance.click();
    const panel = preview.getByRole("region", { name: "Glance" });

    await expect(panel).toBeVisible();
    assert(
      Math.abs(
        (await panel.boundingBox()).width - (await strip.boundingBox()).width,
      ) < 2,
    );
    await strip.locator('[data-panel-toggle="goal"]').click();
    await expect(panel).toHaveCount(0);
    await expect(strip.getByRole("region", { name: "Goal" })).toBeVisible();
    await page.keyboard.press("Escape");
    await button("Empty").click();
    await expect(strip).toHaveCount(0);
    await expect.poll(() => band.evaluate((el) => el.offsetHeight)).toBe(0);
    await draft.fill("Check the station list.\nKeep the map visible.");
    await expect.poll(editorHeight).toBeGreaterThan(compactHeight);
    await button("Recovery").click();
    await preview.getByRole("button", { name: "Retry" }).click();
    await expect(preview.getByRole("alert")).toHaveCount(0);
    await expect(draft).toHaveValue(
      "Check the station list.\nKeep the map visible.",
    );
    await draft.fill("W".repeat(90));
    const textBox = await draft.boundingBox();

    const sendBox = await preview
      .getByRole("button", { name: "Send message", exact: true })
      .boundingBox();

    assert(textBox.y + textBox.height <= sendBox.y + 1);
    await draft.clear();
    await expect.poll(editorHeight).toBe(compactHeight);
    await button("Reset all").click();
    await expect(button("Default")).toHaveAttribute("aria-pressed", "true");
  }

  const ask = strip
    .locator("[data-composer-strip-main] button")
    .filter({ hasText: "Needs you" });

  const drawer = strip.locator('[data-composer-strip-drawer="notices"]');
  const note = drawer.getByLabel("Station ranking answer");
  const queueRows = queue.locator("[data-queued-message-row]");
  const queueToggle = preview.locator("[data-preview-queue-toggle]");
  const queueScroll = queue.locator("[data-queued-messages-scroll]");

  async function checkQueueEdges(...edges) {
    await expect
      .poll(() =>
        queueScroll.evaluate((el) =>
          [
            el.hasAttribute("data-fade-top") && "above",
            el.hasAttribute("data-fade-bottom") && "below",
          ].filter(Boolean),
        ),
      )
      .toEqual(edges);
    await expect(queue.locator("[data-overflow-fade]")).toHaveCount(0);
    await expect(queueScroll).toHaveCSS(
      "mask-image",
      edges.length ? /linear-gradient/ : "none",
    );
  }

  for (const viewport of [1440, 390, 320]) {
    const device = viewport === 1440 ? "desktop" : "phone";
    await page.setViewportSize({
      width: viewport,
      height: viewport === 320 ? 568 : 844,
    });
    await page.goto(new URL("?composer=question&device=" + device, url).href);
    await expect(button("Queue + ask")).toHaveAttribute("aria-pressed", "true");
    await expect(ask).toBeVisible();
    await checkStrip();
    await expect(queueRows).toHaveCount(18);
    await expect(queueToggle).toHaveAttribute("aria-expanded", "true");
    assert((await queue.boundingBox()).height <= 150);
    await checkQueueEdges("below");
    await queueScroll.evaluate((el) => {
      el.scrollTop = (el.scrollHeight - el.clientHeight) / 2;
    });
    await checkQueueEdges("above", "below");
    await queueRows.last().scrollIntoViewIfNeeded();
    await checkQueueEdges("above");
    assert(
      await queueRows.last().evaluate((row) => {
        const area = row
          .closest("[data-queued-messages-scroll]")
          .getBoundingClientRect();

        const last = row.getBoundingClientRect();

        return last.top >= area.top - 1 && last.bottom <= area.bottom + 1;
      }),
    );

    await expect(queueToggle).toBeInViewport({ ratio: 1 });
    await expect(queueToggle).toHaveText("18 queued");
    await queueToggle.click();
    await expect(queueToggle).toHaveAccessibleName(
      "Show all 18 queued messages",
    );
    await expect(queueRows.first()).toBeInViewport();
    await checkQueueEdges();
    await queueToggle.click();
    await expect(queueRows.first()).toBeInViewport();
    await expect(queueRows.first()).toContainText("München Hauptbahnhof");
    await ask.click();
    await expect(drawer.getByRole("radio")).toHaveCount(3);
    await note.fill("Give priority to step-free stations near the river.");
    await note.press("Escape");
    await expect(drawer).toHaveCount(0);
    await ask.click();
    await expect(note).toHaveValue(
      "Give priority to step-free stations near the river.",
    );
    await drawer.getByRole("button", { name: "Submit answer" }).click();
    await expect(ask).toHaveCount(0);
    await expect(
      preview
        .locator('[data-timeline-row-id="u-sent-0"]')
        .getByText("Give priority to step-free stations near the river.", {
          exact: true,
        }),
    ).toBeVisible();
    await expect(queueRows).toHaveCount(18);
    await checkStrip();

    if (device === "desktop") {
      const row = queueRows.nth(2);
      await row.hover();
      await row.getByRole("button", { name: "Edit queued message 3" }).click();

      const edit = queue.getByRole("textbox", {
        name: "Queued message",
        exact: true,
      });

      await expect(queueScroll).toHaveCSS("mask-image", "none");
      await edit.fill("Check rotation with a saved itinerary.");
      await queue.getByRole("button", { name: "Save", exact: true }).click();
      await expect(row).toContainText("Check rotation with a saved itinerary.");
      await row.hover();
      await row
        .getByRole("button", { name: "Delete queued message 3" })
        .click();
      await expect(queueRows).toHaveCount(17);
      await queueRows.first().hover();
      await queueRows
        .first()
        .getByRole("button", { name: "Send queued message 1 now" })
        .click();
      await expect(queueRows).toHaveCount(15);
      await expect(
        preview.locator('[data-timeline-row-id="u-sent-1"]'),
      ).toContainText("recent destination");
    }

    await button("All at once").click();
    await expect(ask).toBeVisible();
    await expect(draft).toHaveValue(/platform-accessibility[.]json/);
    await ask.click();
    await expect(drawer).toBeVisible();
    assert(
      await root.evaluate(() => {
        const inside = (selector) => {
          const rect = document.querySelector(selector).getBoundingClientRect();

          return (
            rect.left >= -1 &&
            rect.right <= innerWidth + 1 &&
            rect.top >= -1 &&
            rect.bottom <= innerHeight + 1
          );
        };

        const queue = document.querySelector("[data-composer-queue-section]");
        const first = queue.querySelector("[data-queued-message-row]");

        if (queue.clientHeight < first.offsetHeight) return false;

        return [
          "[data-composer-strip-drawer]",
          "[data-composer-queue-section]",
          "[data-promptbox]",
          "[data-promptbox-submit-action]",
        ].every(inside);
      }),
      "Combined scene exceeds the frame at " + viewport,
    );
    await drawer.getByRole("button", { name: "Skip" }).click();
    await expect(ask).toHaveCount(0);
    await expect(draft).toHaveValue(/platform-accessibility[.]json/);
    await button("Long chat").click();
    await expect(preview.locator("[data-timeline-row-id]")).toHaveCount(28);
    await expect(draft).toHaveValue("");
    await button("Long draft").click();
    await expect(draft).toHaveValue(/platform-accessibility[.]json/);
    await button("Long labels").click();
    await expect(preview.locator("[data-scene-branch]")).toHaveAccessibleName(
      /regional-timetable/,
    );
    await expect(preview.locator("[data-scene-model]")).toHaveAccessibleName(
      /Extended thinking/,
    );

    if (device === "desktop") {
      const empty = await draft.boundingBox();

      const actions = await preview
        .locator("[data-promptbox-action-row]")
        .boundingBox();

      assert(
        empty.width > 100 &&
          empty.y < actions.y + actions.height &&
          actions.y < empty.y + empty.height,
      );
    }

    await button("Reset all").click();
    await expect(draft).toHaveValue("");
    await expect(queue).toHaveCount(0);
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await button("Desktop").click();
  await button("Busy sidebar").click();
  await expect(
    footer.getByRole("button", { name: "View updates" }),
  ).toBeVisible();
  await expect(
    footer.getByRole("button", { name: /Codex · 12%/ }),
  ).toBeVisible();
  await preview.getByRole("button", { name: /Show 68 subchats/ }).click();
  await expect(preview.locator(".ctf-kid-row")).toHaveCount(68);
  await preview.locator(".ctf-kid-row button").last().click();
  await expect(preview.locator(".ctf-kid-row button").last()).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(footer).toBeInViewport();
  await button("Long alerts").click();
  await expect(
    preview.getByRole("button", { name: "Retry download" }),
  ).toBeVisible();
  await clear();
  await button("Reset all").click();
  const result = preview.getByRole("region", { name: "Glance" });
  const dismiss = strip.getByRole("button", { name: "Not ready" });
  const workingMark = glance.locator('svg[data-tone="active"]');

  for (const viewport of [1440, 390, 320]) {
    const phone = viewport < 768;
    await page.setViewportSize({ width: viewport, height: 844 });
    await page.goto(
      new URL("?composer=glance&device=" + (phone ? "phone" : "desktop"), url)
        .href,
    );
    await expect(glance).toContainText("Working");
    await checkStrip();
    await checkRotation(workingMark);

    if (!phone) {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await checkRotation(workingMark);
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await preview.locator("[data-scene-projects]").click();
      await preview
        .getByRole("menuitem", { name: "Atlas", exact: true })
        .click();
      await checkRotation(
        preview.locator('[data-sidebar-thread-id="0"] .omnyo-spinner'),
      );
    }

    await button("Long recap").click();
    await expect(dismiss).toBeVisible();
    await checkStrip();
    await expect(workingMark).toHaveCount(0);
    assert(
      await glance
        .locator("svg[data-tone]")
        .evaluate((el) => !el.getAnimations().length),
    );
    await glance.click();
    await expect(result).toContainText("previous route.");
    await expect(result).toContainText("platform-accessibility.json");
    await expect(result).toBeVisible();
    assert(await result.evaluate((el) => el.scrollWidth <= el.clientWidth));
    await glance.press("Escape");
    await checkStrip();
    await draft.fill("Keep the map open.");

    if (phone) {
      await archive.click();
      await expect(archive).toHaveAttribute("aria-pressed", "true");
      await checkStrip();
      await archive.click();
    } else {
      const compactBandHeight = (await band.boundingBox()).height;
      await original.click();
      await expect(preview.locator("[data-preview-archive-row]")).toBeVisible();
      await expect
        .poll(async () => (await band.boundingBox()).height)
        .toBeGreaterThan(compactBandHeight);
      await settled();
      const originalHeight = (await band.boundingBox()).height;
      await expect(dismiss).toHaveCount(0);
      await original.click();
      await expect(preview.locator("[data-preview-archive-row]")).toHaveCount(
        0,
      );
      await expect
        .poll(async () => (await band.boundingBox()).height)
        .toBeLessThan(originalHeight);
      await strip.getByRole("button", { name: "Archive", exact: true }).click();
    }

    await expect(glance).toContainText("Archived");
    await strip.getByRole("button", { name: "Undo archive" }).click();
    await expect(draft).toHaveValue("Keep the map open.");
    await dismiss.click();
    await expect(glance).toContainText("Done");
    await expect(dismiss).toHaveCount(0);
    await button("Archive").click();
    await checkStrip();
    await expect(dismiss).toBeVisible();
    await draft.fill("Check a fourth route.");
    await draft.press("Enter");
    await expect(dismiss).toHaveCount(0);
    await checkRotation(workingMark);
  }

  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(new URL("?device=laptop&composer=review", url).href);
  await expect(button("1280 × 720")).toHaveAttribute("aria-pressed", "true");
  await expect(result).toBeVisible();
  await expect(draft).toHaveValue(/platform-accessibility[.]json/);
  assert.deepEqual(
    await root.evaluate(() => [innerWidth, innerHeight]),
    [1280, 720],
  );
  await settled();

  for (const control of [
    result,
    draft,
    preview.locator("[data-promptbox-submit-action]"),
  ]) {
    assert(
      await control.evaluate((el) => {
        const r = el.getBoundingClientRect();

        return (
          r.top >= 0 &&
          r.bottom <= innerHeight &&
          r.left >= 0 &&
          r.right <= innerWidth
        );
      }),
    );
  }

  assert(await draft.evaluate((el) => el.scrollHeight > el.clientHeight));
  await toolbarToggleGlance.click();
  await expect(result).toBeHidden();
  await expect(draft).toHaveValue(/platform-accessibility[.]json/);
  await toolbarToggleGlance.click();
  await expect(result).toBeVisible();
  await button("Queue").click();
  await expect(result).toBeHidden();

  assert.deepEqual(errors, []);
  console.log(
    "PASS: fixed icon rail, picker, glass, Glance, actionable toasts, live controls, menu, switch, sharing, reset, phone and compact composer states",
  );
} finally {
  await browser.close();
}
