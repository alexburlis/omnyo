export function observeThreadFrame({ threadPath, answerText }, scope = window) {
  if (scope.location.pathname !== threadPath) return null;

  const shell = scope.document.querySelector(
    '[data-testid="app-layout-content-shell"]',
  );

  if (!shell || !shell.textContent.includes(answerText)) return null;

  const editors = shell.querySelectorAll('[contenteditable="true"]');

  if (!Array.from(editors).some(scope.actionVisible)) return null;

  const walker = scope.document.createTreeWalker(
    shell,
    scope.NodeFilter.SHOW_TEXT,
  );

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (
      node.textContent === answerText &&
      scope.actionVisible(node.parentElement)
    ) {
      return scope.confirmActionFrame();
    }
  }

  return null;
}

export async function navigation({
  page,
  thread,
  home,
  go,
  click,
  press,
  fill,
  measure,
  hidden,
}) {
  const threadPath = new URL(thread).pathname;
  const projectId = threadPath.split("/")[2];
  const pinned = page.locator(`a[href="${threadPath}"]:visible`).first();
  const shell = page.getByTestId("app-layout-content-shell");
  const editor = shell.locator('[contenteditable="true"]:visible').first();

  const answerText =
    "Performance answer 39. This synthetic completed message is readable.";

  const answer = shell.getByText(answerText, { exact: true });

  const routeReady = (path, showAnswer) => async () => {
    if (new URL(page.url()).pathname !== path) return false;

    const [hasAnswer, hasEditor] = await Promise.all([
      answer.isVisible(),
      editor.isVisible(),
    ]);

    return hasAnswer === showAnswer && hasEditor;
  };

  const threadReady = routeReady(threadPath, true);

  const openThread = (name, trigger) =>
    measure(
      name,
      () => trigger.click(),
      threadReady,
      () => page.evaluate(observeThreadFrame, { threadPath, answerText }),
    );

  const homeReady = routeReady("/", false);

  const command = (id) =>
    page.locator(`[data-app-command="${id}"]:visible`).first();

  const top = page.getByTestId("app-sidebar-top-reserve-row");
  const back = command("history.back");
  const newChat = page.getByRole("dialog", { name: "New chat", exact: true });

  await go(home);
  await editor.waitFor();
  await pinned.waitFor();
  await openThread("Switch to pinned chat", pinned);
  await click(
    "Start a new chat from a thread",
    top.locator('[data-app-command="thread.new"]'),
    newChat.locator('[contenteditable="true"]'),
  );
  await press(
    "Dismiss the new chat launcher",
    newChat.locator('[contenteditable="true"]'),
    "Escape",
    hidden(newChat),
  );
  await click("Go back to the home composer", back, homeReady);
  await openThread(
    "Go forward to the previous chat",
    command("history.forward"),
  );
  const history = page.getByRole("menu", { name: "Back options" });
  const previous = history.getByRole("menuitem").nth(1);
  await measure(
    "Inspect navigation history",
    () => back.click({ button: "right" }),
    previous,
  );
  await click("Jump to a history entry", previous, homeReady);

  await go(thread);
  await pinned.waitFor();
  await editor.waitFor();
  const sidebar = page.getByTestId("window-sidebar-toggle");
  await click("Collapse the sidebar", sidebar, hidden(pinned));
  await click("Expand the sidebar", sidebar, pinned);
  const switcher = page.getByTestId("sidebar-project-switcher");
  const scopeRow = page.locator(`[data-rail-scope-target="${projectId}"]`);

  const project = page
    .getByRole("menu")
    .filter({ has: scopeRow })
    .getByRole("menuitem")
    .and(scopeRow);

  await click("Browse available projects", switcher, project);
  await click(
    "Switch to the fixture project",
    project,
    async () =>
      (await top.getAttribute("data-sidebar-project-scope")) === projectId &&
      (await pinned.isVisible()),
  );
  const clearScope = page.getByRole("menuitem", { name: "Show all projects" });
  await measure(
    "Open project actions",
    () => switcher.click({ button: "right" }),
    clearScope,
  );
  await click(
    "Return to all projects",
    clearScope,
    page.getByRole("button", {
      name: "Switch project, All projects",
      exact: true,
    }),
  );

  await go(home);
  await editor.waitFor();
  await pinned.waitFor();
  const palette = page.getByTestId("command-palette");
  const search = palette.getByRole("combobox", { name: "Search threads" });
  const more = palette.getByRole("option", { name: "Show more threads" });
  const sort = palette.getByRole("button", { name: /^Filter and sort:/u });
  await click(
    "Search recent chats",
    top.locator('[data-app-command="thread.search"]'),
    more,
  );
  await click(
    "Show more recent chats",
    more,
    palette.locator("[data-palette-thread-details]").nth(6),
  );

  const updated = page.getByRole("menuitemradio", {
    name: "Updated at",
    exact: true,
  });

  await click("Open chat search filters", sort, updated);
  await click(
    "Sort chats by last update",
    updated,
    page.getByRole("menuitemradio", {
      name: /^Updated at, descending/u,
      checked: true,
    }),
  );
  await page
    .getByRole("menuitemradio", { name: "Relevance", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await updated.waitFor({ state: "hidden" });

  const result = palette
    .getByRole("option")
    .filter({ hasText: "Performance fixture A" });

  await fill(
    "Find a message by its contents",
    search,
    "synthetic completed",
    result
      .locator("[data-palette-thread-excerpt]")
      .filter({ hasText: "synthetic completed" }),
  );
  await fill(
    "Find a chat by title",
    search,
    "Performance fixture A",
    result
      .locator(".omnyo-thread-title:not([data-palette-thread-excerpt]) mark")
      .first(),
  );
  await openThread("Open a chat from search", result);

  const commands = palette.getByRole("combobox", { name: "Search commands" });

  const active = palette.locator(
    '[data-palette-action-kind][aria-selected="true"]',
  );

  await measure(
    "Open the command palette by shortcut",
    () => page.keyboard.press("ControlOrMeta+Shift+p"),
    active,
  );
  const initial = await active.getAttribute("id");
  await press(
    "Move to the next command",
    commands,
    "ArrowDown",
    async () =>
      (await active.isVisible()) &&
      (await active.getAttribute("id")) !== initial,
  );
  await fill(
    "Find the thread search command",
    commands,
    "Search threads",
    palette.locator(
      '[role="listbox"] > [data-palette-action-kind="drill-in"][aria-selected="true"]',
    ),
  );
  await press("Run thread search from the palette", commands, "Enter", more);
  await press(
    "Return to commands from thread search",
    search,
    "Escape",
    active,
  );
  await commands.press("Escape");
  await palette.waitFor({ state: "hidden" });
}
