import { deviceClient } from "../../test/helpers/device-client.js";
import { request as httpRequest } from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { disconnectServer, removeServer } from "../account/api.js";
import {
  type Harness,
  type TestServer,
  type TestUser,
  send,
  startHarness,
} from "../../test/gate-test-harness.js";
import {
  GATE_AUTH_HEADER,
  GATE_MACHINE_ID_HEADER,
  MACHINE_CREDENTIAL_HEADER,
} from "./protocol-headers.js";

const HOME_HOST = "sawyer.relay.test";

const OTHER_HOST = "sawyer-two.relay.test";

let h: Harness;

let owner: TestUser;

let home: TestServer;

let other: TestServer;

let client: ReturnType<typeof deviceClient>;

beforeEach(async () => {
  h = await startHarness();
  client = deviceClient(h, OTHER_HOST);
  owner = h.addUser("sawyer");
  home = h.addServer(owner.id, "sawyer");
  other = h.addServer(owner.id, "sawyer-two");
  h.tunnels.connect("sawyer");
  h.tunnels.connect("sawyer-two");
});

afterEach(async () => {
  await h.close();
});

function lastForward(): { host: string; auth: string; machineId: string } {
  const request = h.tunnels.httpRequests.at(-1);

  const header = (name: string) =>
    request?.headers.find(([key]) => key === name)?.[1] ?? "";

  return {
    host: request?.routingKey ?? "",
    auth: header(GATE_AUTH_HEADER),
    machineId: header(GATE_MACHINE_ID_HEADER),
  };
}

describe("a device paired from one server's code", () => {
  it("is accepted at that server's address and refused at the owner's other server", async () => {
    const device = await client.pairDevice(home);

    expect(
      (
        await client.withCredential(
          HOME_HOST,
          "/internal/ping",
          device.credential,
        )
      ).status,
    ).toBe(200);
    expect(lastForward()).toEqual({
      host: "sawyer",
      auth: "machine",
      machineId: device.machineId,
    });

    const forwarded = h.tunnels.httpRequests.length;

    const refused = await client.withCredential(
      OTHER_HOST,
      "/internal/ping",
      device.credential,
    );

    expect(refused.status).toBe(403);
    expect(h.tunnels.httpRequests).toHaveLength(forwarded);
  });

  it("cannot reach the other server through a desktop cookie minted from its credential", async () => {
    const device = await client.pairDevice(home);
    const cookie = await client.desktopCookie(device.credential);

    expect((await client.withCookie(HOME_HOST, cookie)).status).toBe(200);
    expect(lastForward()).toMatchObject({ host: "sawyer", auth: "machine" });

    const forwarded = h.tunnels.httpRequests.length;
    const refused = await client.withCookie(OTHER_HOST, cookie);

    expect(refused.status).toBe(401);
    expect(h.tunnels.httpRequests).toHaveLength(forwarded);
  });

  it("is refused on the other server's installer paths and accepted on its own", async () => {
    const device = await client.pairDevice(home);

    expect(
      (
        await client.withCredential(
          HOME_HOST,
          "/install/version",
          device.credential,
        )
      ).status,
    ).toBe(200);

    const forwarded = h.tunnels.httpRequests.length;

    expect(
      (
        await client.withCredential(
          OTHER_HOST,
          "/install/version",
          device.credential,
        )
      ).status,
    ).toBe(403);
    expect(h.tunnels.httpRequests).toHaveLength(forwarded);
  });

  it("opens its own device address but not another device's", async () => {
    const pixel = await client.pairDevice(home);
    const tablet = await client.pairDevice(home);
    const pixelShare = client.deviceAddress(pixel.machineId, "sawyerpixel");
    const pixelCookie = await client.desktopCookie(pixel.credential);
    const tabletCookie = await client.desktopCookie(tablet.credential);

    expect((await client.withCookie(pixelShare, pixelCookie, "/")).status).toBe(
      200,
    );
    expect(lastForward()).toMatchObject({
      auth: "machine",
      machineId: pixel.machineId,
    });

    const forwarded = h.tunnels.httpRequests.length;

    expect(
      (await client.withCookie(pixelShare, tabletCookie, "/")).status,
    ).toBe(401);
    expect(h.tunnels.httpRequests).toHaveLength(forwarded);
  });

  it("is revoked with its server, so it is accepted nowhere, not even at its own address", async () => {
    const device = await client.pairDevice(other);
    const share = client.deviceAddress(device.machineId, "sawyerlaptop");
    const cookie = await client.desktopCookie(device.credential);

    expect(await disconnectServer(client.deps, owner.id, other.id)).toEqual({
      ok: true,
    });
    expect(await removeServer(client.deps, owner.id, other.id)).toEqual({
      ok: true,
    });

    expect(
      (
        await client.withCredential(
          HOME_HOST,
          "/internal/ping",
          device.credential,
        )
      ).status,
    ).toBe(403);
    expect((await client.withCookie(HOME_HOST, cookie)).status).toBe(401);
    expect((await client.withCookie(share, cookie, "/")).status).toBe(404);
  });

  it("keeps an in-flight request at its own server open across sweeps", async () => {
    const device = await client.pairDevice(home);
    let originSignal: AbortSignal | null = null;

    h.tunnels.origin = (request) => {
      originSignal = request.signal;

      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(64).fill(120));
          },
        }),
        { status: 200 },
      );
    };

    const response = await new Promise<{ destroy(): void }>(
      (resolve, reject) => {
        const outgoing = httpRequest(
          {
            host: "127.0.0.1",
            port: h.port,
            path: "/internal/events",
            headers: {
              host: HOME_HOST,
              "x-forwarded-for": client.nextVisitorIp(),
              [MACHINE_CREDENTIAL_HEADER]: device.credential,
            },
          },
          (incoming) => incoming.once("data", () => resolve(incoming)),
        );

        outgoing.on("error", reject);
        outgoing.end();
      },
    );

    h.gate.sweep();

    expect(h.gate.openStreams()).toBe(1);
    expect((originSignal as AbortSignal | null)?.aborted).toBe(false);

    response.destroy();
  });
});

describe("a device paired before servers recorded their devices", () => {
  it("keeps working at every server of its owner, by credential and by cookie", async () => {
    const legacy = h.addMachine(owner.id, null);
    const cookie = await client.desktopCookie(legacy.credential);

    for (const host of [HOME_HOST, OTHER_HOST]) {
      expect(
        (await client.withCredential(host, "/internal/ping", legacy.credential))
          .status,
        host,
      ).toBe(200);
      expect((await client.withCookie(host, cookie)).status, host).toBe(200);
    }
  });

  it("is still refused at another account's server", async () => {
    const stranger = h.addUser("stranger");
    h.addServer(stranger.id, "stranger");
    h.tunnels.connect("stranger");
    const legacy = h.addMachine(owner.id, null);

    expect(
      (
        await client.withCredential(
          "stranger.relay.test",
          "/internal/ping",
          legacy.credential,
        )
      ).status,
    ).toBe(403);
  });
});

describe("a desktop cookie minted from a server's credential", () => {
  it("opens that server's address and not the owner's other servers", async () => {
    const cookie = await client.desktopCookie(other.credential);

    expect((await client.withCookie(OTHER_HOST, cookie)).status).toBe(200);
    expect(lastForward()).toMatchObject({
      host: "sawyer-two",
      auth: "session",
    });

    const forwarded = h.tunnels.httpRequests.length;

    expect((await client.withCookie(HOME_HOST, cookie)).status).toBe(401);
    expect(
      (
        await send(h.port, {
          host: HOME_HOST,
          path: "/",
          forwardedFor: client.nextVisitorIp(),
          headers: { cookie, accept: "text/html", "sec-fetch-site": "none" },
        })
      ).status,
    ).not.toBe(200);
    expect(h.tunnels.httpRequests).toHaveLength(forwarded);
  });

  it("opens the addresses of devices that belong to that server only", async () => {
    const own = await client.pairDevice(other);
    const foreign = await client.pairDevice(home);
    const legacy = h.addMachine(owner.id, null);
    const ownShare = client.deviceAddress(own.machineId, "sawyerlaptop");

    const foreignShare = client.deviceAddress(
      foreign.machineId,
      "sawyertablet",
    );

    const legacyShare = client.deviceAddress(legacy.id, "sawyerdesk");
    const cookie = await client.desktopCookie(other.credential);

    expect((await client.withCookie(ownShare, cookie, "/")).status).toBe(200);
    expect((await client.withCookie(legacyShare, cookie, "/")).status).toBe(
      200,
    );

    const forwarded = h.tunnels.httpRequests.length;

    expect((await client.withCookie(foreignShare, cookie, "/")).status).toBe(
      401,
    );
    expect(h.tunnels.httpRequests).toHaveLength(forwarded);
  });

  it("stops working at its address once that server is removed", async () => {
    const cookie = await client.desktopCookie(other.credential);

    expect(await disconnectServer(client.deps, owner.id, other.id)).toEqual({
      ok: true,
    });

    expect(await removeServer(client.deps, owner.id, other.id)).toEqual({
      ok: true,
    });

    const forwarded = h.tunnels.httpRequests.length;

    expect((await client.withCookie(OTHER_HOST, cookie)).status).not.toBe(200);
    expect((await client.withCookie(HOME_HOST, cookie)).status).toBe(401);
    expect(h.tunnels.httpRequests).toHaveLength(forwarded);
  });
});
