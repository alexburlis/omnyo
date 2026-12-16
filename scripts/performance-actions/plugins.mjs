import { createHash } from "node:crypto";

const orderedCatalog =
  "f440c4ea969ec65c51171da00ca4abd5f38b7b64d9c51ab79e71e23bc7dcdb02";

export async function plugins({ page, home, go, click, measure, fill }) {
  const response = await go(
    home + "plugins",
    (r) =>
      r.url() === home + "api/v1/plugin-catalog/search?q=" &&
      r.request().method() === "GET" &&
      r.status() === 200,
  );

  const { results } = await response.json();
  const entries = results.filter((entry) => entry.compatible);
  const byName = (a, b) => a.displayName.localeCompare(b.displayName);

  const byPublished = (a, b) =>
    (Date.parse(b.publishedAt) || 0) - (Date.parse(a.publishedAt) || 0) ||
    byName(a, b);

  const button = (name) => page.getByRole("button", { name, exact: true });
  const link = (name) => page.getByRole("link", { name, exact: true });
  const root = page.locator("#plugins-browse-results");
  const shelf = root.locator("[data-plugin-shelf]");
  const cards = 'button[aria-label^="Open "][aria-label$=" details"]';

  const labels = async (selector) =>
    selector.evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute("aria-label")),
    );

  const visibleCard = (locator) =>
    locator.evaluateAll((nodes) =>
      nodes.some((node) => window.actionVisible(node)),
    );

  const all = shelf.nth(14);
  const ordered = async () => labels(shelf.locator(cards));

  const flat = root
    .locator(cards)
    .and(page.locator(":not([data-plugin-shelf] *)"));

  const shows = async (expected) => {
    if (
      !expected.length ||
      !(await flat.first().isVisible()) ||
      !(await visibleCard(flat))
    )
      return false;
    const visible = await labels(flat);

    return expected
      .slice(0, 6)
      .every(
        ({ displayName }, i) =>
          visible[i] === "Open " + displayName + " details",
      );
  };

  const escape = () => page.keyboard.press("Escape");

  const radio = (name) =>
    page.getByRole("menuitemradio", { name, exact: true });

  const item = (name) => page.getByRole("menuitem", { name, exact: true });
  const voice = button("Open Voice Mode details").first();
  await all.locator(cards).last().waitFor();

  const complete = async () => {
    const [lastInLayout, visible, count, names] = await Promise.all([
      all.locator(cards).last().isVisible(),
      visibleCard(shelf.locator(cards)),
      shelf.count(),
      ordered(),
    ]);

    return (
      lastInLayout &&
      visible &&
      count === 15 &&
      names.length === 58 &&
      createHash("sha256").update(JSON.stringify(names)).digest("hex") ===
        orderedCatalog
    );
  };

  if (!(await complete()))
    throw new Error("Unexpected fixture catalog size or label order");

  await measure(
    "Open plugin card actions",
    () => voice.click({ button: "right" }),
    item("Copy plugin ID"),
  );
  await escape();
  const options = button("New plugin options");
  await click(
    "Inspect plugin creation choices",
    options,
    item("Install from source"),
  );
  await escape();

  const search = page.getByRole("textbox", {
    name: "Search plugins",
    exact: true,
  });

  await fill(
    "Search catalog for Voice Mode",
    search,
    "Voice Mode",
    flat.and(page.locator('button[aria-label="Open Voice Mode details"]')),
  );
  await fill("Clear plugin search", search, "", complete);
  const category = button(/^Filter plugins by category:/u);
  const firstOption = page.getByRole("option").first();
  await click("Browse plugin categories", category, firstOption);
  await click("Filter catalog by category", firstOption, async () => {
    const selected = new URL(page.url()).searchParams.get("category");

    return (
      !!selected &&
      (await all.isHidden()) &&
      (await shows(entries.filter((e) => e.categoryId === selected)))
    );
  });
  await click("Clear category filter", button("Clear filter"), complete);
  await escape();
  const sort = button(/^Sort:/u);
  await click("Open plugin sort choices", sort, radio("Name"));

  const sorted = (name, compare) => async () =>
    (await page.getByRole("menu", { name, exact: true }).isVisible()) &&
    (await shows(entries.toSorted(compare)));

  await click(
    "Sort catalog alphabetically",
    radio("Name"),
    sorted("Sort: Name, ascending", byName),
  );
  await click(
    "Show newly published plugins",
    radio("Published"),
    sorted("Sort: Published, descending", byPublished),
  );
  await click("Restore curated shelves", item("Clear sort"), complete);

  if (await radio("Name").isVisible()) {
    await escape();
    await radio("Name").waitFor({ state: "hidden" });
  }

  await click(
    "Expand official plugin shelf",
    link("View all Omnyo Official"),
    page.getByRole("heading", { name: /Omnyo Official.*plugins/u }),
  );
  await click(
    "Return to catalog from shelf",
    root.getByRole("link", { name: "Browse plugins" }),
    complete,
  );

  const installedSearch = page.getByRole("textbox", {
    name: "Search installed plugins",
  });

  const installedCard = page
    .locator('#plugins-installed-results button[aria-label$=" plugin details"]')
    .first();

  await click(
    "Browse installed plugins",
    link("Installed plugins"),
    async () => {
      const [toolbar, card] = await Promise.all([
        installedSearch.isVisible(),
        installedCard.isVisible(),
      ]);

      return toolbar && card;
    },
  );
  await click("Open full Plugins catalog", link("Browse plugins"), complete);
}

export function observeSendFrame({ threadPath, text }, scope = window) {
  return scope.confirmActionFrame(() => {
    if (scope.location.pathname !== threadPath) return false;
    const match = scope.findActionThread(text);

    if (match?.editor.textContent !== "") return false;

    const stops = match.footer.querySelectorAll(
      '[data-promptbox-submit-group] button[aria-label="Stop run"]',
    );

    return stops.length === 1 && scope.actionVisible(stops[0], { fully: true });
  });
}

export async function messages({
  page,
  inert,
  measure,
  confirmRemoved,
  host,
  round,
  go,
  fill,
  press,
}) {
  await go(inert);

  const label =
    round === 0 ? "Inert action fixture" : "Inert action fixture " + round;

  await page
    .getByTestId("thread-header-title")
    .filter({ hasText: label })
    .waitFor();

  if (new URL(page.url()).pathname !== new URL(inert).pathname)
    throw new Error("Inert fixture route changed");
  const shell = page.getByTestId("app-layout-content-shell");
  const editor = shell.locator('[contenteditable="true"]').first();
  await editor.waitFor();
  const text = "Inspect fixture " + round;
  const draft = (value) => async () => (await editor.textContent()) === value;

  const stop = shell
    .locator("[data-promptbox-submit-group]")
    .getByRole("button", { name: "Stop run", exact: true });

  const threadPath = new URL(inert).pathname;
  const id = threadPath.split("/").pop();

  const message = shell
    .locator("[data-message-column]")
    .getByText(text, { exact: true });

  const stops = host.stops.length;
  const dispatches = host.dispatches.length;
  await fill("Draft a message in an idle chat", editor, text, draft(text));

  const dispatched = () =>
    host.dispatches
      .slice(dispatches)
      .some((d) => d.threadId === id && d.input.includes(text));

  await measure(
    "Send to the inert host",
    () => editor.press("Enter"),
    async () => {
      if (!dispatched()) return false;

      const [visible, draftText, running] = await Promise.all([
        message.isVisible(),
        editor.textContent(),
        stop.isVisible(),
      ]);

      return visible && draftText === "" && running;
    },
    () =>
      dispatched()
        ? page.evaluate(observeSendFrame, { threadPath, text })
        : null,
  );
  const stopped = () => host.stops.slice(stops).includes(id);

  await measure(
    "Stop an active response",
    () => stop.click(),
    async () => stopped() && (await stop.isHidden()),
    () =>
      stopped()
        ? confirmRemoved(
            '[data-testid="app-layout-content-shell"] [data-promptbox-submit-group] button[aria-label="Stop run"]',
          )
        : null,
  );
  await fill("Draft a follow-up after stopping", editor, "Next", draft("Next"));
  await editor.press("ControlOrMeta+A");
  await press("Discard follow-up draft", editor, "Backspace", draft(""));
}
