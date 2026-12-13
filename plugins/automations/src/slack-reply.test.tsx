// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SlackReplyReview, type SlackReview } from "./slack-reply.js";

afterEach(cleanup);

const dm: SlackReview = {
  replyId: "d",
  revision: "r1",
  audienceRevision: "a1",
  project: "Web",
  workspace: "Studio",
  teamId: "T1",
  sender: "Mia",
  senderId: "U1",
  bot: "Reviewer",
  botUserId: "UBOT",
  rootTs: "112.223",
  channelId: "D1",
  audience: { visibility: "dm" },
  text: "Private answer",
  delivery: { state: "draft" },
};

const channel: SlackReview = {
  ...dm,
  replyId: "c",
  channelId: "C1",
  audienceRevision: "a2",
  audience: { visibility: "public", name: "#releases" },
  text: "Public answer",
};

function setup() {
  const onAction = vi.fn();

  const view = (review: SlackReview) => (
    <SlackReplyReview
      review={review}
      busy={false}
      onAction={onAction}
      canOpenPrivateChat
    />
  );

  const { rerender } = render(view(dm));

  return { onAction, show: (review: SlackReview) => rerender(view(review)) };
}

function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}

it("keeps a selected private message tied to its exact audience, text and root through cancellation and switching", () => {
  const { onAction, show } = setup();
  fireEvent.change(screen.getByRole("textbox"), {
    target: { value: "Edited DM" },
  });
  expect(onAction).toHaveBeenLastCalledWith({
    kind: "edit",
    replyId: "d",
    revision: "r1",
    audienceRevision: "a1",
    text: "Edited DM",
  });
  show({ ...dm, text: "Edited DM" });
  click("Review reply to Mia");
  expect(document.activeElement?.textContent).toBe("Approve for Mia only?");
  expect(screen.getByText("Edited DM")).toBeTruthy();
  expect(screen.getByText(/Original thread 112.223/u)).toBeTruthy();
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(document.activeElement?.textContent).toBe("Review reply to Mia");
  click("Review reply to Mia");
  show(channel);
  expect(screen.queryByText("Edited DM")).toBeNull();
  expect(screen.queryByText("Approve for Mia")).toBeNull();
  expect(document.activeElement?.textContent).toBe("Public channel #releases");
  click("Review reply to #releases");
  click("Cancel");
  click("Save privately");
  expect(onAction).toHaveBeenLastCalledWith({
    kind: "save",
    replyId: "c",
    revision: "r1",
    audienceRevision: "a2",
    text: "Public answer",
  });
  show({ ...channel, delivery: { state: "saved" } });
  expect(screen.getByRole("status").textContent).toContain("Saved privately");
  show({ ...dm, text: "Edited DM" });
  click("Review reply to Mia");
  click("Approve for Mia");
  expect(onAction).toHaveBeenLastCalledWith({
    kind: "approve",
    replyId: "d",
    revision: "r1",
    audienceRevision: "a1",
    text: "Edited DM",
  });
  show({
    ...dm,
    text: "Edited DM",
    delivery: { state: "delivered", ts: "199.333" },
  });
  expect(screen.getByRole("status").textContent).toContain(
    "Delivered to Mia. Slack receipt 199.333",
  );
  expect(screen.queryByRole("textbox")).toBeNull();
});

it("withdraws a stale channel decision and never offers resend for an uncertain delivery", () => {
  const { onAction, show } = setup();
  show(channel);
  click("Review reply to #releases");
  expect(screen.getByText("Approve for #releases")).toBeTruthy();
  show({ ...channel, delivery: { state: "blocked", reason: "membership" } });
  expect(screen.getByRole("status").textContent).toContain(
    "Membership changed",
  );
  expect(screen.queryByText("Approve for #releases")).toBeNull();
  click("Save privately");
  show({ ...channel, delivery: { state: "uncertain" } });
  expect(
    screen.queryByRole("button", { name: /Approve|Review|Save/u }),
  ).toBeNull();
  click("Check receipt");
  expect(onAction).toHaveBeenLastCalledWith(
    expect.objectContaining({ kind: "check", replyId: "c" }),
  );
});

it("keeps keyboard input local and focuses invalid text", () => {
  const { show, onAction } = setup();
  show({ ...dm, text: " " });
  click("Review reply to Mia");
  expect(document.activeElement).toBe(screen.getByRole("textbox"));
  expect(screen.getByRole("alert")).toBeTruthy();
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(onAction).not.toHaveBeenCalled();
});

it("copies only an explicitly selected message into the matching draft", () => {
  const onAction = vi.fn();

  const selectedMessage = {
    replyId: "d",
    audienceRevision: "a1",
    text: "Selected excerpt",
  };

  const props = {
    busy: false,
    canOpenPrivateChat: true,
    onAction,
    selectedMessage,
  };

  const { rerender } = render(<SlackReplyReview {...props} review={dm} />);
  click("Use selected message in draft for Mia");
  expect(onAction.mock.calls).toEqual([
    [
      {
        kind: "edit",
        replyId: "d",
        revision: "r1",
        audienceRevision: "a1",
        text: "Selected excerpt",
      },
    ],
  ]);
  rerender(<SlackReplyReview {...props} review={channel} />);
  expect(screen.queryByText(/Use selected message/u)).toBeNull();
  expect(screen.queryByText("Selected excerpt")).toBeNull();
});
