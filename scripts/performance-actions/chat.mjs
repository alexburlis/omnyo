import { observeThreadFrame } from "./visibility.mjs";

export async function chat({
  page,
  thread,
  go,
  click,
  press,
  fill,
  measure,
  confirmRemoved,
  hidden,
}) {
  await go(thread);
  const shell = page.getByTestId("app-layout-content-shell");

  const answerText =
    "Performance answer 39. This synthetic completed message is readable.";

  const answer = shell.getByText(answerText, { exact: true });

  const editor = page.locator('[contenteditable="true"]').first();
  const button = (name) => page.getByRole("button", { name, exact: true });
  const escape = () => page.keyboard.press("Escape");
  const textIs = (value) => async () => (await editor.textContent()) === value;
  const selectAll = "ControlOrMeta+A";

  await answer.waitFor({ state: "visible" });
  await editor.waitFor({ state: "visible" });

  const viewport = shell
    .locator("[data-page-scroll-viewport].thread-scrollbar:visible")
    .last();

  const jump = shell.getByRole("button", {
    name: "Jump to latest",
    exact: true,
  });

  const gap = () =>
    viewport.evaluate(
      (node) => node.scrollHeight - node.clientHeight - node.scrollTop,
    );

  await page.waitForFunction(() => {
    const node = document.querySelector(
      '[data-testid="app-layout-content-shell"] [data-page-scroll-viewport].thread-scrollbar',
    );

    return (
      node &&
      node.clientHeight > 0 &&
      node.scrollHeight > node.clientHeight + 100 &&
      node.scrollHeight - node.clientHeight - node.scrollTop <= 4
    );
  });
  const bounds = await viewport.boundingBox();

  if (!bounds || (await gap()) > 4)
    throw new Error("Chat did not open at the latest answer");
  await page.mouse.move(
    bounds.x + bounds.width / 2,
    bounds.y + bounds.height / 2,
  );
  await measure(
    "Scroll to earlier messages",
    () => page.mouse.wheel(0, -1200),
    async () => (await gap()) > 100 && (await jump.isVisible()),
    () =>
      viewport.evaluate((node) =>
        window.confirmActionFrame(() => {
          if (node.scrollHeight - node.clientHeight - node.scrollTop <= 100)
            return false;

          const shell = node.closest(
            '[data-testid="app-layout-content-shell"]',
          );

          const buttons = shell?.querySelectorAll(
            'button[aria-label="Jump to latest"]',
          );

          return buttons?.length === 1 && window.actionVisible(buttons[0]);
        }),
      ),
  );

  const latest = {
    threadPath: new URL(thread).pathname,
    answerText,
    latest: true,
  };

  await measure(
    "Jump to latest answer",
    () => jump.click(),
    async () =>
      (await gap()) <= 4 &&
      (await answer.isVisible()) &&
      (await editor.isVisible()),
    () => page.evaluate(observeThreadFrame, latest),
  );

  const options = page.getByRole("menu", { name: "Message actions" });
  await measure(
    "Inspect answer actions",
    () => answer.click({ button: "right" }),
    options.getByRole("menuitem").first(),
  );
  await measure("Dismiss answer menu", escape, hidden(options));

  const title = page.getByTestId("thread-header-title");
  const original = await title.innerText();
  const rename = page.getByRole("menuitem", { name: "Rename", exact: true });
  const name = page.getByRole("textbox", { name: "Thread name" });
  await measure(
    "Inspect chat title actions",
    () => title.click({ button: "right" }),
    rename,
  );
  await escape();
  await rename.waitFor({ state: "hidden" });
  await measure("Start renaming the chat", () => title.dblclick(), name);
  const draftTitle = "Review workspace notes";
  await fill(
    "Edit chat title",
    name,
    draftTitle,
    async () => (await name.inputValue()) === draftTitle,
  );
  await press(
    "Cancel chat rename",
    name,
    "Escape",
    async () =>
      !(await name.isVisible()) && (await title.innerText()) === original,
  );

  const details = page.getByTestId("thread-composer-meta");
  await click(
    "Inspect chat details",
    page.getByTestId("thread-composer-context"),
    details.getByText("Created", { exact: true }),
  );
  await measure("Dismiss chat details", escape, hidden(details), () =>
    confirmRemoved('[data-testid="thread-composer-meta"]'),
  );

  const model = page
    .locator("[data-model-matrix-row]:visible")
    .filter({ hasText: "Test-Default" })
    .first();

  const search = page.getByPlaceholder("Search models");
  await click(
    "Open chat model picker",
    page
      .getByRole("button", {
        name: /^(Provider, model and reasoning|All models)/u,
      })
      .first(),
    model,
  );
  await fill(
    "Search for an unavailable model",
    search,
    "missing-model",
    page.getByText("No models match your search", { exact: true }),
  );
  await fill("Clear model filter", search, "", model);

  await measure(
    "Close chat model picker",
    escape,
    hidden(model.or(search).filter({ visible: true }).first()),
  );

  await click(
    "Open prompt actions",
    button("Prompt actions"),
    page.getByRole("menuitem", { name: "Attach files" }),
  );
  await escape();

  const file = page
    .locator('input[type="file"][aria-label="Attach files"]')
    .first();

  const remove = button("Remove notes.md");

  const attachment = {
    name: "notes.md",
    mimeType: "text/markdown",
    buffer: Buffer.from("# Review\nSynthetic notes."),
  };

  await measure(
    "Attach a Markdown file",
    () => file.setInputFiles(attachment),
    async () =>
      (await remove.isVisible()) &&
      !(await button("Retry upload of notes.md").isVisible()),
  );
  await click("Remove draft attachment", remove, hidden(remove));

  await press("Type first reply character", editor, "a", textIs("a"));
  await press("Select entire reply", editor, selectAll, () =>
    editor.evaluate((node) => {
      const selection = window.getSelection();

      return (
        node.contains(selection.anchorNode) && selection.toString() === "a"
      );
    }),
  );
  const reply = "Review the changes";
  await measure(
    "Replace selected reply text",
    () => page.keyboard.insertText(reply),
    textIs(reply),
  );
  await press(
    "Insert a line break without sending",
    editor,
    "Alt+Enter",
    editor.locator("p").nth(1),
  );
  const largeDraft = "context ".repeat(16384);
  await fill(
    "Insert 128 KiB into reply",
    editor,
    largeDraft,
    textIs(largeDraft),
  );
  await editor.press(selectAll);
  await press("Clear large reply", editor, "Backspace", textIs(""));

  const commands = page.getByRole("listbox", { name: "Commands" });
  const choices = commands.getByRole("option");
  await press("Open slash commands", editor, "/", choices.nth(1));
  const selected = commands.getByRole("option", { selected: true });
  const previous = await selected.innerText();
  await press(
    "Navigate command results by keyboard",
    editor,
    "ArrowDown",
    async () =>
      (await selected.isVisible()) && (await selected.innerText()) !== previous,
  );
  const command = commands.getByText("security-review", { exact: true });
  await measure(
    "Filter 525 slash commands",
    () => page.keyboard.insertText("security"),
    command,
  );

  const token = editor.locator(
    '[data-prompt-mention-serialized-text="/security-review"]',
  );

  await click("Insert slash command", command, token);
  await editor.press(selectAll);
  await editor.press("Backspace");
  await token.waitFor({ state: "hidden" });

  const workspaceFile = page
    .getByRole("listbox", { name: "Mentions" })
    .getByRole("option")
    .filter({ hasText: "fixture.md" })
    .first();

  const mention = editor
    .locator("[data-prompt-mention]")
    .filter({ hasText: "fixture.md" });

  await fill(
    "Find a workspace file by mention",
    editor,
    "@fixture",
    workspaceFile,
  );
  await click("Insert workspace file mention", workspaceFile, mention);
  await editor.press(selectAll);
  await press("Remove file mention", editor, "Backspace", textIs(""));
}
