import { PREVIEW_PLAN_HEADER } from "@omnyo/host-daemon-contract/preview-javascript";
import { brotliCompressSync, brotliDecompressSync } from "node:zlib";
import { createServer } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocketServer, type RawData } from "ws";
import { PreviewHostTransport } from "./preview-transport.js";
import type { PreviewTransportCommandByType } from "@omnyo/host-daemon-contract";

const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

async function fixture(
  preparedAsset?: (
    previewId: string,
    runId: string,
    bytes: Buffer,
  ) => { plan: string; brotliBase64?: string },
) {
  const received: Record<string, string | undefined>[] = [];

  const server = createServer((request, response) => {
    response.setHeader(PREVIEW_PLAN_HEADER, "forged");
    received.push({
      authorization: request.headers.authorization,
      cookie: request.headers.cookie,
      previewToken: request.headers["x-omnyo-key"]?.toString(),
      segment: request.headers["next-router-segment-prefetch"]?.toString(),
      origin: request.headers.origin,
    });

    if (request.url?.startsWith("/private-12345678."))
      response.setHeader("cache-control", "no-transform");

    if (request.url === "/cookie")
      response.setHeader("Set-Cookie", "preview=owned; Path=/; HttpOnly");

    if (request.url === "/redirect") {
      response.statusCode = 302;
      response.setHeader("Location", "../next?x=1");
    }

    response.setHeader("Content-Type", "application/json");
    response.end(
      JSON.stringify({
        path: request.url,
        cookie: request.headers.cookie ?? null,
      }),
    );
  });

  const sockets = new WebSocketServer({ server });
  sockets.on("connection", (socket) =>
    socket.on("message", (data: RawData, binary: boolean) =>
      socket.send(data, { binary }),
    ),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();

  if (address === null || typeof address === "string")
    throw new Error("Fixture did not listen");
  let running = true;

  const transport = new PreviewHostTransport({
    ...(preparedAsset ? { preparedAsset } : {}),
    validateRun: async (id, runId) => {
      if (id !== "prv_test" || runId !== "run_test" || !running)
        throw new Error("Stale run");
    },
    getTarget: async (id, runId) => {
      if (id !== "prv_test" || runId !== "run_test" || !running)
        throw new Error("Stale run");

      return { hostname: "127.0.0.1", port: address.port, protocol: "http:" };
    },
  });

  cleanup.push(async () => {
    transport.dispose();
    sockets.clients.forEach((socket) => socket.terminate());
    await new Promise<void>((resolve) => sockets.close(() => resolve()));
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  });

  const target = {
    previewId: "prv_test",
    runId: "run_test",
    accessId: "access_test",
  };

  const command: PreviewTransportCommandByType["preview.http"] = {
    type: "preview.http",
    ...target,
    path: "/cookie",
    method: "GET",
    headers: [
      ["Authorization", "Bearer foreign"],
      ["Cookie", "omnyo=private"],
      ["X-Omnyo-Key", "private"],
    ],
    bodyBase64: "",
  };

  return {
    transport,
    received,
    command,
    target,
    offline() {
      running = false;
    },
  };
}

describe("registered preview host transport", () => {
  it("only sends precompressed bytes for eligible scripts and styles", async () => {
    const f = await fixture((_id, _run, bytes) => ({
      plan: "plan",
      brotliBase64: brotliCompressSync(bytes).toString("base64"),
    }));

    const path = "/editor-12345678.js";
    const read = (path: string) => f.transport.http({ ...f.command, path });
    const encoded = await read(path);
    expect(new Headers(encoded.headers).get("content-encoding")).toBe("br");
    expect(
      JSON.parse(
        brotliDecompressSync(
          Buffer.from(encoded.bodyBase64, "base64"),
        ).toString(),
      ),
    ).toMatchObject({ path });

    const css = await read("/editor-12345678.css");
    expect(new Headers(css.headers).has(PREVIEW_PLAN_HEADER)).toBe(false);
    expect(new Headers(css.headers).get("content-encoding")).toBe("br");
    expect(
      JSON.parse(
        brotliDecompressSync(Buffer.from(css.bodyBase64, "base64")).toString(),
      ),
    ).toMatchObject({ path: "/editor-12345678.css" });

    for (const plain of [
      "/private-12345678.js",
      path + "?x=1",
      "/editor.js",
      "/private-12345678.css",
      "/editor-12345678.css?v=1",
      "/editor.css",
    ]) {
      const res = await read(plain);
      expect(new Headers(res.headers).has("content-encoding")).toBe(false);
      expect(
        JSON.parse(Buffer.from(res.bodyBase64, "base64").toString()),
      ).toMatchObject({ path: plain });
    }
  });

  it("forwards only to the saved loopback server and keeps cookies isolated by preview access", async () => {
    const f = await fixture();
    const first = await f.transport.http(f.command);
    expect(first.headers.some(([name]) => name === "set-cookie")).toBe(false);

    const second = await f.transport.http({
      ...f.command,
      path: "/assets/app.js?q=1",
    });

    expect(
      JSON.parse(Buffer.from(second.bodyBase64, "base64").toString()),
    ).toEqual({ path: "/assets/app.js?q=1", cookie: "preview=owned" });
    await f.transport.http({
      ...f.command,
      path: "/other",
      accessId: "another_browser",
    });
    expect(f.received[0]).toEqual({
      authorization: undefined,
      cookie: undefined,
      previewToken: undefined,
      origin: expect.stringMatching(/^http:\/\/127\.0\.0\.1:/u),
    });
    expect(f.received[2]?.cookie).toBeUndefined();

    const redirect = await f.transport.http({
      ...f.command,
      path: "/redirect",
    });

    expect(redirect.status).toBe(302);
    expect(redirect.headers).toContainEqual(["location", "../next?x=1"]);
    await expect(
      f.transport.http({ ...f.command, path: "//example.com/" }),
    ).rejects.toThrow("Invalid preview request path");
    f.offline();
    await expect(f.transport.http(f.command)).rejects.toThrow("Stale run");
  });
  it("relays real text and binary WebSocket frames and refuses another access session", async () => {
    const f = await fixture();
    const socket = { ...f.target, connectionId: "connection_test" };
    await expect(
      f.transport.open({
        type: "preview.socket.open",
        ...socket,
        path: "/hmr?token=fixture",
        protocols: [],
      }),
    ).resolves.toEqual({ protocol: "" });
    await f.transport.write({
      type: "preview.socket.write",
      ...socket,
      binary: false,
      dataBase64: Buffer.from("update").toString("base64"),
    });

    const text = await f.transport.read({
      type: "preview.socket.read",
      ...socket,
    });

    expect(
      text.messages.map((message) => [
        Buffer.from(message.dataBase64, "base64").toString(),
        message.binary,
      ]),
    ).toEqual([["update", false]]);
    await f.transport.write({
      type: "preview.socket.write",
      ...socket,
      binary: true,
      dataBase64: Buffer.from([0, 255]).toString("base64"),
    });
    expect(
      (await f.transport.read({ type: "preview.socket.read", ...socket }))
        .messages[0]?.binary,
    ).toBe(true);
    await expect(
      f.transport.read({
        type: "preview.socket.read",
        ...socket,
        accessId: "different",
      }),
    ).rejects.toThrow("unavailable");
    f.offline();
    await expect(
      f.transport.read({ type: "preview.socket.read", ...socket }),
    ).rejects.toThrow("Stale run");
  });
});

describe("preview segment prefetch forwarding", () => {
  it("keeps the requested segment header on the target request", async () => {
    const f = await fixture();
    await f.transport.http({
      ...f.command,
      headers: [["next-router-segment-prefetch", "/_tree"]],
    });
    expect(f.received[0]?.segment).toBe("/_tree");
  });

  it("preserves response-size limit error details instead of masking them", async () => {
    const server = createServer((_request, response) => {
      response.setHeader("Content-Type", "application/octet-stream");
      response.end(Buffer.alloc(17 * 1024 * 1024));
    });

    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();

    if (address === null || typeof address === "string") {
      throw new Error("Fixture did not listen");
    }

    const transport = new PreviewHostTransport({
      validateRun: async () => undefined,
      getTarget: async () => ({
        hostname: "127.0.0.1",
        port: address.port,
        protocol: "http:",
      }),
    });

    cleanup.push(async () => {
      transport.dispose();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    });

    await expect(
      transport.http({
        type: "preview.http",
        previewId: "prv_big",
        runId: "run_big",
        accessId: "acc_big",
        path: "/huge",
        method: "GET",
        headers: [],
        bodyBase64: "",
      }),
    ).rejects.toThrow("Preview response is too large");
  });
});

it("never forwards upstream analysis and only attaches daemon metadata to eligible assets after live validation", async () => {
  const plain = await fixture();
  const path = "/assets/editor-abcdef01.js";
  const first = await plain.transport.http({ ...plain.command, path });
  expect(new Headers(first.headers).has(PREVIEW_PLAN_HEADER)).toBe(false);
  const trusted = await fixture(() => ({ plan: "trusted" }));

  const read = (suffix: string) =>
    trusted.transport.http({ ...trusted.command, path: path + suffix });

  expect(new Headers((await read("")).headers).get(PREVIEW_PLAN_HEADER)).toBe(
    "trusted",
  );
  expect(
    new Headers((await read("?hot=1")).headers).has(PREVIEW_PLAN_HEADER),
  ).toBe(false);
  trusted.offline();
  await expect(read("")).rejects.toThrow("Stale run");
});
