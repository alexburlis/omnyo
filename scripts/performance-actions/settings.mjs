export function shortcutRestored(nodes, filtered, scope = window) {
  return nodes.some(
    (node) =>
      !filtered.includes(node.getAttribute("aria-label")) &&
      scope.actionVisible(node, { fully: true }),
  );
}

export async function settings({ page, home, go, click, press, fill, hidden }) {
  await go(home);
  const account = page.getByTestId("account-card");
  const railAccount = page.getByTestId("rail-account-button");
  const settingsButton = account.getByRole("button", { name: /^Settings/ });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const field = (name) => page.getByRole("textbox", { name, exact: true });
  const item = (name) => page.getByRole("menuitem", { name });

  const section = (name) =>
    page
      .getByTestId("settings-sidebar-body")
      .getByRole("link", { name, exact: true });

  const dismiss = async (option) => {
    await page.keyboard.press("Escape");
    await option.waitFor({ state: "hidden" });
  };

  await railAccount.waitFor({ state: "visible" });
  await click("Open account card", railAccount, settingsButton);
  const dark = account.getByRole("menuitemradio", { name: "Dark" });
  await click(
    "Expand quick theme choices",
    account.getByRole("button", { name: /^Theme/ }),
    dark,
  );
  await click(
    "Apply dark theme",
    dark,
    page
      .locator("html.dark")
      .getByRole("menuitemradio", { name: "Dark", checked: true }),
  );
  await account.getByRole("menuitemradio", { name: "System" }).click();
  await account
    .getByRole("menuitemradio", { name: "System", checked: true })
    .waitFor();

  const navigateOnCreate = (checked) =>
    page.getByRole("switch", {
      name: "Navigate to threads on creation",
      checked,
    });

  await click("Open general settings", settingsButton, navigateOnCreate(true));
  await click(
    "Stay on new chat after creation",
    navigateOnCreate(true),
    navigateOnCreate(false),
  );
  await navigateOnCreate(false).click();
  await navigateOnCreate(true).waitFor();
  const steer = item(/^Steer/);
  await click(
    "Inspect follow-up behavior",
    button("Default thread followup behavior"),
    steer,
  );
  await dismiss(steer);

  if (!(await section("Appearance").isVisible())) {
    await page
      .getByRole("button", { name: "Show sidebar", exact: true })
      .click();
    await section("Appearance").waitFor();
  }

  await click(
    "Open appearance preferences",
    section("Appearance"),
    button("Theme"),
  );
  const palette = item(/^Nord$/);
  await click("Browse color palettes", button("Palette"), palette);
  await dismiss(palette);

  const width = button("Chat width");
  const wide = item(/^Wide/);
  const preview = page.getByTestId("chat-width-mockup");
  await click("Open chat width presets", width, wide);
  await click(
    "Preview wide chat layout",
    wide,
    preview.getByText("1,120 px", { exact: true }),
  );
  await width.click();
  await item(/^Standard/).click();
  await preview.getByText("836 px", { exact: true }).waitFor();

  const search = field("Search keyboard shortcuts");
  const newChat = button(/^Record shortcut for New chat,/);
  const recording = button(/^Recording shortcut for New chat\./);
  const sidebar = button(/^Record shortcut for Toggle sidebar,/);
  await click("Open keyboard shortcuts", section("Keyboard"), search);
  await sidebar.waitFor();
  await fill("Find new chat shortcut", search, "New chat", hidden(sidebar));
  await click("Record new chat shortcut", newChat, recording);
  await press("Cancel shortcut recording", recording, "Escape", newChat);
  const shortcuts = page.locator('button[aria-label^="Record shortcut for "]');

  const filtered = await shortcuts.evaluateAll((nodes) =>
    nodes.map((node) => node.getAttribute("aria-label")),
  );

  await fill(
    "Clear shortcut search",
    search,
    "",
    async () =>
      (await sidebar.isVisible()) &&
      (await search.inputValue()) === "" &&
      (await shortcuts.evaluateAll(shortcutRestored, filtered)),
  );

  const providerActions = page
    .locator('section button[aria-label^="Actions for "]')
    .first();

  await click(
    "View configured providers",
    section("Providers"),
    providerActions,
  );
  const makeDefault = item(/^Make default$/);
  await click("Inspect provider actions", providerActions, makeDefault);
  await dismiss(makeDefault);
  await click(
    "View project settings list",
    section("Projects"),
    page.locator("[data-project-row] a").first(),
  );
  await click(
    "View connected machines",
    section("Machines"),
    page.locator('a[href^="/settings/machines/"]').first(),
  );
  await click("Open team profile", section("Team"), field("Display name"));

  const source = field("Marketplace source");
  await click(
    "View plugin marketplaces",
    section("Plugin marketplaces"),
    source,
  );
  await fill(
    "Enter Git marketplace source",
    source,
    "git:https://example.invalid/plugins.git",
    field("Marketplace subdirectory"),
  );

  const child = item(/^Child threads$/);

  const archive = page.locator("section").filter({
    has: page.locator('input[aria-label="Search archived threads"]'),
  });

  const archiveButton = (name) =>
    archive.getByRole("button", { name, exact: true });

  await click(
    "View archived chats",
    section("Archived threads"),
    archive.getByText("Nothing archived yet", { exact: true }),
  );
  await click(
    "Open archive filters",
    archiveButton("Filter archived thread type: All threads"),
    child,
  );
  await click(
    "Filter archive to child chats",
    child,
    archiveButton("Show all archived threads"),
  );
}
