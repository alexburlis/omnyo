import { createServer, type Server } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { PassThrough, Readable } from "node:stream";
import { Agent } from "undici";
import { afterEach, expect, it, vi } from "vitest";

const servers: Server[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.resetModules();
  await Promise.all(
    servers
      .splice(0)
      .map((server) => new Promise((resolve) => server.close(resolve))),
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
  const proxyServer = createServer();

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
