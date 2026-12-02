import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { issueGateCookie } from "./gate-cookie.js";
import { GATE_USER_ROLE_HEADER } from "./protocol-headers.js";
import {
  type Harness,
  type TestUser,
  cookiePair,
  send,
  startHarness,
} from "../../test/gate-test-harness.js";
import { GATE_KEY_LABEL, derivePurposeKey } from "./signed-token.js";

const OWNER_HOST = "sawyer.relay.test";

const SECOND_OWNER_HOST = "finn.relay.test";

let h: Harness;

let owner: TestUser;

let secondOwner: TestUser;

function cookieFor(user: TestUser, host: string): string {
  const issued = issueGateCookie(
    derivePurposeKey(h.config.betterAuthSecret, GATE_KEY_LABEL),
    {
      userId: user.id,
      host,
      sessionId: user.sessionId,
      sessionExpiresAt: h.clock.now() + 24 * 60 * 60 * 1000,
    },
    h.clock.now(),
  );

  return cookiePair(issued.setCookie);
}

beforeEach(async () => {
  h = await startHarness();
  owner = h.addUser("sawyer");
  h.addServer(owner.id, "sawyer");
  h.tunnels.connect("sawyer");

  secondOwner = h.addUser("finn");
  h.addServer(secondOwner.id, "finn");
  h.tunnels.connect("finn");
});

afterEach(async () => {
  await h.close();
});

describe("gate immutable asset cache", () => {
  it("keeps auth enforcement and caches public immutable assets per tenant and encoding", async () => {
    h.tunnels.origin = (request) => {
      const acceptEncoding =
        new Headers(request.headers).get("accept-encoding") ?? "";

      const encoding = acceptEncoding.includes("br") ? "br" : "gzip";

      return new Response(`body-${request.routingKey}-${encoding}`, {
        status: 200,
        headers: {
          "content-type": "application/javascript; charset=utf-8",
          "content-encoding": encoding,
          "cache-control": "public, max-age=31536000, immutable",
          etag: '"v1"',
          vary: "Accept-Encoding, Origin",
        },
      });
    };

    const unauth = await send(h.port, {
      host: OWNER_HOST,
      path: "/assets/app-1234.js",
    });

    expect(unauth.status).toBe(401);
    expect(h.tunnels.httpRequests).toHaveLength(0);

    const cookie = cookieFor(owner, OWNER_HOST);

    const first = await send(h.port, {
      host: OWNER_HOST,
      path: "/assets/app-1234.js",
      headers: { cookie, "accept-encoding": "br, gzip" },
    });

    expect(first.status).toBe(200);
    expect(first.headers["x-omnyo-relay-cache"]).toBe("miss");
    expect(first.body).toBe("body-sawyer-br");
    expect(h.tunnels.httpRequests).toHaveLength(1);

    const second = await send(h.port, {
      host: OWNER_HOST,
      path: "/assets/app-1234.js",
      headers: { cookie, "accept-encoding": "br, gzip" },
    });

    expect(second.status).toBe(200);
    expect(second.headers["x-omnyo-relay-cache"]).toBe("hit");
    expect(second.body).toBe("body-sawyer-br");
    expect(h.tunnels.httpRequests).toHaveLength(1);

    const head = await send(h.port, {
      host: OWNER_HOST,
      method: "HEAD",
      path: "/assets/app-1234.js",
      headers: { cookie, "accept-encoding": "br, gzip" },
    });

    expect(head.status).toBe(200);
    expect(head.headers["x-omnyo-relay-cache"]).toBe("hit");
    expect(head.body).toBe("");
    expect(h.tunnels.httpRequests).toHaveLength(1);

    const revalidated = await send(h.port, {
      host: OWNER_HOST,
      path: "/assets/app-1234.js",
      headers: {
        cookie,
        "accept-encoding": "br, gzip",
        "if-none-match": '"v1"',
      },
    });

    expect(revalidated.status).toBe(304);
    expect(revalidated.headers["x-omnyo-relay-cache"]).toBe("hit");
    expect(h.tunnels.httpRequests).toHaveLength(1);

    const gzipMiss = await send(h.port, {
      host: OWNER_HOST,
      path: "/assets/app-1234.js",
      headers: { cookie, "accept-encoding": "gzip" },
    });

    expect(gzipMiss.status).toBe(200);
    expect(gzipMiss.headers["x-omnyo-relay-cache"]).toBe("miss");
    expect(gzipMiss.body).toBe("body-sawyer-gzip");
    expect(h.tunnels.httpRequests).toHaveLength(2);

    const secondCookie = cookieFor(secondOwner, SECOND_OWNER_HOST);

    const secondTenant = await send(h.port, {
      host: SECOND_OWNER_HOST,
      path: "/assets/app-1234.js",
      headers: { cookie: secondCookie, "accept-encoding": "br, gzip" },
    });

    expect(secondTenant.status).toBe(200);
    expect(secondTenant.headers["x-omnyo-relay-cache"]).toBe("miss");
    expect(secondTenant.body).toBe("body-finn-br");
    expect(h.tunnels.httpRequests).toHaveLength(3);
  });

  it("never caches non-immutable responses", async () => {
    h.tunnels.origin = () =>
      new Response("dynamic", {
        status: 200,
        headers: { "cache-control": "private, no-store" },
      });

    const cookie = cookieFor(owner, OWNER_HOST);

    const first = await send(h.port, {
      host: OWNER_HOST,
      path: "/assets/dynamic.js",
      headers: { cookie },
    });

    const second = await send(h.port, {
      host: OWNER_HOST,
      path: "/assets/dynamic.js",
      headers: { cookie },
    });

    expect(first.headers["x-omnyo-relay-cache"]).toBeUndefined();
    expect(second.headers["x-omnyo-relay-cache"]).toBeUndefined();
    expect(h.tunnels.httpRequests).toHaveLength(2);
  });

  it("caches content-addressed plugin app assets and isolates cache entries by caller role", async () => {
    const row = h.database.db.get<{ id: string }>(
      sql`SELECT id FROM server WHERE subdomain = ${"sawyer"}`,
    );

    if (row === undefined) throw new Error("expected server row");

    h.database.db.run(
      sql`INSERT INTO server_member (server_id, user_id, role, invited_by_user_id, joined_at) VALUES (${row.id}, ${secondOwner.id}, ${"member"}, ${owner.id}, ${h.clock.now()})`,
    );

    h.tunnels.origin = (request) => {
      const role = new Headers(request.headers).get(GATE_USER_ROLE_HEADER) ?? "none";

      return new Response(`plugin-${role}`, {
        status: 200,
        headers: {
          "content-type": "application/javascript",
          "cache-control": "public, max-age=31536000, immutable",
          etag: `"plugin-${role}"`,
        },
      });
    };

    const ownerCookie = cookieFor(owner, OWNER_HOST);
    const memberCookie = cookieFor(secondOwner, OWNER_HOST);

    const ownerMiss = await send(h.port, {
      host: OWNER_HOST,
      path: "/api/v1/plugin-app-assets/0123456789abcdef/app.js",
      headers: { cookie: ownerCookie },
    });

    const ownerHit = await send(h.port, {
      host: OWNER_HOST,
      path: "/api/v1/plugin-app-assets/0123456789abcdef/app.js",
      headers: { cookie: ownerCookie },
    });

    const memberMiss = await send(h.port, {
      host: OWNER_HOST,
      path: "/api/v1/plugin-app-assets/0123456789abcdef/app.js",
      headers: { cookie: memberCookie },
    });

    const memberHit = await send(h.port, {
      host: OWNER_HOST,
      path: "/api/v1/plugin-app-assets/0123456789abcdef/app.js",
      headers: { cookie: memberCookie },
    });

    expect(ownerMiss.status).toBe(200);
    expect(ownerMiss.body).toBe("plugin-owner");
    expect(ownerMiss.headers["x-omnyo-relay-cache"]).toBe("miss");

    expect(ownerHit.status).toBe(200);
    expect(ownerHit.body).toBe("plugin-owner");
    expect(ownerHit.headers["x-omnyo-relay-cache"]).toBe("hit");

    expect(memberMiss.status).toBe(200);
    expect(memberMiss.body).toBe("plugin-member");
    expect(memberMiss.headers["x-omnyo-relay-cache"]).toBe("miss");

    expect(memberHit.status).toBe(200);
    expect(memberHit.body).toBe("plugin-member");
    expect(memberHit.headers["x-omnyo-relay-cache"]).toBe("hit");

    expect(h.tunnels.httpRequests).toHaveLength(2);
  });
});
