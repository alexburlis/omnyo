import { randomBytes } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { GitHubAppAccess } from "../github-app.js";
import { githubWatchConnection } from "../bot-watch-github.js";
import { readChecks, WatchHold } from "../bot-checks.js";
import { targetFor } from "../bot-watch-access.js";
import { discoveryContract } from "../host-contract.js";
import { grant, fixture, owner } from "../testing/watch.js";
import { createFakePluginHost } from "../testing/plugin-host.js";
import plugin from "../server.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

const repo = { id: 37, owner: { id: 42 }, full_name: "acme/web" };

const target = targetFor(grant.scope);

const signal = owner.experimental_signal;

function connections() {
  const state = {
    attached: true,
    primary: "host",
    user: 8,
    mode: grant.scope.accountId.startsWith("app:") ? "app" : "personal",
  };

  const f = fixture();

  const issue = vi.fn(async () => ({
    token: randomBytes(32).toString("hex"),
    appId: "1",
    appSlug: "checks",
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  }));

  const app = new GitHubAppAccess({
    status: async () => ({
      appSlug: "checks",
      connected: true,
      repositories: ["acme/web"],
      personalFallbackAllowed: false,
    }),
    issue,
  });

  const personal = vi.fn(async (hostId: string, args: string[]) => {
    expect(hostId).toBe("host");
    discoveryContract.gh.input.parse({ args, timeoutMs: 30000 });
    const endpoint = args[1]!;

    if (endpoint === "user") return JSON.stringify({ id: state.user, login: "me" });

    return JSON.stringify(
      endpoint === "repos/acme/web" ? repo : await f.get(endpoint.slice("repos/acme/web/".length)),
    );
  });

  const reads: string[] = [];

  const fetch = vi.fn(async (url: string, options: RequestInit) => {
    expect(options.method).toBe("GET");
    expect(url.startsWith("https://api.github.com/repos/acme/web")).toBe(true);
    reads.push(url);
    const endpoint = url.slice("https://api.github.com/repos/acme/web/".length);

    return Response.json(endpoint ? await f.get(endpoint) : repo);
  });

  vi.stubGlobal("fetch", fetch);

  const connect = githubWatchConnection({
    app,
    primary: async () => state.primary,
    mode: async () => (state.mode === "app" ? "app" : "personal"),
    personal,
    attached: async () => state.attached,
    retryAt: () => undefined,
  });

  return { connect, state, issue, fetch, personal, reads, db: f.db };
}

it("uses one trusted repository reader and no personal or notification endpoint in App mode", async () => {
  const f = connections();
  const reader = await f.connect(grant.scope, target, signal);
  const result = await readChecks(target, reader.get);
  expect(result.checks.map((c) => c.name)).toEqual(["A", "B"]);
  expect(f.issue).toHaveBeenCalledExactlyOnceWith({
    repository: target.repo,
    operation: "discovery",
    runId: "private-checks",
  });
  expect(f.personal).not.toHaveBeenCalled();
  expect(f.reads.some((url) => url.includes("notifications"))).toBe(false);
  f.fetch.mockResolvedValueOnce(
    new Response(null, { status: 429, headers: { "retry-after": "900" } }),
  );
  const before = Date.now();
  await expect(reader.get("pulls/84")).rejects.toMatchObject({
    retryAt: expect.toSatisfy((at: number) => at >= before + 900000),
  });
  f.db.close();
});

it("uses the chosen primary personal host and blocks account, project or host changes", async () => {
  const f = connections();
  const scope = { ...grant.scope, accountId: "personal:8" };
  f.state.mode = "personal";
  const reader = await f.connect(scope, target, signal);
  await expect(readChecks(target, reader.get)).resolves.toMatchObject({ state: "open" });
  f.state.user = 42;
  await expect(readChecks(target, reader.get)).rejects.toThrow(WatchHold);
  f.state.attached = false;
  await expect(f.connect(scope, target, signal)).rejects.toThrow(WatchHold);
  f.state.primary = "replacement";
  f.state.attached = true;
  await expect(f.connect(scope, target, signal)).rejects.toThrow(WatchHold);
  expect(f.issue).not.toHaveBeenCalled();
  expect(f.fetch).not.toHaveBeenCalled();
  expect(
    f.personal.mock.calls.every(
      ([, args]) =>
        args[0] === "api" && !args.includes("--method") && !args[1]?.includes("notifications"),
    ),
  ).toBe(true);
  f.db.close();
});

it("registers private RPC separately, denies machine calls, and preserves populated migrations across reloads", async () => {
  const options = {
    sdk: { system: { config: async () => ({ primaryHostId: "host" }) } },
    experimental_callHostRpc: async () => ({ state: "ready", error: null }),
  };

  let host = createFakePluginHost(options);

  try {
    await plugin(host.api);
    host.api.storage
      .database()
      .prepare(
        "INSERT INTO items (repo,number,kind,title,state,author,labels,url,body,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
      )
      .run(
        "acme/web",
        84,
        "pr",
        "Review",
        "open",
        "author",
        "[]",
        "https://github.com/acme/web",
        "",
        new Date().toISOString(),
      );

    for (let index = 0; index < 2; index++) {
      host = await host.harness.lifecycle.reload(plugin);
      const db = host.api.storage.database();
      expect(db.prepare("SELECT number FROM items").pluck().get()).toBe(84);
      expect(db.prepare("SELECT count(*) FROM bot_pr_watches").pluck().get()).toBe(0);
      expect(db.pragma("foreign_key_check")).toEqual([]);
      await expect(
        host.harness.behavior.callRpc("privateChecks", {
          repo: target.repo,
          number: 84,
          projectId: "web",
          command: { kind: "status" },
        }),
      ).rejects.toThrow(/owner app/);
    }
  } finally {
    await host.harness.lifecycle.dispose();
  }
});
