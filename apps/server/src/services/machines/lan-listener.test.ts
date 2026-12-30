import { request } from "node:https";
import { describe, it, expect, vi } from "vitest";
import { SHARED_PROVIDER_BASE_PATH } from "@omnyo/host-daemon-contract";
import {
  connectLan,
  fetchLanFile,
  lanInterfaces,
  onLocalNetwork,
  type LanConnection,
} from "@omnyo/process-utils/lan-route";
import { isLanRequest, openLanListener } from "./lan-listener.js";

const path = "/internal/managed-files/one";

function send(
  { target, agent }: LanConnection,
  method: string,
  url: string,
  headers: Record<string, string> = {},
) {
  return new Promise<number>((resolve, reject) => {
    const req = request(
      new URL(url, target),
      { method, headers, agent },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );

    req.on("error", reject);
    req.end();
  });
}

it("only selects attached private IPv4 networks, even with multiple interfaces", () => {
  const entry = {
    address: "10.1.1.12",
    family: "IPv4" as const,
    internal: false,
    netmask: "255.255.255.0",
    cidr: "10.1.1.12/24",
    mac: "00:00:00:00:00:00",
  };

  const local = lanInterfaces({
    en0: [entry],
    en1: [{ ...entry, address: "192.168.10.3" }],
    utun0: [{ ...entry, address: "10.2.1.1" }],
    bridge1: [{ ...entry, address: "172.30.0.1" }],
    en2: [{ ...entry, address: "203.0.113.1" }],
  });

  expect(local).toHaveLength(2);
  expect(onLocalNetwork("10.1.1.20", local)).toBe(true);
  expect(onLocalNetwork("192.168.10.245", local)).toBe(true);

  for (const other of [
    "172.30.0.3",
    "10.2.1.22",
    "192.168.11.3",
    "169.254.1.1",
    "203.0.113.8",
    "::1",
    "localhost",
  ])
    expect(onLocalNetwork(other, local)).toBe(false);
});

describe.runIf(process.platform === "darwin")("isolated LAN listener", () => {
  it("authenticates before dispatch, verifies every TLS connection and bounds the provider surface", async () => {
    let available = true;

    const dispatch = vi.fn((req: Request) => {
      expect(isLanRequest(req)).toBe(true);

      return new Response("mock");
    });

    const main = await openLanListener({
      dispatch,
      available: () => available,
      loopbackOnly: true,
      authorize: async (req) =>
        req.headers.get("authorization") === "Bearer synthetic",
    });

    const wrong = await openLanListener({
      dispatch,
      available: () => true,
      loopbackOnly: true,
      authorize: async () => true,
    });

    try {
      const offer = main.offer(true)!;
      const peer = wrong.offer(true)!;
      await expect(
        connectLan({ ...offer, certificate: peer.certificate }),
      ).rejects.toThrow();
      await expect(connectLan({ ...offer, receipt: "bad" })).rejects.toThrow();
      await expect(connectLan({ ...offer, expiresAt: 0 })).rejects.toThrow();
      const verified = await connectLan(offer);
      const provider = SHARED_PROVIDER_BASE_PATH + "/v1/responses";
      const token = { authorization: "Bearer synthetic" };
      await expect(
        send(
          { ...verified, target: new URL(peer.origins[0]!) },
          "POST",
          provider,
          token,
        ),
      ).rejects.toThrow();
      expect(isLanRequest(new Request("https://127.0.0.1" + path))).toBe(false);

      for (const forbidden of [
        "/health",
        "/internal/session/open",
        "/internal/ws",
        "/api/v1/threads",
        provider + "?x=1",
        provider + "/history/extra",
      ])
        expect(await send(verified, "POST", forbidden, token)).toBe(403);
      expect(await send(verified, "GET", provider, token)).toBe(403);
      expect(await send(verified, "POST", provider)).toBe(403);
      expect(
        await send(verified, "POST", provider, {
          ...token,
          "x-omnyo-connect-machine": "ignored",
        }),
      ).toBe(403);
      expect(
        await send(verified, "POST", provider + "/history", {
          ...token,
          "x-omnyo-run-id": "shared",
        }),
      ).toBe(403);
      expect(dispatch).not.toHaveBeenCalled();
      expect(await send(verified, "POST", provider, token)).toBe(200);
      expect(await send(verified, "POST", provider + "/history", token)).toBe(
        200,
      );
      available = false;
      expect(await send(verified, "POST", provider, token)).toBe(403);
      expect(dispatch).toHaveBeenCalledTimes(2);
    } finally {
      await Promise.all([main.close(), wrong.close()]);
    }
  });

  it("streams a scoped upload and download without exposing Connect headers or following redirects", async () => {
    const bytes = Buffer.alloc(1024 * 1024 + 3, 42);

    const listener = await openLanListener({
      loopbackOnly: true,
      available: () => true,
      authorize: async () => false,
      dispatch: async (req) => {
        if (req.headers.get("authorization") !== "Bearer upload")
          return new Response(null, { status: 401 });
        expect(isLanRequest(req)).toBe(true);
        expect(req.headers.has("x-omnyo-connect-machine")).toBe(false);

        if (req.method === "DELETE")
          return Response.redirect("https://elsewhere.invalid/");

        if (req.method === "GET") return new Response(bytes);

        return new Response(String((await req.arrayBuffer()).byteLength));
      },
    });

    try {
      const endpoint = listener.offer(true)!;

      const headers = {
        authorization: "Bearer upload",
        "x-omnyo-connect-machine": "ignored",
      };

      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes.subarray(0, 123));
          controller.enqueue(bytes.subarray(123));
          controller.close();
        },
      });

      const post = await fetchLanFile(endpoint, path, {
        method: "PUT",
        body,
        headers,
        duplex: "half",
      });

      expect(await post.text()).toBe(String(bytes.byteLength));
      expect((await fetchLanFile(endpoint, path)).status).toBe(401);
      const response = await fetchLanFile(endpoint, path, { headers });
      expect(Buffer.from(await response.arrayBuffer()).equals(bytes)).toBe(
        true,
      );
      await expect(
        fetchLanFile(endpoint, path, { method: "DELETE", headers }),
      ).rejects.toThrow("redirect");
      await expect(
        fetchLanFile(endpoint, "/internal/session/open", { headers }),
      ).rejects.toThrow("target");
    } finally {
      await listener.close();
    }
  });
});
