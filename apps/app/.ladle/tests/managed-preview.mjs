import assert from "node:assert/strict";
import { createPreviewShell } from "../../../server/src/services/previews/preview-shell.ts";
import {
  rewritePreviewCss,
  rewritePreviewHtml,
  rewritePreviewJavaScript,
} from "../../../server/src/services/previews/preview-runtime.ts";

export async function checkManagedPreview(browser, localUrl, expect) {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 910 },
  });

  const contentBase = "/preview-content/test/local";
  const shellPath = "/preview/test/";
  const errors = [];
  let requests = 0;
  page.on("pageerror", (error) => errors.push(error.message));

  try {
    await page.route("**/*", async (route) => {
      const url = new URL(route.request().url());

      if (url.pathname === shellPath) {
        const shell = createPreviewShell("test");

        return route.fulfill({
          headers: Object.fromEntries(shell.headers),
          body: await shell.text(),
        });
      }

      if (url.pathname === shellPath + "access")
        return route.fulfill({
          json: { contentBase, hostPort: localUrl.host },
        });

      if (!url.pathname.startsWith(contentBase + "/")) return route.abort();

      const sourceUrl = new URL(localUrl);
      sourceUrl.pathname = url.pathname.slice(contentBase.length);
      sourceUrl.search = url.search;
      requests++;

      const response = await page.request.get(sourceUrl.href, {
        maxRedirects: 0,
      });

      const contentType = response.headers()["content-type"] ?? "";
      const context = { contentBase, sourceUrl, localUrl };
      let body = await response.body();

      if (contentType.includes("javascript"))
        body = rewritePreviewJavaScript(body.toString(), context);

      if (contentType.includes("text/css"))
        body = rewritePreviewCss(body.toString(), context);

      if (contentType.includes("text/html"))
        body = rewritePreviewHtml(body.toString(), context);

      return route.fulfill({
        status: response.status(),
        contentType,
        body,
        headers: {
          "access-control-allow-origin": "null",
          "cache-control": "no-store",
          "content-security-policy": "sandbox allow-scripts allow-forms",
        },
      });
    });

    const shell = new URL(shellPath, localUrl);
    const editor = page.frameLocator("#preview");
    const frame = editor.frameLocator('iframe[title="Omnyo preview"]');
    const button = (name) => editor.getByRole("button", { name, exact: true });
    const started = Date.now();
    await page.goto(shell.href);
    await expect(
      frame.getByText("What should we check on a smaller screen?"),
    ).toBeVisible({ timeout: 15000 });
    console.log(
      "Sandboxed chat ready",
      Date.now() - started,
      "ms",
      requests,
      "requests",
    );
    assert(requests < 120, "Keep the managed preview bundled");
    await expect(editor.locator(".lab-connection")).toHaveText("Live");
    await button("Phone").click();
    await button("Sidebar").click();
    await expect(
      frame.locator('[data-sidebar-thread-id="thr_op_permission"]').first(),
    ).toBeInViewport();
    await page.goto(shell.href + "?composer=inbox");
    await expect(
      frame.getByRole("heading", {
        name: "Omnyo Sentry Auto-Solve",
        exact: true,
      }),
    ).toBeVisible({ timeout: 15000 });
    await frame.getByRole("button", { name: "Yes, go ahead" }).click();
    await expect(
      frame
        .locator("[data-flow-list]")
        .getByRole("button", { name: /^Omnyo Sentry/ }),
    ).toHaveAttribute("data-status", "Working");
    await page.goto(shell.href + "?composer=inbox&case=pilot");
    await expect(frame.locator("[data-recording-example]")).toBeVisible();
    await frame.getByRole("button", { name: "New chat", exact: true }).click();
    const message = frame.getByLabel("New chat message", { exact: true });
    await expect(message).toBeFocused();
    await page.keyboard.type("Keep my first character");
    await expect(message).toHaveValue("Keep my first character");
    await page.keyboard.press("Escape");
    await expect(frame.locator("[data-recording-example]")).toBeVisible();
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}
