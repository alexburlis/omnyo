// @vitest-environment jsdom
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { renderSlot } from "@omnyo/plugin-sdk/testing/app";
import { BotDraftInspector } from "../components/bot-draft.js";
import { draftCommand, type DraftView } from "../bot-draft-contract.js";

afterEach(cleanup);

function setup() {
  const commands: string[] = [];
  const id = "bot-00112233-4455-6677-8899-aabbccddeeff";
  const digest = "a".repeat(64);
  const head = "b".repeat(40);
  const branch = "github/auto-" + id;

  const pushed = {
    owner: "owner",
    pushAttempt: crypto.randomUUID(),
    approvedAt: 1,
    expiresAt: Date.now() + 60000,
  };

  const drafting = { ...pushed, draftAttempt: crypto.randomUUID() };

  const view: DraftView = {
    digest,
    patch: "+tested fixture",
    state: { phase: "review" },
    intent: {
      repo: "sample/repo",
      number: 42,
      requestId: "request",
      repositoryId: 17,
      projectId: "Website",
      accountRevision: "account",
      connectionRevision: "connection",
      title: "fix: Restore the fixture",
      body: "Large Diff Notice:\nFull description\n<!-- omnyo-github-auto-run:" + id + " -->",
      runId: id,
      baseBranch: "topic",
      baseSha: head,
      branch,
      head,
      publishedHead: head,
      tree: head,
      files: ["web/fixture.json"],
      draft: true,
      patchDigest: digest,
      bindingDigest: digest,
      changeDigest: digest,
      checks: [{ name: "web tests", result: "passed", head, patchDigest: digest }],
      identity: { mode: "personal", login: "reviewer", accountId: "7", actorId: 7 },
    },
  };

  const slot = renderSlot(
    { component: BotDraftInspector },
    { repo: "sample/repo", number: 42 },
    {
      rpc: {
        draftRequests: () => ["request"],
        botDraft: (input) => {
          const command = draftCommand.parse(input);
          commands.push(command.action);

          if (command.action !== "review") expect(command.digest).toBe(digest);

          if (command.action === "decline") view.state = { phase: "private" };

          if (command.action === "approve") view.state = { phase: "drafting", ...drafting };

          if (command.action === "check")
            view.state = { phase: "delivered", ...drafting, number: 87 };

          return structuredClone(view);
        },
      },
    },
  );

  return { commands, slot, branch };
}

it("shows the reviewed text, holds an unknown draft and reconciles without a second write", async () => {
  const { commands, slot, branch } = setup();

  try {
    const open = await screen.findByRole("button", { name: /Review tested patch/ });
    fireEvent.click(open);
    const approve = await screen.findByRole("button", { name: "Push branch and open draft PR" });
    expect(screen.getByText("fix: Restore the fixture", { exact: false })).toBeTruthy();
    expect(screen.getByText(/Full description/).textContent).toContain(
      "<!-- omnyo-github-auto-run:",
    );
    expect(screen.getByText("web/fixture.json")).toBeTruthy();
    expect(screen.getByText("web tests · Passed")).toBeTruthy();
    expect(screen.getByText(branch)).toBeTruthy();
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Publish a draft PR" }),
    );
    fireEvent.click(approve);
    const check = await screen.findByRole("button", { name: "Check draft receipt" });
    expect(screen.getByRole("status").textContent).toContain("Branch pushed · Draft unknown");
    expect(screen.getByRole("link", { name: /View pushed branch/ }).getAttribute("href")).toBe(
      "https://github.com/sample/repo/tree/" + branch,
    );
    expect(screen.queryByRole("button", { name: /Push branch/ })).toBeNull();
    fireEvent.click(check);
    expect(
      (await screen.findByRole("link", { name: "Open draft PR #87" })).getAttribute("href"),
    ).toBe("https://github.com/sample/repo/pull/87");
    expect(commands).toEqual(["review", "approve", "check"]);
  } finally {
    slot.lifecycle.unmount();
  }
});

it("minimizes on Escape, returns focus and cancels with the patch intact", async () => {
  const { commands, slot } = setup();

  try {
    const open = await screen.findByRole("button", { name: /Review tested patch/ });
    fireEvent.click(open);
    const decline = await screen.findByRole("button", { name: "Keep patch private" });
    fireEvent.keyDown(decline, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(open));
    expect(commands).toEqual(["review"]);
    fireEvent.click(open);
    fireEvent.click(await screen.findByRole("button", { name: "Keep patch private" }));
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toContain("Patch kept private"),
    );
    expect(commands).toEqual(["review", "review", "decline"]);
  } finally {
    slot.lifecycle.unmount();
  }
});
