// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import {
  MobileNeedsYouProvider,
  MobileNeedsYouHeaderButton,
  MobileNeedsYouRow,
  useMobileNeedsYouPresentation,
} from "./mobile-needs-you";

afterEach(cleanup);

function Chat({ requestKey }: { requestKey: string | null }) {
  return (
    <MobileNeedsYouProvider>
      <ChatContent requestKey={requestKey} />
    </MobileNeedsYouProvider>
  );
}

function ChatContent({ requestKey }: { requestKey: string | null }) {
  const presentation = useMobileNeedsYouPresentation("thr_mobile", requestKey);

  return (
    <>
      <MobileNeedsYouHeaderButton threadId="thr_mobile" />
      {requestKey !== null && presentation.presentation !== "chat" ? (
        <MobileNeedsYouRow
          text="Choose a destination"
          onReply={presentation.reply}
          onDismiss={presentation.dismiss}
        />
      ) : (
        <textarea aria-label="Chat" />
      )}
      {presentation.presentation === "reply" ? (
        <div role="dialog">Choose a destination</div>
      ) : null}
    </>
  );
}

it("returns to chat without resolving the request and reopens it from the header", () => {
  const { rerender } = render(<Chat requestKey="native:q1:1" />);

  fireEvent.click(
    screen.getByRole("button", { name: "Dismiss request and return to chat" }),
  );
  expect(screen.getByRole("textbox", { name: "Chat" })).toBeTruthy();
  fireEvent.click(
    screen.getByRole("button", { name: "Needs you: reopen pending request" }),
  );
  expect(screen.getByRole("dialog").textContent).toBe("Choose a destination");
  fireEvent.click(
    screen.getByRole("button", { name: "Dismiss request and return to chat" }),
  );

  rerender(<Chat requestKey="native:q1:2" />);
  expect(screen.getByRole("button", { name: "Reply" })).toBeTruthy();
  expect(screen.queryByRole("textbox")).toBeNull();

  rerender(<Chat requestKey={null} />);
  expect(
    screen.queryByRole("button", { name: "Needs you: reopen pending request" }),
  ).toBeNull();
});

it("opens the exact ask through Reply", () => {
  render(<Chat requestKey="inbox:ask" />);
  fireEvent.click(screen.getByRole("button", { name: "Reply" }));
  expect(screen.getByRole("dialog").textContent).toBe("Choose a destination");
});

it("keeps two panes showing the same chat independent", () => {
  render(
    <>
      <Chat requestKey="native:q1:1" />
      <Chat requestKey="native:q1:1" />
    </>,
  );
  fireEvent.click(
    screen.getAllByRole("button", {
      name: "Dismiss request and return to chat",
    })[0]!,
  );
  expect(screen.getAllByRole("textbox", { name: "Chat" })).toHaveLength(1);
  expect(screen.getAllByRole("button", { name: "Reply" })).toHaveLength(1);
});
