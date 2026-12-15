import { createHmac } from "node:crypto";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { guardAnonymousGateRequests } from "../../src/request-context.js";

const paths = [
  "/api/v1/plugins/sentry/http/webhook",
  "/api/v1/plugins/omnyo--slack-bot/http/events",
  "/api/v1/plugins/omnyo--linear-bot/http/webhook",
  "/api/v1/plugins/automations/http/webhooks/build_4-A",
];

function receiver() {
  const app = new Hono();
  const receipts: string[] = [];
  app.use("*", guardAnonymousGateRequests);

  const sign = (body: string) =>
    createHmac("sha256", "inert fixture").update(body).digest("hex");

  paths.forEach((path) =>
    app.post(path, async (c) => {
      const body = await c.req.text();

      if (c.req.header("signature") !== sign(body)) return c.body(null, 401);

      if (body !== "installed/workspace") return c.body(null, 403);
      receipts.push(body);

      return c.body(null, 202);
    }),
  );
  app.all("*", (c) => c.body(null, 418));

  return { app, receipts, sign };
}

describe("signed plugin intake", () => {
  it.each(paths)(
    "keeps %s inert until verified, direct and via Relay",
    async (path) => {
      const { app, receipts, sign } = receiver();

      for (const routed of [true, false]) {
        const post = (body: string, signature = sign(body)) =>
          app.request(path, {
            method: "POST",
            body,
            headers: routed
              ? { "x-omnyo-gate-auth": "anonymous", signature }
              : { signature },
          });

        expect((await post("installed/workspace", "bad")).status).toBe(401);
        expect((await post("another/workspace")).status).toBe(403);
        expect((await post("installed/workspace")).status).toBe(202);
      }

      expect(receipts).toEqual(["installed/workspace", "installed/workspace"]);
    },
  );

  it("limits both entry points before verification and leaves missing handlers unavailable", async () => {
    const { app, receipts } = receiver();

    for (const routed of [true, false]) {
      const headers = new Headers();

      if (routed) headers.set("x-omnyo-gate-auth", "anonymous");

      for (const path of paths.slice(1)) {
        expect(
          (
            await app.request(path, {
              method: "POST",
              headers,
              body: "x".repeat(65537),
            })
          ).status,
        ).toBe(413);
      }
    }

    const empty = new Hono();
    empty.use("*", guardAnonymousGateRequests);
    expect(
      (
        await empty.request(paths[1], {
          method: "POST",
          headers: { "x-omnyo-gate-auth": "anonymous" },
        })
      ).status,
    ).toBe(404);
    expect(receipts).toEqual([]);
  });

  it("denies lookalikes even with a catch-all handler", async () => {
    const { app } = receiver();
    const headers = { "x-omnyo-gate-auth": "anonymous" };

    for (const path of [
      "/api/v1/plugins/slack-bot/http/events",
      "/api/v1/plugins/linear-bot/http/webhook",
      "/api/v1/plugins/automations/http/webhooks/",
      "/api/v1/plugins/automations/http/webhooks/" + "a".repeat(129),
      paths[1].replace("events", "%65vents"),
      paths[2] + "/",
      paths[3] + "/next",
      paths[3] + "%2Fmore",
      paths[3] + ".",
    ])
      expect(
        (await app.request(path, { method: "POST", headers })).status,
        path,
      ).toBe(404);

    for (const path of paths)
      expect((await app.request(path, { headers })).status).toBe(404);
  });
});
