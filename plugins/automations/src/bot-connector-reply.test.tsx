// @vitest-environment jsdom
import Database from "better-sqlite3";
import {
  installTestPluginRuntime,
  loadPluginApp,
  renderSlot,
} from "@omnyo/plugin-sdk/testing/app";
import type { connectorContract } from "./bot-connector-contract.js";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { reviewedInbox } from "./connector-owner-fixture.js";
import { accessView, type botAccessContract } from "./bot-access-contract.js";
import { setupContract } from "./connector-setup-contract.js";
import {
  createFakePluginHost,
  connectorFixture,
} from "./bot-connector-fixture.js";
import { ReplyDetail, ConnectorSetupReview } from "./bot-connector-reply.js";

installTestPluginRuntime();

const app = await loadPluginApp(() => import("../app.js"));

afterEach(cleanup);

it("opens the same receipt from the Bots panel on a newer client without repeating a send", async () => {
  const f = connectorFixture();
  const db = new Database(":memory:");

  try {
    db.exec(f.connectorMigration);
    const service = f.open(db);
    const replyId = service.seed();
    const draft = await service.read(replyId);
    const digest = draft.review!.digest;

    const approved = await service.change({
      action: "approve",
      replyId,
      version: draft.version,
      digest,
    });

    await service.change({
      action: "send",
      replyId,
      version: approved.version,
      digest,
    });
    f.host.ready = false;
    renderSlot<{ subPath: string }, typeof connectorContract>(
      { component: app.navPanels[0]!.component },
      { subPath: "replies/" + replyId },
      {
        rpc: {
          bot_reply_read: ({ replyId }) => service.read(replyId),
          bot_reply_change: (input) => service.change(input),
          bot_reply_diagnostics: (input) =>
            service.handlers.bot_reply_diagnostics(input, f.context),
        },
      },
    );
    await screen.findByRole("heading", { name: "Delivery unconfirmed" });
    expect(screen.getByText(/connector is unavailable/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Send|Retry/ })).toBeNull();
    expect(f.calls).toHaveLength(1);
  } finally {
    db.close();
  }
});

function renderReply() {
  const f = connectorFixture();
  const db = new Database(":memory:");
  db.exec(f.connectorMigration);
  const service = f.open(db);
  const replyId = service.seed();

  const mount = () =>
    render(
      <ReplyDetail
        replyId={replyId}
        read={async () => service.read(replyId)}
        change={async (command) => service.change(command)}
      />,
    );

  const view = mount();

  return { ...f, mount, view, replyId, service, db };
}

const click = async (name: string) =>
  fireEvent.click(await screen.findByRole("button", { name }));

it("reviews a connection in Bots and enables it separately without running the sample", async () => {
  const host = createFakePluginHost({ pluginId: "automations" });

  try {
    const { call, db, live, now } = await reviewedInbox(host);

    type Setup = Pick<
      typeof botAccessContract,
      "bot_access_review" | "bot_access_allow"
    > &
      typeof setupContract;

    renderSlot<{ subPath: string }, Setup>(
      { component: app.navPanels[0]!.component },
      { subPath: "access/web/install-a/1" },
      {
        rpc: {
          bot_access_review: async (input) =>
            accessView.parse(await call("bot_access_review", input)),
          bot_access_allow: async (input) =>
            accessView.parse(await call("bot_access_allow", input)),
          bot_connector_bind: async (input) =>
            setupContract.bot_connector_bind.output.parse(
              await call("bot_connector_bind", input),
            ),
          bot_connector_setup: async (input) =>
            setupContract.bot_connector_setup.output.parse(
              await call("bot_connector_setup", input),
            ),
        },
      },
    );
    await screen.findByText("Change source or resource");
    fireEvent.click(screen.getByText("Change source or resource"));
    expect(screen.getByDisplayValue("U2")).toBeTruthy();
    expect(screen.getByDisplayValue("inbox")).toBeTruthy();
    expect(screen.getByLabelText("dm")).toHaveProperty("checked", true);
    fireEvent.click(screen.getByText("Change source or resource"));
    const date = new Date(now + 3600000);
    fireEvent.change(await screen.findByLabelText("Access expires"), {
      target: {
        value: new Date(date.valueOf() - date.getTimezoneOffset() * 60000)
          .toISOString()
          .slice(0, 16),
      },
    });
    await click("Allow for this rule");
    await click("Try local example");
    expect(live.list("slack.events.receive")).toHaveLength(0);
    expect(screen.getByText(/No work started/)).toBeTruthy();
    await click("Enable new events");
    await click("Pause new events");
    await screen.findByRole("button", { name: "Enable new events" });
    expect(live.list("slack.events.receive")).toHaveLength(0);
    expect(
      db.prepare("SELECT count(*) FROM bot_connector_requests").pluck().get(),
    ).toBe(0);
    expect(
      db.prepare("SELECT count(*) FROM bot_connector_outbox").pluck().get(),
    ).toBe(0);
  } finally {
    await host.harness.dispose();
  }
});

it("restores only the exact pending review across an immediate layout remount", async () => {
  const viewport = { matches: false };

  vi.stubGlobal("matchMedia", () => viewport);
  const f = renderReply();
  const heading = { name: "Approve this exact reply?" };

  try {
    await click("Review draft");
    viewport.matches = true;
    f.view.unmount();
    const compact = f.mount();

    expect(await screen.findByRole("heading", heading)).toBe(
      document.activeElement,
    );
    const draft = await f.service.read(f.replyId);

    await f.service.change({
      action: "save",
      replyId: f.replyId,
      version: draft.version,
      body: "Changed after review",
    });
    viewport.matches = false;
    compact.unmount();
    const wide = f.mount();

    await screen.findByRole("button", { name: "Review draft" });
    expect(screen.queryByRole("heading", heading)).toBeNull();
    await click("Review draft");
    viewport.matches = true;
    wide.unmount();
    await Promise.resolve();
    f.mount();
    await screen.findByRole("button", { name: "Review draft" });
    expect(f.calls).toEqual([]);
  } finally {
    vi.unstubAllGlobals();
    f.db.close();
  }
});

it("keeps a private edit separate from an uncertain delivery, even on reopen", async () => {
  const f = renderReply();

  try {
    await click("Review draft");

    const title = screen.getByRole("heading", {
      name: "Approve this exact reply?",
    });

    expect(document.activeElement).toBe(title);
    fireEvent.keyDown(title, { key: "Escape" });
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Review draft" }),
    );
    expect(f.calls).toEqual([]);
    await click("Review draft");
    expect(screen.getByText(/Everyone in #releases/)).toBeTruthy();
    await click("Approve for #releases");
    await click("Send to #releases");
    await click("Leave on hold");
    expect(screen.getByRole("heading").textContent).toBe(
      "Delivery still on hold",
    );
    expect(screen.getAllByRole("status")).toHaveLength(1);
    fireEvent.click(screen.getByText("Details for support"));

    const url = screen
      .getByRole("link", { name: "Download redacted diagnostics" })
      .getAttribute("href")!;

    expect(JSON.parse(decodeURIComponent(url.split(",")[1]!))).toEqual({
      stage: "uncertain",
      correlationId: f.replyId,
      attempts: 1,
    });
    const editor = screen.getByRole("textbox");
    fireEvent.change(editor, { target: { value: "  " } });
    await click("Save privately");
    expect(screen.getByText(/Enter a message/)).toBeTruthy();
    expect(document.activeElement).toBe(editor);
    fireEvent.change(editor, { target: { value: "Do not post this" } });
    await click("Save privately");
    await waitFor(() =>
      expect(screen.queryByText("Save privately")).toBeNull(),
    );
    f.view.unmount();
    f.mount();
    expect(await screen.findByDisplayValue("Do not post this")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /Send|Retry|Approve/ }),
    ).toBeNull();
    expect(screen.getByText(/Check failed/).textContent).toBe(
      f.calls[0]!.intent.body,
    );
    f.outcomes.push(f.evidence(0, "delivered"));
    await click("Check receipt");
    await screen.findByRole("heading", { name: "Delivered once" });
    expect(
      screen.queryByRole("button", { name: /Send|Stop|Retry/ }),
    ).toBeNull();
    expect(f.calls).toHaveLength(1);
  } finally {
    f.db.close();
  }
});

it("offers retry only after proven rejection and can stop local work without recalling a message", async () => {
  const f = renderReply();

  try {
    await click("Review draft");
    await click("Approve for #releases");
    await click("Send to #releases");
    await screen.findByRole("heading", { name: "Delivery unconfirmed" });
    f.outcomes.push(f.evidence(0, "known-failure"));
    await click("Check receipt");
    await click("Retry to #releases");
    await click("Stop local work only");
    await screen.findByText(/Stop requested/);
    expect(f.stops).toEqual(f.starts);
    expect(f.calls).toHaveLength(2);
    expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Check receipt" })).toBeTruthy();
  } finally {
    f.db.close();
  }
});

it("keeps sample review local, separates enabling and exposes the connection gap", async () => {
  const changes: string[] = [];
  render(
    <ConnectorSetupReview
      setup={{
        status: "paused",
        next: null,
        account: "Reviewer",
        organization: "Org",
        reviewId: "reviewed",
        actors: ["Mia"],
        scopes: ["mention"],
        project: "Web",
        action: "Triage",
        filters: ["alert"],
        output: "private",
        expiresAt: null,
        gapSince: 100,
      }}
      manage={async (action, id) => {
        changes.push(action + id);
      }}
      openAccess={() => {
        throw new Error("unexpected access");
      }}
    />,
  );
  await click("Try local example");
  expect(screen.getByText(/Matches the filters/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Sample actor"), {
    target: { value: "Other" },
  });
  expect(screen.getByText(/Outside the filters/)).toBeTruthy();
  expect(screen.getByText(/No work started/)).toBeTruthy();
  expect(screen.getByText(/skips this gap/)).toBeTruthy();
  await click("Review disconnection");

  const heading = screen.getByRole("heading", {
    name: "Disconnect Reviewer in Web?",
  });

  expect(document.activeElement).toBe(heading);
  fireEvent.keyDown(heading, { key: "Escape" });
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Review disconnection" }),
  );
  await click("Review disconnection");
  await click("Cancel");
  expect(changes).toEqual([]);
  await click("Enable Triage");
  expect(changes).toEqual(["enablereviewed"]);
});

it("opens only the selected private Linear receipt in Work without sharing evidence in the route", async () => {
  const host = createFakePluginHost({ pluginId: "automations" });

  try {
    const { call, key, now } = await reviewedInbox(host);
    const pending = accessView.parse(await call("bot_access_review", key));

    const review = accessView.parse(
      await call("bot_access_allow", {
        ...key,
        reviewId: pending.connection!.reviewId,
        duration: "rule",
        expiresAt: now + 60000,
      }),
    );

    review.pluginId = "omnyo--linear-bot";
    review.grant!.issuer = review.pluginId;
    const scope = review.request.scope;
    scope.operation = "linear.events.receive";
    scope.organizationId = "studio";
    scope.resourceId = "web-team";
    scope.connector = {
      ...scope.connector!,
      actors: ["mia"],
      events: ["entered"],
      details: { assigneeId: "alex", statusIds: "Review" },
    };
    const requestId = "fdc592d8-25aa-4456-8009-c779040966f1";

    type Setup = Pick<typeof botAccessContract, "bot_access_review"> &
      Pick<typeof setupContract, "bot_connector_setup">;

    const slot = renderSlot<{ subPath: string }, Setup>(
      { component: app.navPanels[0]!.component },
      { subPath: "access/web/install-a/1" },
      {
        rpc: {
          bot_access_review: () => review,
          bot_connector_setup: () =>
            setupContract.bot_connector_setup.output.parse({
              state: "enabled",
              version: "v".repeat(64),
              permissions: ["linear.events.receive"],
              since: 0,
              messages: [
                {
                  requestId,
                  replyId: null,
                  session: "1".repeat(64),
                  actor: "mia",
                  source: "issue",
                  at: 0,
                  subject: "WEB-42 · Doing → Review",
                  kind: "entered",
                },
              ],
            }),
        },
      },
    );

    await screen.findByText(/Private Linear conversation · studio · web-team/);
    expect(screen.getByText("WEB-42 · Doing → Review")).toBeTruthy();
    expect(screen.getByText("Enters a selected status · Review")).toBeTruthy();
    await click("Review in Work");
    expect(slot.navigateCalls).toEqual([
      {
        method: "toPluginPanel",
        path: "tasks",
        options: { subPath: "work/all?linear=" + requestId },
      },
    ]);
  } finally {
    await host.harness.dispose();
  }
});

it("moves only a named credential from protected settings and returns to a separate access review", async () => {
  const host = createFakePluginHost({ pluginId: "automations" });

  try {
    const { call, key } = await reviewedInbox(host);
    const review = accessView.parse(await call("bot_access_review", key));
    let linked = false;

    type Setup = Pick<typeof botAccessContract, "bot_access_review"> &
      Pick<typeof setupContract, "bot_connector_bind">;

    const slot = renderSlot<{ subPath: string }, Setup>(
      { component: app.navPanels[0]!.component },
      { subPath: "access/web/install-a/1" },
      {
        rpc: {
          bot_access_review: async () =>
            linked
              ? review
              : { ...review, status: "disconnected", connection: null },
          bot_connector_bind: (input) => {
            expect(input).toEqual({ ...key, credentialKey: "configured" });
            linked = true;

            return "saved" as const;
          },
        },
      },
    );

    await click("Move protected settings to configured");
    await screen.findByRole("button", { name: "Allow for this rule" });
    expect(slot.inspection.rpcCalls.map((row) => row.method)).toEqual([
      "bot_access_review",
      "bot_connector_bind",
      "bot_access_review",
    ]);
  } finally {
    await host.harness.dispose();
  }
});

it("selects just one private message from the same authorized Slack audience for editing", async () => {
  const f = connectorFixture();
  const db = new Database(":memory:");
  const host = createFakePluginHost({ pluginId: "automations" });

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
    const { call, key } = await reviewedInbox(host);
    const { request } = accessView.parse(await call("bot_access_review", key));
    const { intake } = f.route;

    const grant = {
      id: intake.id,
      revision: intake.revision,
      expiresAt: intake.expiresAt,
      duration: "rule" as const,
      state: "active" as const,
      issuer: "omnyo--slack-bot",
      version: "0.1.0",
      accountLabel: "Bot",
      resourceLabel: "releases",
    };

    const row = {
      requestId: replyId,
      session: "1".repeat(64),
      replyId,
      at: 0,
      subject: "Share just this",
      actor: f.event.actorId,
      source: f.event.conversation,
      kind: f.event.kind,
    };

    type Rpc = Pick<
      typeof connectorContract,
      "bot_reply_read" | "bot_reply_change"
    > &
      Pick<typeof botAccessContract, "bot_access_used_by"> &
      Pick<typeof setupContract, "bot_connector_setup">;

    const slot = renderSlot<{ subPath: string }, Rpc>(
      { component: app.navPanels[0]!.component },
      { subPath: "replies/" + replyId },
      {
        rpc: {
          bot_reply_read: () => service.read(replyId),
          bot_reply_change: (input) => service.change(input),
          bot_access_used_by: () => [{ request, grant }],
          bot_connector_setup: () =>
            setupContract.bot_connector_setup.output.parse({
              state: "enabled",
              version: "v".repeat(64),
              permissions: ["slack.events.receive"],
              since: 0,
              messages: [
                row,
                {
                  ...row,
                  session: "2".repeat(64),
                  replyId: null,
                  subject: "Other thread",
                },
                {
                  ...row,
                  replyId: null,
                  actor: "another",
                  subject: "Another sender",
                },
              ],
            }),
        },
      },
    );

    await click("Open private conversation");
    await screen.findByText("Share just this");
    expect(screen.queryByText("Other thread")).toBeNull();
    expect(screen.queryByText("Another sender")).toBeNull();
    await click("Select message");
    await click("Use selected message in draft for #releases");
    expect(screen.getByRole("textbox")).toHaveProperty(
      "value",
      "Share just this",
    );
    expect(slot.inspection.rpcCalls.map((row) => row.method)).toEqual([
      "bot_reply_read",
      "bot_access_used_by",
      "bot_connector_setup",
    ]);
    expect(f.calls).toEqual([]);
  } finally {
    db.close();
    await host.harness.dispose();
  }
});
