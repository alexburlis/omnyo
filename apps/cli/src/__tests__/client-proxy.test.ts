import {
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type Server,
} from "node:http";
import { connect, type AddressInfo } from "node:net";
import { PassThrough, Readable } from "node:stream";
import {
  INBOX_CALLER_THREAD_HEADER,
  MACHINE_ACCESS_REQUEST_HEADER,
} from "@omnyo/domain";
import { Command } from "commander";
import { Agent } from "undici";
import { afterEach, expect, it, vi } from "vitest";
import { makeHost } from "./helpers/command-output-fixtures.js";

const servers: Server[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.resetModules();
  await Promise.all(
    servers.splice(0).map((server) => {
      server.closeAllConnections();

      return new Promise((resolve) => server.close(resolve));
    }),
  );
});

async function listen(server: Server): Promise<string> {
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  return `127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function stubProxyEnv(proxy: string) {
  for (const name of ["HTTPS_PROXY", "https_proxy", "NO_PROXY", "no_proxy"])
    vi.stubEnv(name, "");
  vi.stubEnv("HTTP_PROXY", proxy);
  vi.stubEnv("http_proxy", proxy);
}

async function listenTunnelProxy(tunnels: string[]): Promise<string> {
  const proxyServer = createServer((req, res) => {
    const targetUrl = new URL(req.url ?? "/");
    tunnels.push(targetUrl.host);

    const upstream = httpRequest(
      targetUrl,
      { method: req.method, headers: req.headers },
      (upstreamRes) => {
        res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
        upstreamRes.pipe(res);
      },
    );

    upstream.on("error", () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });

    req.pipe(upstream);
  });

  proxyServer.on("connect", (req, clientSocket, head) => {
    tunnels.push(req.url ?? "");
    const [host, port] = (req.url ?? "").split(":");

    const upstream = connect(Number(port), host, () => {
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
  });

  return listen(proxyServer);
}

it("sends CLI requests through the proxy named in the environment", async () => {
  const target = await listen(
    createServer((_req, res) => res.end("from target")),
  );

  const tunnels: string[] = [];
  const proxy = await listenTunnelProxy(tunnels);
  stubProxyEnv(`http://${proxy}`);
  vi.resetModules();
  const { cliFetch } = await import("../client.js");
  const response = await cliFetch(`http://${target}/api/v1/hosts`);

  expect(await response.text()).toBe("from target");
  expect(tunnels).toEqual([target]);
});

it("connects directly when no proxy is configured", async () => {
  const target = await listen(createServer((_req, res) => res.end("direct")));

  stubProxyEnv("");
  vi.resetModules();
  const { cliFetch } = await import("../client.js");

  expect(await (await cliFetch(`http://${target}`)).text()).toBe("direct");
});

it("sends plugin CLI commands through the proxy named in the environment", async () => {
  const target = await listen(
    createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({ exitCode: 0, stdout: `ran ${req.method} ${req.url}` }),
      );
    }),
  );

  const tunnels: string[] = [];
  const proxy = await listenTunnelProxy(tunnels);
  stubProxyEnv(`http://${proxy}`);
  vi.resetModules();
  const { runPluginCliCommand } = await import("../plugin-cli-proxy.js");
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const output: string[] = [];
  stdout.on("data", (chunk: Buffer) => output.push(chunk.toString()));

  const exitCode = await runPluginCliCommand(
    `http://${target}`,
    "canvas",
    ["show"],
    { stdout, stderr },
    Readable.from([]),
  );

  expect(exitCode).toBe(0);
  expect(output.join("")).toContain("ran POST /api/v1/plugins/canvas/cli");
  expect(tunnels).toEqual([target]);
});

function stubInteractiveCaller() {
  vi.stubEnv("OMNYO_THREAD_ID", "thr_parent");
  vi.stubEnv("OMNYO_AUTOMATION_ID", "");
  vi.stubEnv("OMNYO_AUTOMATION_RUN_ID", "");
}

it("gives only interactive machine access calls time for an hour of review", async () => {
  const target = await listen(
    createServer((req, res) => {
      req.resume();
      res.setHeader("content-type", "application/json");
      res.end("{}");
    }),
  );

  stubProxyEnv("");
  stubInteractiveCaller();
  const dispatch = vi.spyOn(Agent.prototype, "dispatch");
  const { createCliOmnyoSdk } = await import("../client.js");
  const baseUrl = "http://" + target;

  const { hosts, files, projects, terminals, threads } =
    createCliOmnyoSdk(baseUrl);

  const host = { hostId: "host_target" };
  const file = { ...host, path: "/file" };
  const size = { cols: 80, rows: 24 };
  const scope = { kind: "environment", environmentId: "env_target" } as const;

  const child = {
    projectId: "project",
    parentThreadId: "thr_parent",
    origin: "cli",
    environment: { type: "reuse", environmentId: scope.environmentId },
    prompt: "Check status",
  } as const;

  const submission = {
    storeId: "store",
    submissionId: "sub_" + "a".repeat(32),
  };

  const approvals = [
    hosts.experimental_housekeeping(host),
    hosts.rtkStatus(host),
    hosts.providerCliStatus(host),
    hosts.detectProviderClis(host),
    files.readContext({ ...file, ifChanged: "a".repeat(64) }),
    files.write({ ...file, content: "hello" }),
    files.list(file),
    files.listPaths({ ...file, includeFiles: true, includeDirectories: true }),
    files.mkdir(file),
    projects.sources.add({
      ...file,
      projectId: "proj_target",
      type: "local_path",
    }),
    files.move({ ...host, sourcePath: "/file", destinationPath: "/moved" }),
    files.remove(file),
    terminals.create({
      ...size,
      scope,
      start: { mode: "argv", argv: ["pwd"] },
    }),
    terminals.create({
      ...size,
      scope: { kind: "host_path", ...host, cwd: null },
      start: { mode: "command", command: "pwd" },
    }),
    threads.spawn(child),
    threads.submissions.spawn({ ...child, ...submission }),
  ];

  await Promise.all(approvals);

  const extended = () =>
    dispatch.mock.calls.filter(
      ([options]) => options.headersTimeout === 65 * 60_000,
    );

  expect(extended()).toHaveLength(approvals.length);
  dispatch.mockClear();

  await Promise.all([
    hosts.get(host),
    projects.sources.add({ ...host, projectId: "proj_target", type: "clone" }),
    files.createPreview({ ...host, rootPath: "/" }),
    terminals.create({ ...size, scope, start: { mode: "shell" } }),
    threads.submissions.send({
      ...submission,
      threadId: "thr_parent",
      input: [{ type: "text", text: "Hello", mentions: [] }],
    }),
  ]);
  vi.stubEnv("OMNYO_AUTOMATION_ID", "auto");
  await createCliOmnyoSdk(baseUrl).hosts.providerCliStatus(host);
  vi.stubEnv("OMNYO_THREAD_ID", "");
  vi.stubEnv("OMNYO_AUTOMATION_ID", "");
  await createCliOmnyoSdk(baseUrl).hosts.providerCliStatus(host);
  expect(extended()).toHaveLength(0);

  await expect(
    files.read({ ...file, signal: AbortSignal.abort() }),
  ).rejects.toMatchObject({ name: "AbortError" });
});

it("keeps the configured tunnel for a machine access request", async () => {
  const target = await listen(
    createServer((_req, res) => {
      res.setHeader("content-type", "application/json");
      res.end('{"ok":true}');
    }),
  );

  const tunnels: string[] = [];
  const proxy = await listenTunnelProxy(tunnels);
  stubProxyEnv("http://" + proxy);
  stubInteractiveCaller();
  const { createCliOmnyoSdk } = await import("../client.js");
  const sdk = createCliOmnyoSdk("http://" + target);
  await expect(sdk.hosts.rtkStatus({ hostId: "host_target" })).resolves.toEqual(
    { ok: true },
  );
  expect(tunnels).toEqual([target]);
});

it.each([
  { name: "requests access by default", requestAccess: true, denied: false },
  { name: "uses existing access", requestAccess: false, denied: false },
  { name: "stops on denial", requestAccess: false, denied: true },
  {
    name: "requests access before admission",
    requestAccess: true,
    denied: false,
    managed: true,
  },
  {
    name: "respects denial with admission",
    requestAccess: false,
    denied: true,
    managed: true,
  },
])("omnyo run $name", async ({ requestAccess, denied, managed }) => {
  stubProxyEnv("");
  stubInteractiveCaller();
  vi.stubEnv("OMNYO_PROJECT_ID", "project");
  vi.stubEnv("OMNYO_CLI_ERROR_LOG", "0");
  vi.stubEnv(
    "OMNYO_SERVER_HEADERS",
    JSON.stringify({
      authorization: "Bearer fixture",
      ...(!requestAccess && {
        [MACHINE_ACCESS_REQUEST_HEADER.toUpperCase()]: "1",
      }),
    }),
  );
  vi.spyOn(process, "exit").mockImplementation((code) => {
    throw new Error("process.exit:" + code);
  });
  vi.spyOn(console, "error").mockImplementation(() => {});

  const calls: { path: string; headers: IncomingHttpHeaders }[] = [];

  const source = {
    id: "folder",
    hostId: "origin",
    type: "local_path",
    path: "/project",
  };

  const responses: Record<string, unknown> = {
    "/api/v1/hosts": [
      makeHost({ id: "origin", name: "Origin", executionEnabled: true }),
    ],
    "/api/v1/projects/project": { id: "project", sources: [source] },
    "/api/v1/terminals": denied
      ? { code: "cross_host_access_forbidden", message: "Access denied" }
      : { id: "term" },
    "/api/v1/terminals/term/output": {
      status: "exited",
      exitCode: 0,
      nextSeq: 0,
      chunks: [],
    },
  };

  const target = await listen(
    createServer((req, res) => {
      req.resume();
      const path = new URL(req.url ?? "/", "http://server").pathname;
      calls.push({ path, headers: req.headers });
      res.setHeader("content-type", "application/json");

      if (path === "/api/v1/terminals" && denied) res.statusCode = 403;
      else if (!(path in responses)) res.statusCode = 404;
      res.end(JSON.stringify(responses[path] ?? {}));
    }),
  );

  const { registerRunCommand } = await import("../commands/terminal.js");
  const program = new Command();
  registerRunCommand(program, () => "http://" + target);
  const previous = process.exitCode;

  try {
    const run = program.parseAsync([
      "node",
      "omnyo",
      "run",
      "--machine",
      source.hostId,
      "--source",
      source.id,
      ...(requestAccess ? [] : ["--no-request-access"]),
      ...(managed
        ? [
            "--admission",
            "shared",
            "--operation-id",
            "09fd2341-2db1-487a-bb84-e7c7179f5a21",
          ]
        : []),
      "--",
      "pwd",
    ]);

    if (denied) await expect(run).rejects.toThrow("process.exit:1");
    else await run;
  } finally {
    process.exitCode = previous;
  }

  expect(calls.filter(({ path }) => path === "/api/v1/terminals")).toHaveLength(
    1,
  );
  expect(calls.filter(({ path }) => path.endsWith("/output"))).toHaveLength(
    denied ? 0 : 1,
  );

  for (const { headers } of calls) {
    expect(headers[MACHINE_ACCESS_REQUEST_HEADER]).toBe(
      requestAccess ? "1" : undefined,
    );
    expect(headers[INBOX_CALLER_THREAD_HEADER]).toBe("thr_parent");
    expect(headers.authorization).toBe("Bearer fixture");
  }
});

it("accepts a native Request with an undici v8 dispatcher and returns a native Response", async () => {
  const target = await listen(
    createServer((req, res) => {
      req.resume();
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ ok: true, method: req.method }));
    }),
  );

  stubProxyEnv("");
  vi.resetModules();
  const { cliFetch, getHumanWaitDispatcher } = await import("../client.js");

  const response = await cliFetch(
    new Request(`http://${target}/api/v1/health`, {
      method: "POST",
      body: JSON.stringify({ ping: true }),
    }),
    { dispatcher: getHumanWaitDispatcher() },
  );

  expect(response).toBeInstanceOf(Response);
  expect(await response.json()).toEqual({ ok: true, method: "POST" });
});
