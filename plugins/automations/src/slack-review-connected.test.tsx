// @vitest-environment jsdom
import Database from "better-sqlite3";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { connectorFixture } from "./bot-connector-fixture.js";
import { ReplyDetail } from "./bot-connector-reply.js";

afterEach(cleanup);

it("uses the audience review in ReplyDetail and keeps save, approval and send separate", async () => {
  const f = connectorFixture();
  const db = new Database(":memory:");

  try {
    db.exec(f.connectorMigration);
    f.target.slack = {
      workspace: "Studio",
      sender: "Mia",
      botUserId: "UBOT",
      audienceRevision: "a".repeat(64),
      visibility: "public",
    };
    const service = f.open(db);
    const replyId = service.seed();
    f.access.send = async (attempt, authorize) => {
      authorize();
      f.calls.push(attempt);

      return { outcome: "delivered", key: attempt.key, receipt: "200.333" };
    };

    render(
      <ReplyDetail
        replyId={replyId}
        read={async () => service.read(replyId)}
        change={async (command) => service.change(command)}
      />,
    );
    const body = await screen.findByRole("textbox");
    expect(screen.getByText(/Original thread root/u)).toBeTruthy();
    fireEvent.change(body, { target: { value: "Public reply" } });
    expect(
      screen
        .getByRole("button", { name: "Review reply to #releases" })
        .hasAttribute("disabled"),
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Save privately" }));
    await screen.findByText(/Saved privately/u);
    fireEvent.click(
      screen.getByRole("button", { name: "Review reply to #releases" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Approve for #releases" }),
    );

    const send = await screen.findByRole("button", {
      name: "Send to #releases",
    });

    expect(f.calls).toHaveLength(0);
    fireEvent.click(send);
    await screen.findByText("Slack receipt 200.333");
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]?.intent.body).toBe("Public reply");
  } finally {
    db.close();
  }
});
