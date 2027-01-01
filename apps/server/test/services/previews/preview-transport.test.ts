import {
  brotliCompressSync,
  brotliDecompressSync,
  gunzipSync,
} from "node:zlib";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as scripts from "@omnyo/host-daemon-contract/preview-javascript";
import { Hono } from "hono";
import { createNodeWebSocket } from "@hono/node-ws";
import type { PreviewTransportCommand } from "@omnyo/host-daemon-contract";
import {
  registerPreviewTransport,
  type PreviewTransportBinding,
} from "../../../src/services/previews/preview-transport.js";
import { PreviewAssets } from "../../../src/services/previews/preview-assets.js";
import { browserRequestProblem } from "../../../src/browser-request-guard.js";
import { ApiError } from "../../../src/errors.js";

const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

async function fixture(accessTtlMs = 30000, port = 4399) {
  const app = new Hono();
  app.onError((error) =>
    error instanceof ApiError
      ? error.toResponse()
      : new Response("error", { status: 500 }),
  );
  const sockets = createNodeWebSocket({ app });

  let binding: PreviewTransportBinding = {
    id: "prv_registered",
    hostId: "host_owner",
    sessionId: "session_owner",
    runId: "run_owner",
    localUrl: "http://localhost:" + port + "/compare/superwhisper",
  };

  const calls: PreviewTransportCommand[] = [];
  let hold: Promise<void> | undefined;
  let resolveBindingCalls = 0;
  let validateBindingCalls = 0;
  let resolveBindingError: Error | null = null;
  let validateBindingError: Error | null = null;

  let response = {
    status: 200,
    headers: [
      ["content-type", "text/plain"],
      ["set-cookie", "must-not-reach-omnyo=1"],
    ],
    bodyBase64: Buffer.from("fixture").toString("base64"),
  };

  const service = registerPreviewTransport(
    app,
    {
      accessTtlMs,
      validateBinding: async (expected) => {
        validateBindingCalls += 1;

        if (validateBindingError !== null) {
          throw validateBindingError;
        }

        if (
          binding === null ||
          expected.id !== binding.id ||
          expected.hostId !== binding.hostId ||
          expected.sessionId !== binding.sessionId ||
          expected.runId !== binding.runId ||
          new URL(expected.localUrl).origin !== new URL(binding.localUrl).origin
        )
          throw new Error("Changed binding");
      },
      resolveBinding: async (id) => {
        resolveBindingCalls += 1;

        if (resolveBindingError !== null) {
          throw resolveBindingError;
        }

        if (id !== binding.id)
          throw new ApiError(404, "not_found", "Not found");

        return { ...binding };
      },
      call: async (_binding, command) => {
        calls.push(command);
        const result = response;
        const pending = hold;
        hold = undefined;

        if (pending) await pending;

        return result;
      },
      browserProblem: (context) =>
        browserRequestProblem(
          context,
          { config: { serverPort: 80 } },
          { requireJsonForMutation: true },
        ),
    },
    sockets.upgradeWebSocket,
  );

  cleanup.push(() => service.dispose());

  async function mint(origin = "http://localhost", body = "{}") {
    return app.request("http://localhost/preview/prv_registered/access", {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body,
    });
  }

  const minted = await mint();
  expect(minted.status).toBe(200);
  const access: unknown = await minted.json();

  if (
    typeof access !== "object" ||
    access === null ||
    !("contentBase" in access) ||
    typeof access.contentBase !== "string"
  )
    throw new Error("Invalid fixture access");

  return {
    app,
    mint,
    contentBase: access.contentBase,
    calls,
    getResolveBindingCalls: () => resolveBindingCalls,
    getValidateBindingCalls: () => validateBindingCalls,
    setResolveBindingError(error: Error | null) {
      resolveBindingError = error;
    },
    setValidateBindingError(error: Error | null) {
      validateBindingError = error;
    },
    holdNextCall() {
      let release!: () => void;
      hold = new Promise<void>((resolve) => {
        release = resolve;
      });

      return release;
    },
    setResponse(value: typeof response) {
      response = value;
    },
    changeRun() {
      binding = { ...binding, runId: "run_replaced" };
    },
  };
}

describe("private preview transport access", () => {
  it("bounds compressed variants and ignores late completions after replacement or revocation", () => {
    const cache = new PreviewAssets();
    const headers = new Headers({ etag: '"v1"', "content-type": "text/css" });
    const original = Buffer.from("body{color:black}");
    const encoded = { encoding: "br", bytes: Buffer.from("one") };

    const save = (bytes: Buffer) =>
      cache.update("a", "grant", 200, headers, bytes);

    save(original);
    cache.rememberEncoding("a", original, encoded);
    save(original);
    expect(cache.get("a")?.encoded).toBe(encoded);
    save(Buffer.from("body{color:pink}"));
    cache.rememberEncoding("a", original, encoded);
    expect(cache.get("a")?.encoded).toBeUndefined();
    const full = Buffer.alloc(32 * 1024 * 1024);
    save(full);
    cache.rememberEncoding("a", full, encoded);
    expect(cache.get("a")?.encoded).toBeUndefined();
    cache.forget("grant");
    cache.rememberEncoding("a", full, encoded);
    expect(cache.get("a")).toBeUndefined();
    save(original);
    cache.rememberEncoding("a", original, encoded);
    expect(cache.get("a")?.encoded).toBe(encoded);
  });

  it("negotiates rewritten bytes for each playground request, including validated hits", async () => {
    const f = await fixture(30000, scripts.PLAYGROUND_PORT);
    const path = "/editor-12345678.js";
    const source = 'import "./next.js";\n' + "console.log(42);".repeat(300);
    const prepared = scripts.prepareJavaScript(source)!;

    const upstream = {
      status: 200,
      headers: [
        ["content-type", "text/javascript"],
        ["content-encoding", "br"],
        ["etag", '"v1"'],
        [scripts.PREVIEW_PLAN_HEADER, prepared.encoded],
      ],
      bodyBase64: brotliCompressSync(source).toString("base64"),
    };

    f.setResponse(upstream);

    const read = (accept: string, base = f.contentBase) =>
      f.app.request(base + path, { headers: { "accept-encoding": accept } });

    const compressed = await read("br, gzip");
    expect(compressed.headers.get("content-encoding")).toBe("br");
    expect(compressed.headers.get("vary")).toContain("Accept-Encoding");
    expect(compressed.headers.get("cache-control")).toBe("no-store");
    expect(compressed.headers.has(scripts.PREVIEW_PLAN_HEADER)).toBe(false);

    const first = brotliDecompressSync(
      await compressed.arrayBuffer(),
    ).toString();

    expect(first).toContain(f.contentBase + "/next.js");
    f.setResponse({ status: 304, headers: [], bodyBase64: "" });
    const repeated = await read("br");
    expect(brotliDecompressSync(await repeated.arrayBuffer()).toString()).toBe(
      first,
    );
    expect(f.calls[1]).toMatchObject({ headers: [["if-none-match", '"v1"']] });

    const gzip = await read("br;q=0.1, gzip");
    expect(gzip.headers.get("content-encoding")).toBe("gzip");
    expect(gunzipSync(await gzip.arrayBuffer()).toString()).toBe(first);
    const plain = await read("br;q=0, gzip;q=0");
    expect(plain.headers.has("content-encoding")).toBe(false);
    expect(await plain.text()).toBe(first);
    expect(f.calls[2]).toMatchObject({ headers: [["if-none-match", '"v1"']] });
    f.setResponse({
      status: 304,
      headers: [["cache-control", "no-transform"]],
      bodyBase64: "",
    });
    const restricted = await read("gzip");
    expect(restricted.headers.has("content-encoding")).toBe(false);
    expect(await restricted.text()).toBe(first);

    f.setResponse(upstream);
    const other = (await (await f.mint()).json()) as { contentBase: string };

    const next = brotliDecompressSync(
      await (await read("br", other.contentBase)).arrayBuffer(),
    ).toString();

    expect(next).toContain(other.contentBase + "/next.js");
    expect(next).not.toContain(f.contentBase);
  });

  it("leaves non-static, partial and no-transform responses alone", async () => {
    const f = await fixture(30000, scripts.PLAYGROUND_PORT);
    const css = "body{color:black}".repeat(200);

    const source = {
      status: 200,
      headers: [["content-type", "text/css"]],
      bodyBase64: Buffer.from(css).toString("base64"),
    };

    const path = "/editor-12345678.css";

    const read = (suffix = "", headers = {}) =>
      f.app.request(f.contentBase + path + suffix, {
        headers: { "accept-encoding": "br", ...headers },
      });

    f.setResponse(source);
    expect((await read()).headers.get("content-encoding")).toBe("br");
    expect((await read("?v=1")).headers.has("content-encoding")).toBe(false);
    expect(
      (await read("", { range: "bytes=0-1000" })).headers.has(
        "content-encoding",
      ),
    ).toBe(false);
    f.setResponse({
      ...source,
      headers: [...source.headers, ["cache-control", "no-transform"]],
    });
    const unchanged = await read();
    expect(unchanged.headers.has("content-encoding")).toBe(false);
    expect(await unchanged.text()).toBe(css);
    f.setResponse({ ...source, status: 206 });
    expect((await read()).headers.has("content-encoding")).toBe(false);
  });

  it("uses only current matching host analysis and keeps it private across grants", async () => {
    const f = await fixture(30000, scripts.PLAYGROUND_PORT);
    const path = "/editor-a0b1c2d3.js";
    const source = 'import "./a.js"; window.location.href';
    const prepared = scripts.prepareJavaScript(source);

    if (!prepared) throw new Error("No prepared script");

    const read = async (
      base: string,
      value: string,
      text = source,
      header = scripts.PREVIEW_PLAN_HEADER,
    ) => {
      f.setResponse({
        status: 200,
        headers: [
          ["content-type", "text/javascript"],
          [header, value],
        ],
        bodyBase64: Buffer.from(text).toString("base64"),
      });
      const response = await f.app.request(base + path);
      expect(response.status).toBe(200);
      expect(response.headers.has(header)).toBe(false);
      expect(response.headers.get("cache-control")).toBe("no-store");

      return response.text();
    };

    const parse = vi.spyOn(scripts, "analyzeJavaScript");

    try {
      const first = await read(f.contentBase, prepared.encoded);
      expect(first).toContain(f.contentBase + "/a.js");
      const next = (await (await f.mint()).json()) as { contentBase: string };
      const second = await read(next.contentBase, prepared.encoded);
      expect(second).toContain(next.contentBase + "/a.js");
      expect(second).not.toContain(f.contentBase);
      expect(parse).not.toHaveBeenCalled();
      expect(await read(f.contentBase, "bad")).toBe(first);
      expect(
        await read(
          f.contentBase,
          prepared.encoded,
          source,
          "x-omnyo-preview-analysis-v0",
        ),
      ).toBe(first);
      expect(
        await read(
          f.contentBase,
          prepared.encoded,
          source.replace("a.js", "b.js"),
        ),
      ).toContain(f.contentBase + "/b.js");
      expect(parse).toHaveBeenCalledTimes(3);
      f.changeRun();
      expect((await f.app.request(f.contentBase + path)).ok).toBe(false);
    } finally {
      parse.mockRestore();
    }
  });

  it.each(["no-cache", "no-store", "replaced"])(
    "keeps overlapping playground requests grant-bound and revalidates after a cold read (%s)",
    async (mode) => {
      const f = await fixture(30000, scripts.PLAYGROUND_PORT);
      const path = "/editor-a0b1c2d3.js";
      const read = () => f.app.request(f.contentBase + path);
      f.setResponse({
        status: 200,
        headers: [
          ["content-type", "text/javascript"],
          ["etag", '"first"'],
          ["cache-control", mode === "no-store" ? "no-store" : "no-cache"],
        ],
        bodyBase64: Buffer.from('import "./a.js"').toString("base64"),
      });
      const release = f.holdNextCall();
      const first = read();
      await vi.waitFor(() => expect(f.calls).toHaveLength(1));
      const second = read();
      const other = (await (await f.mint()).json()) as { contentBase: string };
      const separate = await f.app.request(other.contentBase + path);

      expect(await separate.text()).toContain(other.contentBase + "/a.js");
      expect(f.getValidateBindingCalls()).toBe(3);
      expect(f.calls).toHaveLength(2);

      if (mode === "replaced") f.changeRun();
      else if (mode === "no-cache")
        f.setResponse({ status: 304, headers: [], bodyBase64: "" });
      else
        f.setResponse({
          status: 200,
          headers: [["content-type", "text/javascript"]],
          bodyBase64: Buffer.from("updated()").toString("base64"),
        });
      release();
      const initial = await (await first).text();
      const next = await second;

      if (mode === "replaced") {
        expect(next.status).toBe(409);
        expect(f.calls).toHaveLength(2);

        return;
      }

      expect(f.calls).toHaveLength(3);
      expect(f.calls[2]).toMatchObject({
        headers: mode === "no-cache" ? [["if-none-match", '"first"']] : [],
      });
      expect(await next.text()).toBe(
        mode === "no-cache" ? initial : "updated()",
      );
    },
  );

  it("reuses rewritten bundles only after validation within one grant and run", async () => {
    const f = await fixture();
    const path = "/editor-a0b1c2d3.css";
    const read = () => f.app.request(f.contentBase + path);

    const setCss = (version: string) =>
      f.setResponse({
        status: 200,
        headers: [
          ["content-type", "text/css"],
          ["etag", `W/"${version}"`],
          ["cache-control", "no-cache"],
          ["vary", "Origin"],
        ],
        bodyBase64: Buffer.from(
          `a{background:url("/${version}.png")}`,
        ).toString("base64"),
      });

    setCss("first");
    const initial = await (await read()).text();
    expect(initial).toContain(f.contentBase + "/first.png");
    f.setResponse({ status: 304, headers: [], bodyBase64: "" });
    const cached = await read();
    expect(f.calls.at(-1)).toMatchObject({
      headers: [["if-none-match", 'W/"first"']],
    });
    expect(cached.status).toBe(200);
    expect(cached.headers.get("cache-control")).toBe("no-store");
    expect(cached.headers.get("content-type")).toBe("text/css");
    expect(await cached.text()).toBe(initial);
    setCss("second");
    expect(await (await read()).text()).toContain("/second.png");

    const next = (await (await f.mint()).json()) as {
      contentBase: string;
      runId: string;
    };

    expect(next.runId).toBe("run_owner");
    const other = await f.app.request(next.contentBase + path);
    expect(f.calls.at(-1)).toMatchObject({ headers: [] });
    expect(await other.text()).toContain(next.contentBase + "/second.png");
    await read();
    expect(f.calls.at(-1)).toMatchObject({
      headers: [["if-none-match", 'W/"second"']],
    });
    f.changeRun();
    expect((await read()).status).toBe(409);
    expect(f.calls).toHaveLength(5);
    expect(f.getValidateBindingCalls()).toBe(6);
  });

  it.each([
    ["/main.js", "no-cache"],
    ["/app-a0b1c2d3.js?hot=1", "public"],
    ["/app-a0b1c2d3.js", "private"],
    ["/app-a0b1c2d3.js", "no-store"],
  ])("bypasses conditional reuse for %s with %s", async (path, policy) => {
    const f = await fixture();
    f.setResponse({
      status: 200,
      headers: [
        ["content-type", "text/javascript"],
        ["cache-control", policy],
        ["etag", '"v1"'],
      ],
      bodyBase64: "",
    });
    await f.app.request(f.contentBase + path);
    await f.app.request(f.contentBase + path);
    expect(f.calls.at(-1)).toMatchObject({ headers: [] });
  });

  it("requires an Omnyo JSON origin for access and rejects launch data in that operation", async () => {
    const f = await fixture();
    expect((await f.mint("null")).status).toBe(403);
    expect((await f.mint("https://evil.example")).status).toBe(403);
    expect(
      (await f.mint("http://localhost", '{"command":"shell"}')).status,
    ).toBe(400);
    expect(
      (await f.app.request("/preview-content/prv_registered/unknown/")).status,
    ).toBe(403);
    expect(
      (
        await f.app.request(
          f.contentBase.replace("prv_registered", "prv_other") + "/",
        )
      ).status,
    ).toBe(403);
    expect(f.calls).toHaveLength(0);
  });
  it("never forwards Omnyo credentials into the host RPC or the target response into Omnyo cookies", async () => {
    const f = await fixture();

    const response = await f.app.request(f.contentBase + "/asset?q=1", {
      headers: {
        origin: "null",
        authorization: "Bearer omnyo-only",
        cookie: "omnyo=private",
        "x-omnyo-key": "private",
        accept: "text/plain",
      },
    });

    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe("null");
    expect(response.headers.get("set-cookie")).toBeNull();
    expect(f.calls[0]).toMatchObject({
      type: "preview.http",
      previewId: "prv_registered",
      runId: "run_owner",
      path: "/asset?q=1",
      headers: [["accept", "text/plain"]],
    });
    f.changeRun();
    expect((await f.app.request(f.contentBase + "/")).status).toBe(409);
    expect(f.calls).toHaveLength(1);
  });
  it("admits and forwards the Next.js segment prefetch header", async () => {
    const f = await fixture();
    const path = `${f.contentBase}/templates?_rsc=segment`;

    const preflight = await f.app.request(path, {
      method: "OPTIONS",
      headers: {
        origin: "null",
        "access-control-request-method": "GET",
        "access-control-request-headers": "rsc,next-router-segment-prefetch",
      },
    });

    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("null");
    expect(
      preflight.headers.get("access-control-allow-headers")?.split(/,\s*/u),
    ).toContain("next-router-segment-prefetch");
    expect(f.calls).toHaveLength(0);

    const response = await f.app.request(path, {
      headers: {
        origin: "null",
        rsc: "1",
        "next-router-segment-prefetch": "/_tree",
      },
    });

    expect(response.status).toBe(200);
    expect(f.calls).toEqual([
      expect.objectContaining({
        type: "preview.http",
        headers: expect.arrayContaining([
          ["next-router-segment-prefetch", "/_tree"],
          ["rsc", "1"],
        ]),
      }),
    ]);
  });
  it("keeps relative redirects inside the registered server and refuses an external redirect", async () => {
    const f = await fixture();
    f.setResponse({
      status: 302,
      headers: [["location", "../next?x=1"]],
      bodyBase64: "",
    });
    const relative = await f.app.request(f.contentBase + "/nested/path");
    expect(relative.status).toBe(302);
    expect(relative.headers.get("location")).toBe(f.contentBase + "/next?x=1");
    f.setResponse({
      status: 302,
      headers: [["location", "http://example.com/private"]],
      bodyBase64: "",
    });
    expect((await f.app.request(f.contentBase + "/")).status).toBe(502);
  });
  it("returns readable sandboxed HTML only for failed frame navigations", async () => {
    const f = await fixture();

    const navigation = await f.app.request(
      "/preview-content/prv_registered/unknown/path",
      { headers: { "sec-fetch-dest": "iframe" } },
    );

    expect(navigation.status).toBe(403);
    expect(navigation.headers.get("content-type")).toContain("text/html");
    expect(await navigation.text()).toContain("Can't load this page");
    expect(navigation.headers.get("content-security-policy")).toContain(
      "sandbox",
    );

    const asset = await f.app.request(
      "/preview-content/prv_registered/unknown/path",
    );

    expect(asset.headers.get("content-type")).toContain("application/json");
  });
  it("expires scoped access without replaying a host request", async () => {
    const f = await fixture(1);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect((await f.app.request(f.contentBase + "/")).status).toBe(403);
    expect(f.calls).toHaveLength(0);
  });

  it("validates binding per asset request without re-running resolveBinding under module fan-out", async () => {
    const f = await fixture();
    expect(f.getResolveBindingCalls()).toBe(1);
    expect(f.getValidateBindingCalls()).toBe(0);

    f.setResolveBindingError(
      new ApiError(503, "preview_not_ready", "The server did not become ready"),
    );

    const responses = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        f.app.request(`${f.contentBase}/src/mod-${index}.js`, {
          headers: { origin: "null" },
        }),
      ),
    );

    expect(responses.map((res) => res.status)).toEqual(Array(20).fill(200));
    expect(f.getResolveBindingCalls()).toBe(1);
    expect(f.getValidateBindingCalls()).toBe(20);
    expect(f.calls).toHaveLength(20);
  });
});
