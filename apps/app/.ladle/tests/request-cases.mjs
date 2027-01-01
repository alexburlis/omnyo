import assert from "node:assert/strict";

const desktop = [1270, 810];

const narrow = [940, 690];

const phone = [390, 760];

function request(id, key, name, check, size = desktop) {
  return { id, key, name, check, size };
}

export const requestCases = [
  request(
    "I27",
    "file",
    "File change",
    "Review the path and both lines of the diff. Allow just this edit.",
  ),
  request(
    "I28",
    "scope",
    "Folders and network",
    "Inspect read, write and network access on a phone. Deny without starting work.",
    [320, 568],
  ),
  request(
    "I29",
    "tool",
    "Tool call",
    "Read the issue target and title. Allow the tool for this session.",
    narrow,
  ),
  request(
    "I30",
    "proposal",
    "Scheduled checks",
    "Review the interval, limit and checks. Approve to start waiting.",
  ),
  request(
    "I31",
    "manual",
    "Manual confirmation",
    "Report that the event happened and resume the chat.",
    phone,
  ),
  request(
    "I32",
    "returned",
    "Result arrived",
    "Defer the decision and verify the reminder in history.",
    [320, 568],
  ),
  request(
    "I33",
    "blocked",
    "Blocked by another chat",
    "Open the child request, answer it and check the parent resumes.",
  ),
  request(
    "I34",
    "failure",
    "Retry unavailable",
    "Preserve queued messages when dismissing a failed build.",
    narrow,
  ),
  request(
    "I35",
    "prose",
    "Reply requested",
    "Focus the editor from a plain-text request and answer in the same chat.",
    phone,
  ),
  request(
    "I36",
    "queued",
    "Two pending requests",
    "Resolve the first question without resuming until the second is answered.",
  ),
  request(
    "I37",
    "form",
    "Plugin form",
    "Require a team selection. Keep the choice when minimizing and reopening.",
    narrow,
  ),
  request(
    "I38",
    "external",
    "External step",
    "Simulate sign-in without opening an account or leaving the page.",
    phone,
  ),
  request(
    "I39",
    "unsupported",
    "Plugin unavailable",
    "Dismiss an unsupported request without granting access.",
    [320, 568],
  ),
  request(
    "I40",
    "report",
    "Wait for confirmation",
    "Approve the wait, then confirm the event when it arrives.",
    narrow,
  ),
  request(
    "I41",
    "watch-event",
    "Wait for an event",
    "Approve the wait and check the chat can resume.",
    phone,
  ),
  request(
    "I42",
    "shelve",
    "Shelf proposal",
    "Accept the move to Shelf and bring the chat back.",
  ),
  request(
    "I43",
    "stop-waiting",
    "End a wait",
    "Decline the proposal and keep the original wait.",
    narrow,
  ),
  request(
    "I44",
    "request-loading",
    "Loading request",
    "Keep the draft while the command loads. Only allow a reviewed command.",
  ),
  request(
    "I45",
    "sending",
    "Submitting",
    "Confirm the receipt without sending a second answer.",
    phone,
  ),
  request(
    "I46",
    "unsent",
    "Answer not sent",
    "Recover from disconnection and review the command again.",
    narrow,
  ),
  request(
    "I47",
    "refused",
    "Answer refused",
    "Reload the permission request before granting access.",
    phone,
  ),
  request(
    "I48",
    "changed",
    "Revised request",
    "Check that review shows the revised command and preserves the draft.",
  ),
  request(
    "I49",
    "uncertain",
    "Unknown receipt",
    "Check for an existing receipt before allowing another answer.",
    [320, 568],
  ),
  request(
    "I50",
    "answered",
    "Answered elsewhere",
    "Acknowledge another device’s answer and keep the local draft.",
    narrow,
  ),
  request(
    "I51",
    "interrupted",
    "Interrupted",
    "Dismiss the closed request without restarting the run.",
    phone,
  ),
  request(
    "I52",
    "readonly",
    "Read only",
    "Preserve the visible draft without enabling a response.",
  ),
];

const evidence = {
  file: ["src/search.ts", "500", "150"],
  scope: ["./assets", "./previews", "Download missing icons"],
  tool: [
    "mcp__github__create_issue",
    "demo-studio/player",
    "Captions disappear in full screen",
  ],
  proposal: ["Every 5 minutes for up to 30 minutes", "Check the smoke tests"],
};

const recovery = {
  "request-loading": "Load request",
  sending: "Check status",
  unsent: "Review again",
  refused: "Reload request",
  changed: "Review changes",
  uncertain: "Check status",
  answered: "Got it",
  interrupted: "Got it",
  readonly: null,
};

async function checkRecovery(key, { panel, page, action, history }, expect) {
  const draft = page.locator("[data-workspace-footer] textarea").first();
  const preserved = "Please keep the original file.";
  const send = page.getByRole("button", { name: "Send in mockup" });
  await expect(panel).toHaveAttribute("data-request-status", key);
  await expect(action("Allow once")).toHaveCount(0);
  await expect(draft).toHaveValue(preserved);
  await expect(send).toBeDisabled();

  if (key === "readonly") {
    await expect(draft).not.toBeEditable();

    return;
  }

  await action(recovery[key]).click();
  await expect(draft).toHaveValue(preserved);
  await expect(page.locator("[data-request-status]")).toHaveCount(0);

  if (["answered", "interrupted"].includes(key)) {
    await expect(action("Allow once")).toHaveCount(0);
    await expect(action("Archive")).toBeVisible();
  } else if (["uncertain", "sending"].includes(key)) {
    await expect(action("Finish")).toBeVisible();
    await expect(
      history.getByText("Answer confirmed. The check is running.", {
        exact: true,
      }),
    ).toHaveCount(1);
    await expect(action("Allow once")).toHaveCount(0);
  } else {
    await expect(action("Allow once")).toBeEnabled();

    if (key === "changed") {
      await expect(panel).toContainText("pnpm test -- src/export");
      await expect(panel).not.toContainText("captions.test.ts");
    } else await expect(panel).toContainText("captions.test.ts");
  }
}

export async function checkRequests(sample, expect) {
  for (const { id, key } of requestCases) {
    await sample(id, key, async (view) => {
      const { action, panel, page, history, capture, ids, editor, group } =
        view;

      await expect(
        page.locator("[data-workspace-footer] textarea").first(),
      ).toBeInViewport();
      assert(
        await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
        "Request must fit the chat width",
      );

      for (const button of await panel.getByRole("button").all())
        await expect(button).toBeInViewport({ ratio: 0.98 });
      await ids();

      await capture();

      if (Object.hasOwn(recovery, key)) return checkRecovery(key, view, expect);

      if (Object.hasOwn(evidence, key)) {
        const details = panel.locator("[data-approval-evidence]");
        await expect(details).toHaveAttribute("data-approval-evidence", key);

        for (const text of evidence[key])
          await expect(details).toContainText(text);
      }

      switch (key) {
        case "file":
          await expect(action("Allow for session")).toHaveCount(0);
          await action("Allow once").click();
          break;
        case "scope":
          assert(
            await panel
              .locator(".op-question-body")
              .evaluate((el) => el.scrollHeight <= el.clientHeight + 1),
            "Scope details should fit without scrolling",
          );
          await expect(action("Allow for session")).toBeEnabled();
          await action("Deny").tap();
          await expect(history).toContainText(
            "Left unchanged at your request.",
          );
          await expect(action("Finish")).toHaveCount(0);

          return;
        case "tool":
          await action("Allow for session").click();
          break;
        case "manual":
          await expect(action("Keep waiting")).toBeEnabled();
          await action("It happened").tap();
          break;
        case "returned":
          await expect(action("Continue")).toBeEnabled();
          await action("Remind later").tap();
          await expect(history).toContainText("Reminder set for tomorrow.");
          await expect(action("Resume")).toBeVisible();

          return;
        case "blocked":
          await action("Open Image credits").click();
          await expect(panel).toContainText(
            "Leave out the two uncredited photos?",
          );
          await action("Yes, go ahead").click();
          await group("Working").locator(":scope > button").click();
          await group("Working")
            .getByText("License review", { exact: true })
            .click();
          await expect(history).toContainText(
            "Image credits answered. Continuing the review.",
          );
          break;
        case "failure":
          await expect(action("Retry")).toHaveCount(0);
          await expect(panel).toContainText("2 queued");
          await expect(panel).toContainText("1 scheduled");
          await action("Dismiss").click();
          await expect(
            page.getByRole("button", { name: "Remove queued message" }),
          ).toHaveCount(2);

          return;
        case "prose":
          await action("Reply").tap();
          await expect(editor).toBeFocused();
          await editor.fill("Start with beta testers.");
          await editor.press("Enter");
          await expect(history).toContainText("Start with beta testers.");
          break;
        case "queued":
          await expect(panel).toContainText(
            "Show a matching line below each filename?",
          );
          await action("Yes, go ahead").click();
          await expect(panel).toContainText(
            "Sort matching files by last edit?",
          );
          await expect(panel).toContainText("Question 2 of 2");
          await expect(action("Finish")).toHaveCount(0);
          await action("Yes, go ahead").click();
          break;
        case "form": {
          const team = panel.getByRole("radio", { name: "Engineering" });
          await expect(action("Send answer")).toBeDisabled();
          await editor.fill("Can you explain the options?");
          await editor.press("Enter");
          await expect(action("Send answer")).toBeDisabled();
          await team.click();
          await action("Minimize request").click();
          await action("Review").click();
          await expect(team).toHaveAttribute("aria-checked", "true");
          await action("Send answer").click();
          await expect(history).toContainText("Engineering");
          break;
        }

        case "external": {
          const before = page.url();
          await action("Simulate sign-in").tap();
          assert.equal(page.url(), before);
          assert.equal(page.context().pages().length, 1);
          break;
        }

        case "unsupported":
          await expect(action("Allow once")).toHaveCount(0);
          await action("Dismiss").tap();
          await expect(history).toContainText(
            "Dismissed without sending an answer.",
          );

          return;
        case "report":
          await action("Approve").click();
          await expect(panel).toContainText("Has the build arrived?");
          await action("It happened").click();
          break;
        case "shelve":
          await action("Approve").click();
          await action("Unshelve").click();
          await expect(action("Shelve")).toBeVisible();

          return;
        case "stop-waiting":
          await action("Deny").click();
          await expect(history).toContainText("Still waiting for the build.");
          await expect(action("Resume")).toBeVisible();

          return;
        case "proposal":
        case "watch-event":
          await action("Approve").click();
          await expect(action("Resume")).toBeVisible();
          await expect(action("Finish")).toHaveCount(0);

          return;
        default:
          assert.fail("Missing interaction for " + key);
      }

      await expect(action("Finish")).toBeVisible();
      await expect(page.locator("[data-blocking-question]")).toHaveCount(0);
    });
  }
}
