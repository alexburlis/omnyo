// @vitest-environment node
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";

const code = readFileSync(
  new URL("../scripts/enrolled-shell-worker.js", import.meta.url),
  "utf8",
);

interface WorkerEvent {
  request?: { url: string; method: string; mode: string };
  waitUntil?(promise: Promise<void>): void;
  respondWith?(promise: Promise<Response>): void;
}

function worker() {
  const handlers = new Map<string, (event: WorkerEvent) => void>();
  const records = new Map<string, Response>();

  const network = vi.fn(
    async (_request: Request) =>
      new Response("public file", {
        headers: {
          "content-type": "text/plain",
          "content-security-policy": "frame-ancestors 'self'",
          "x-private-user": "exclude",
        },
      }),
  );

  const origin = "https://device.example";

  const cache = {
    put: async (path: string, response: Response) => {
      records.set(path, response);
    },
    match: async (path: string) => records.get(path)?.clone(),
  };

  runInNewContext(code, {
    shellManifest: {
      release: "build",
      files: { "/index.html": "sha256-AAAA", "/assets/app.js": "sha256-BBBB" },
      required: ["/index.html", "/assets/app.js"],
    },
    self: {
      location: { origin },
      addEventListener: (name: string, handler: (event: WorkerEvent) => void) =>
        handlers.set(name, handler),
    },
    caches: { open: async () => cache },
    fetch: network,
    Request,
    Response,
    Headers,
    URL,
  });

  const navigate = (path: string, method = "GET", mode = "navigate") => {
    let result: Promise<Response> | undefined;
    handlers.get("fetch")!({
      request: { url: new URL(path, origin).href, method, mode },
      respondWith: (promise) => {
        result = promise;
      },
    });

    return result;
  };

  return { network, records, handlers, navigate };
}

it("serves only the integrity-pinned public interface while the network is offline", async () => {
  const { network, records, handlers, navigate } = worker();
  let installation: Promise<void> | undefined;
  handlers.get("install")!({
    waitUntil: (promise) => {
      installation = promise;
    },
  });
  await installation;

  for (const [request] of network.mock.calls) {
    expect(request.integrity).toMatch(/^sha256-/);
    expect(request.redirect).toBe("error");
  }

  expect([...records.keys()].sort()).toEqual(["/assets/app.js", "/index.html"]);
  network.mockRejectedValue(new Error("offline"));
  const doc = await navigate("/projects/demo/threads/thr_demo");
  expect(await doc?.text()).toBe("public file");
  expect(doc?.headers.get("content-security-policy")).toBe(
    "frame-ancestors 'self'",
  );
  expect(doc?.headers.has("x-private-user")).toBe(false);
  expect(await (await navigate("/assets/app.js", "GET", "cors"))?.text()).toBe(
    "public file",
  );

  for (const path of [
    "/api/v1/sidebar-bootstrap",
    "/api/v1/threads/thr_demo",
    "/api/v1/projects/p/attachments/image",
    "/auth",
    "/threads/thr_demo?token=redacted",
    "https://elsewhere.example/index.html",
  ]) {
    expect(navigate(path)).toBeUndefined();
    expect(navigate(path, "GET", "cors")).toBeUndefined();
  }

  expect(navigate("/threads/thr_demo", "POST")).toBeUndefined();
  expect(network).toHaveBeenCalledTimes(2);
});

it("fails installation when the browser rejects a build digest or the server cannot serve a required file", async () => {
  const { network, handlers } = worker();
  network.mockRejectedValue(new TypeError("Integrity check failed"));
  let installation: Promise<void> | undefined;
  handlers.get("install")!({
    waitUntil: (promise) => {
      installation = promise;
    },
  });
  await expect(installation).rejects.toThrow("Integrity check failed");
});
