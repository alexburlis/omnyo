import { expect, it, onTestFinished } from "vitest";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import { accessView } from "./bot-access-contract.js";
import { setupContract } from "./connector-setup-contract.js";
import { createConnectorIntake, digest } from "./bot-connector-intake.js";
import { reviewedInbox } from "./connector-owner-fixture.js";

it("keeps a connector paused until reviewed, separates the local workspace, and never resumes old work", async () => {
  const host = createFakePluginHost({ pluginId: "automations" });
  onTestFinished(() => host.harness.dispose());
  const fixture = await reviewedInbox(host);
  const { db, ctx, call, live, key, now } = fixture;
  const review = accessView.parse(await call("bot_access_review", key));
  expect(review.status).toBe("review");

  const granted = accessView.parse(
    await call("bot_access_allow", {
      ...key,
      reviewId: review.connection!.reviewId,
      duration: "rule",
      expiresAt: now + 60000,
    }),
  );

  expect(granted.status).toBe("ready");

  const inspect = async (command: object) =>
    setupContract.bot_connector_setup.output.parse(
      await call("bot_connector_setup", { ...key, command }),
    );

  const toggle = (kind: "pause" | "enable", version: string) =>
    inspect({ kind, version, reviewId: granted.connection!.reviewId });

  const paused = await inspect({ kind: "status" });
  expect(paused.state).toBe("paused");

  const source = {
    connector: "slack" as const,
    installationId: "app-T1",
    connectionId: "inbox",
    workspaceId: "T1",
    kind: "dm",
    actorId: "U2",
    conversation: "D1",
    rootId: "root",
    digest: digest("private"),
    reference: "R1",
    objectId: "r1",
    eventId: "evt",
    revision: "r1",
    expiresAt: now + 50000,
  };

  const intake = createConnectorIntake(
    db,
    {
      ...live.access,
      reserveRequest: (a) => live.reserve(a, "Private request"),
    },
    () => true,
    Date.now,
  );

  expect(() => intake.stage(source)).toThrow();
  const enabled = await toggle("enable", paused.version);
  await expect(toggle("enable", paused.version)).rejects.toThrow();
  expect(() => intake.stage({ ...source, actorId: "U4" })).toThrow();
  const first = intake.stage(source);
  expect(intake.stage(source)).toBe(first);
  const request = intake.pending()[0]!;
  const old = intake.request(request);
  expect(old.route.workspaceId).toBe("owner-scope");
  expect(old.source.workspaceId).toBe("T1");
  fixture.remove();
  expect(intake.dispatch(request)).toBe("held");
  fixture.restore();
  const stopped = await toggle("pause", enabled.version);
  await toggle("enable", stopped.version);
  expect(intake.dispatch(request)).toBe("held");
  intake.stage({ ...source, eventId: "evt2", objectId: "r2", revision: "r2" });
  expect(intake.dispatch(intake.pending()[1]!)).toBe("admitted");
  const current = await inspect({ kind: "status" });
  expect(current.messages).toMatchObject([
    { actor: "U2", subject: "Private request", replyId: null },
  ]);
  expect(
    db.prepare("SELECT count(*) FROM bot_connector_outbox").pluck().get(),
  ).toBe(0);
  fixture.membership(false);
  expect((await inspect({ kind: "status" })).messages).toEqual([]);
  fixture.membership(true);

  const disconnect = {
    ...key,
    command: {
      kind: "disconnect",
      version: current.version,
      reviewId: granted.connection!.reviewId,
    },
  };

  await expect(
    host.harness.callRpc("bot_connector_setup", disconnect, {
      ...ctx,
      experimental_humanActionContext: {
        ...ctx.experimental_humanActionContext!,
        ownerAdminInteractive: false,
      },
    }),
  ).rejects.toThrow();
  expect(live.list("slack.events.receive")).toHaveLength(1);
  db.prepare("UPDATE bot_profiles SET role_revision=role_revision+1").run();
  expect(live.list("slack.events.receive")).toHaveLength(0);
  db.prepare("UPDATE bot_profiles SET role_revision=role_revision-1").run();
  await call("bot_connector_setup", disconnect);
  expect(await call("bot_access_review", key)).toMatchObject({
    grant: { state: "revoked" },
  });
  expect(
    db
      .prepare("SELECT DISTINCT phase FROM bot_connector_requests")
      .pluck()
      .all(),
  ).toEqual(["stopped"]);
  expect(live.list("slack.events.receive")).toHaveLength(0);
});
