import assert from "node:assert/strict";

export async function checkInbox(browser, url, expect) {
  const page = await browser.newPage({
    viewport: { width: 1460, height: 1010 },
    reducedMotion: "reduce",
  });

  try {
    await page.goto(new URL("?composer=inbox", url).href);
    const preview = page.frameLocator('iframe[title="Omnyo preview"]');
    const button = (name) => preview.getByRole("button", { name, exact: true });
    const list = preview.locator("[data-flow-list]");
    const row = (name) => list.getByRole("button", { name });

    const heading = preview.getByRole("heading", {
      name: "Omnyo Sentry Auto-Solve",
      exact: true,
    });

    await expect(heading).toBeVisible();
    const sections = list.locator("section > button[aria-expanded]");
    await expect(sections).toHaveCount(6);
    assert.deepEqual(
      await sections.evaluateAll((nodes) =>
        nodes.map((node) => node.ariaExpanded),
      ),
      ["true", "true", "true", "false", "false", "false"],
    );
    await button("Yes, go ahead").click();
    await expect(heading).toBeVisible();
    await expect(row(/^Omnyo Sentry/)).toHaveAttribute(
      "data-status",
      "Working",
    );
    await button("Ask again").click();
    await expect(row(/^Omnyo Sentry/)).toHaveAttribute(
      "data-status",
      "Needs you",
    );
    await button("No, leave it as is").click();
    await expect(heading).toBeVisible();
    const pilot = row(/^Knock Twice pilot/);
    await pilot.click();
    await button("Mark unread").click();
    await expect(pilot).toHaveAttribute("data-unread", "true");
    await row(/^Retry failed uploads/).click();
    await button("Back").click();
    await expect(pilot).toHaveAttribute("data-unread", "false");
    await button("Forward").click();
    await expect(row(/^Retry failed uploads/)).toHaveAttribute(
      "aria-current",
      "page",
    );
    await preview.getByRole("tab", { name: "Chats", exact: true }).click();
    await expect(sections).toHaveCount(0);
    await expect(row(/^Omnyo Sentry/)).toHaveCount(0);
    await pilot.hover();
    await expect(pilot.getByText("1m")).toBeVisible();
    await pilot.click();
    await button("Archive current chat").click();
    await expect(pilot).toHaveCount(0);
    await row(/^Archived/).click();
    await expect(pilot).toBeVisible();
    await button("Restore").click();
    await expect(pilot).toHaveCount(0);
  } finally {
    await page.close();
  }
}
