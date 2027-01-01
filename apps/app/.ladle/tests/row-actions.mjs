import assert from "node:assert/strict";

async function assertBackdrop(page, controls) {
  const box = await controls.boundingBox();
  assert(box && box.width > 0);
  const clip = { ...box, x: box.x - 16, width: box.width + 16 };

  const capture = (rule = "") =>
    page.screenshot({
      clip,
      animations: "disabled",
      style: `
      [data-queued-message-row] {
        background: repeating-linear-gradient(90deg, var(--canvas) 0 6px, var(--muted) 6px 12px);
      }
      [data-queued-message-metadata] { visibility: hidden }
      ${rule}
    `,
    });

  const withIcons = await capture();

  const visible = await capture(
    "[data-queued-message-actions] [data-icon-root] { visibility: hidden !important }",
  );

  const empty = await capture(
    "[data-queued-message-actions] { visibility: hidden !important }",
  );

  const [iconDelta, backdropDelta] = await page.evaluate(
    async (images) => {
      const canvas = document.createElement("canvas");
      const context = canvas.getContext("2d", { willReadFrequently: true });
      const pixels = [];

      for (const png of images) {
        const image = new Image();
        image.src = "data:image/png;base64," + png;
        await image.decode();
        canvas.width = image.width;
        canvas.height = image.height;
        context.drawImage(image, 0, 0);
        pixels.push(context.getImageData(0, 0, image.width, image.height).data);
      }

      return [pixels[0], pixels[2]].map((sample) =>
        sample.reduce(
          (peak, value, i) => Math.max(peak, Math.abs(value - pixels[1][i])),
          0,
        ),
      );
    },
    [withIcons, visible, empty].map((image) => image.toString("base64")),
  );

  assert(iconDelta > 1, "Missing action icons");
  assert(backdropDelta <= 1, "Row actions painted over the composer");
}

export async function checkRowActions(browser, url, expect) {
  for (const [width, hasTouch] of [
    [1440, false],
    [320, true],
    [1024, true],
  ]) {
    const page = await browser.newPage({
      viewport: { width, height: 844 },
      hasTouch,
      reducedMotion: "reduce",
    });

    try {
      page.setDefaultTimeout(30_000);
      await page.goto(new URL("?composer=question", url).href, {
        timeout: 60_000,
      });
      await page.getByRole("button", { name: "Original", exact: true }).click();
      const frame = page.frameLocator('iframe[title="Omnyo preview"]');

      await frame
        .locator("[data-preview-layout=original]")
        .waitFor({ state: "visible", timeout: 60_000 });
      const queue = frame.locator("[data-composer-queue-section]");
      const row = queue.locator("[data-queued-message-row]").nth(1);
      const controls = row.locator("[data-queued-message-actions]");
      const edit = row.getByRole("button", { name: "Edit queued message 2" });
      await expect(row.locator("[data-queued-message-wait]")).toContainText(
        "Scheduled",
      );

      if (hasTouch) {
        const more = row.getByRole("button", {
          name: "Queued message 2 actions",
        });

        await expect(more).toBeInViewport();
        await expect(controls).toHaveCSS("opacity", "1");
        await expect(edit).toBeHidden();
        await assertBackdrop(page, controls);
        await more.tap();
      } else {
        await expect(controls).toHaveCSS("opacity", "0");
        await row.hover();
      }

      await expect(controls).toHaveCSS("opacity", "1");
      await expect(edit).toBeInViewport({ ratio: 0.999 });
      await expect(
        row.getByRole("button", { name: "Queued message 2 actions" }),
      ).toBeHidden();
      const text = row.locator("[data-queued-message-metadata]");
      await expect(text.locator("..")).toHaveCSS(
        "mask-image",
        /linear-gradient/,
      );
      const bounds = await text.boundingBox();
      assert(bounds.x + bounds.width < (await controls.boundingBox()).x);

      for (const dark of [true, false]) {
        await frame
          .locator("html")
          .evaluate((root, on) => root.classList.toggle("dark", on), dark);
        await assertBackdrop(page, controls);
      }

      await edit.click({ trial: true });

      if (!hasTouch) {
        await page.mouse.move(0, 0);
        await expect(controls).toHaveCSS("opacity", "0");
        await row
          .getByRole("button", { name: "Reorder queued message 2" })
          .press("Tab");
        await expect(controls).toHaveCSS("opacity", "1");
        await expect(controls.locator("button:focus")).toHaveCount(1);
      }

      await expect(queue.locator("[data-queued-messages-scroll]")).toHaveCSS(
        "mask-image",
        /linear-gradient/,
      );
    } finally {
      await page.close();
    }
  }
}
