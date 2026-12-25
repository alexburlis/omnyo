import test from "node:test";
import assert from "node:assert/strict";
import {
  hostedRelease,
  isTransientHealthzError,
} from "./deploy-hosted-release.mjs";
import { readHostedBaselines } from "./lib/hosted-targets.mjs";

const previous = "a".repeat(40);

const commit = "b".repeat(40);

const version = "1.0.373";

const args = ["--commit", commit, "--version", version];

const uuid = "relay0001";

const repo = "alexburlis/omnyo";

function fixture() {
  const calls = [];

  const data = {
    tip: previous,
    pin: previous,
    status: "finished",
    health: "running:healthy",
    deployment: "deploy01",
    live: previous,
    window: false,
    hold: false,
    rows: [{}],
    feed: "version: " + version,
    mac: "omnyo-" + version + "-arm64.zip",
    main: commit,
  };

  let time = 0;

  const io = {
    env: {
      OMNYO_CHIBISTACK_MCP_URL: "https://ci.example/mcp",
      OMNYO_RELAY_APP_UUID: uuid,
      OMNYO_RELAY_KUMA_GROUP: "31",
    },
    now: () => time,
    sleep: async (delay) => {
      time += delay;
      data.health = "running:healthy";
    },
    publishHosted: async (opts) => {
      assert.equal(opts.commit, commit);
      calls.push("published verified bundles");
    },
    checks: async (sha) => {
      assert.equal(sha, commit);
      calls.push("checks");
    },
    async command(program, op, ...rest) {
      calls.push([program, op, ...rest].join(" "));

      switch (op) {
        case "release":
          assert.equal(program, "gh");
          assert.deepEqual(rest, [
            "download",
            "macos",
            "--repo",
            repo,
            "--pattern",
            "public-beta-mac.yml",
            "--output",
            "-",
          ]);

          return data.feed;
        case "show":
          return JSON.stringify({ version });
        case "ls-remote":
          return rest
            .slice(1)
            .map(
              (ref) =>
                (ref.endsWith("main") ? data.main : data.tip) + "\t" + ref,
            )
            .join("\n");
        case "merge-base":
          assert.deepEqual(rest, ["--is-ancestor", previous, commit]);

          if (data.diverged) throw new Error("diverged");

          return "";
        case "push":
          data.tip = commit;

          return "";
        case "status":
          return data.window
            ? "471  single   ACTIVE under-maintenance today Omnyo relay " +
                commit +
                "\n        covers 31 Omnyo relay"
            : "No maintenance windows exist. Monitoring is live.";
        case "open":
          data.window = true;

          return "        covers 31 Omnyo relay\n  kuma-maintenance close 471";
        case "close":
          assert.deepEqual(rest, ["471"]);
          data.window = false;

          return "";
        case "app":
          return JSON.stringify({
            uuid,
            git_repository: repo,
            git_branch: "main",
            git_commit_sha: data.pin,
            status: data.health,
            name: "omnyo-relay",
          });
        case "deployments":
          return JSON.stringify([
            {
              commit: data.live,
              deployment_uuid: data.deployment,
              status: data.status,
            },
          ]);
        case "pin":
          data.pin = rest[1];

          return JSON.stringify({ uuid, http: 200, git_commit_sha: data.pin });
        case "deploy":
          data.health = "running:starting";
          data.live = commit;
          data.deployment = "deploy02";

          if (data.fail) data.status = "failed";

          return JSON.stringify({
            http: 200,
            deployments: [
              { resource_uuid: uuid, deployment_uuid: data.deployment },
            ],
          });
        case "deploy-error":
        case "deploy-log":
          return "internal diagnostics";
        default:
          throw new Error("unexpected command " + op);
      }
    },
    async request(url, opts) {
      calls.push(url);

      if (url === io.env.OMNYO_CHIBISTACK_MCP_URL) {
        assert.equal(JSON.parse(opts.body).params.name, "overview");

        const apps = ["omnyo-demo", "omnyo-landing"].map((app) => ({
          app,
          health: { healthy: true },
          deployment: {
            hold: data.hold,
            current: { release: { app, sha: data.tip } },
          },
        }));

        return JSON.stringify({ result: { structuredContent: { apps } } });
      }

      if (url === "https://omnyo.link/healthz") return "live\n";

      if (
        url ===
        "https://demo.omnyohq.com/api/v1/threads/thr_demo00000001/timeline"
      )
        return JSON.stringify({ rows: data.rows });

      if (url === "https://demo.omnyohq.com/")
        return '<html class="omnyo-app-shell-root">';

      if (url === "https://omnyohq.com/")
        return [
          "macos/" + data.mac,
          "android/Omnyo-Android.apk",
          "windows/Omnyo-Windows-x64.exe",
          "linux/Omnyo-Linux-x64.AppImage",
        ]
          .map(
            (path) =>
              '<a href="https://github.com/' +
              repo +
              "/releases/download/" +
              path +
              '">',
          )
          .join("");

      if (url.endsWith("/health")) return '{"ok":true}';
      throw new Error("unexpected URL");
    },
  };

  return {
    calls,
    io,
    data,
    mutations: () =>
      calls.filter((s) =>
        /^(?:git push|coolify-api (?:pin|deploy )|kuma-maintenance (?:open|close))/u.test(
          s,
        ),
      ),
  };
}

test("default read verifies all live surfaces without writes, including alias and versioned downloads", async () => {
  const { io, data, mutations } = fixture();
  data.tip = data.pin = data.live = commit;
  const channels = ["omnyo-relay", "omnyo-landing", "omnyo-demo"];
  assert.deepEqual(
    await readHostedBaselines({ channels }, io),
    Object.fromEntries(channels.map((c) => [c, commit])),
  );
  assert.deepEqual(
    (await hostedRelease([...args, "--relay", "--chibistack"], io)).verified,
    channels,
  );
  data.mac = "Omnyo-macOS.zip";
  await hostedRelease([...args, "--verify-only", "--landing"], io);
  data.mac = "omnyo-1.0.370-arm64.zip";
  await assert.rejects(hostedRelease([...args, "--landing"], io), /download/u);
  data.rows = [];
  await assert.rejects(hostedRelease([...args, "--demo"], io), /timeline/u);
  await assert.rejects(
    hostedRelease([...args, "--relay", "--deploy", "--verify-only"], io),
    /Specify/u,
  );
  assert.deepEqual(mutations(), []);
});

test("the website can ship ahead of Mac and must still link the live feed version", async () => {
  const { io, data, mutations } = fixture();
  data.tip = commit;
  data.feed = "version: 1.0.372";
  data.mac = "omnyo-1.0.372-arm64.zip";
  await hostedRelease([...args, "--landing"], io);
  data.mac = "omnyo-" + version + "-arm64.zip";
  await assert.rejects(hostedRelease([...args, "--landing"], io), /download/u);

  for (const feed of [
    "",
    "version: bogus",
    "version: " + version + "\nversion: 1.0.372",
  ]) {
    data.feed = feed;
    await assert.rejects(hostedRelease([...args, "--landing"], io), /feed/u);
  }

  assert.deepEqual(mutations(), []);
});

test("deploy once, then join healthy targets and avoid duplicate deploys", async () => {
  const { io, calls, mutations } = fixture();
  const cmd = [...args, "--deploy", "--relay", "--chibistack"];
  await hostedRelease(cmd, io);
  assert.ok(
    calls.indexOf("published verified bundles") > calls.indexOf("checks"),
  );
  assert.ok(
    calls.indexOf("published verified bundles") <
      calls.findIndex((c) => c.startsWith("git push")),
  );
  const writes = mutations();
  assert.equal(writes.length, 5);
  assert.ok(
    writes.includes(
      "git push --atomic https://github.com/" +
        repo +
        ".git " +
        commit +
        ":refs/heads/landing-release " +
        commit +
        ":refs/heads/demo-release",
    ),
  );
  const relay = writes.filter((line) => !line.startsWith("git"));
  assert.match(
    relay[0],
    /open --group 31 --minutes 20 --i-will-close-it-early/u,
  );
  assert.deepEqual(relay.slice(1), [
    "coolify-api pin " + uuid + " " + commit,
    "coolify-api deploy " + uuid + " --force",
    "kuma-maintenance close 471",
  ]);
  assert.ok(calls.indexOf("checks") < calls.indexOf(writes[0]));
  assert.ok(
    calls.indexOf("https://omnyo.link/healthz") < calls.indexOf(relay.at(-1)),
  );
  assert.equal(calls.at(-1), "kuma-maintenance status");
  assert.equal(io.now(), 10000);
  await hostedRelease(cmd, io);
  assert.deepEqual(mutations(), writes);
});

test("resumes a matching owned relay window after interruption", async () => {
  const { io, data, mutations } = fixture();
  data.pin = data.live = commit;
  data.window = true;
  await hostedRelease([...args, "--deploy", "--relay"], io);
  assert.deepEqual(mutations(), ["kuma-maintenance close 471"]);
});

test("failed deployment reports exact window and runs bounded diagnostics without leaking output", async () => {
  const { io, calls, data } = fixture();
  data.fail = true;
  await assert.rejects(
    hostedRelease([...args, "--deploy", "--relay"], io),
    (error) =>
      /Kuma 471 present/u.test(error.message) &&
      !error.message.includes("diagnostics"),
  );
  assert.ok(calls.includes("coolify-api deploy-error deploy02"));
  assert.ok(calls.includes("coolify-api deploy-log deploy02 60"));
  assert.equal(data.window, true);
});

test("preflight blocks the whole wave on hold, divergence, conflicting window, stale main or failed checks", async () => {
  for (const patch of [
    { hold: true },
    { diverged: true },
    { window: true },
    { main: previous },
    { pin: commit },
    { status: "in_progress" },
    { checks: true },
  ]) {
    const { io, data, mutations } = fixture();
    Object.assign(data, patch);

    if (patch.checks)
      io.checks = async () => {
        throw new Error("pending");
      };

    await assert.rejects(
      hostedRelease([...args, "--deploy", "--relay", "--chibistack"], io),
    );
    assert.deepEqual(mutations(), []);
  }
});

test("no branch changes after an unverified upload or a moving main", async () => {
  for (const drift of [false, true]) {
    const { data, io, mutations } = fixture();
    io.publishHosted = async () => {
      if (drift) data.main = previous;
      else throw new Error("failed readback");
    };

    await assert.rejects(
      hostedRelease([...args, "--demo", "--deploy"], io),
      /failed readback|inputs changed/u,
    );
    assert.deepEqual(mutations(), []);
  }
});

test("retries transient relay healthz errors during swap and still closes Kuma window", async () => {
  const { io, calls, data } = fixture();
  const baseRequest = io.request;

  const failures = [
    new TypeError("fetch failed"),
    new Error("Hosted read failed (HTTP 502)"),
    Object.assign(new Error("timed out"), { name: "TimeoutError" }),
  ];

  let healthzCalls = 0;

  io.request = async (url, opts) => {
    if (url === "https://omnyo.link/healthz") {
      calls.push(url);
      const next = failures[healthzCalls];
      healthzCalls += 1;

      if (next) throw next;

      return "live\n";
    }

    return baseRequest(url, opts);
  };

  await hostedRelease([...args, "--deploy", "--relay"], io);
  assert.equal(healthzCalls, 4);
  assert.equal(data.window, false);
  const lastHealthz = calls.lastIndexOf("https://omnyo.link/healthz");
  const closeIndex = calls.indexOf("kuma-maintenance close 471");
  assert.ok(lastHealthz >= 0 && closeIndex > lastHealthz);
});

test("stops after bounded consecutive transient relay healthz retries", async () => {
  const { io, data } = fixture();
  const baseRequest = io.request;
  let healthzCalls = 0;

  io.request = async (url, opts) => {
    if (url === "https://omnyo.link/healthz") {
      healthzCalls += 1;
      throw new TypeError("fetch failed");
    }

    return baseRequest(url, opts);
  };

  await assert.rejects(
    hostedRelease([...args, "--deploy", "--relay"], io),
    /fetch failed.*Kuma 471 present/u,
  );
  assert.equal(healthzCalls, 7);
  assert.equal(data.window, true);
});

test("fails fast on non-transient relay healthz errors", async () => {
  assert.equal(
    isTransientHealthzError(
      Object.assign(new Error("reset"), { code: "ECONNRESET" }),
    ),
    true,
  );
  assert.equal(
    isTransientHealthzError(
      Object.assign(new Error("socket"), { cause: { code: "UND_ERR_SOCKET" } }),
    ),
    true,
  );
  assert.equal(
    isTransientHealthzError(new Error("Hosted read failed (HTTP 503)")),
    true,
  );
  assert.equal(
    isTransientHealthzError(new Error("Hosted read failed (HTTP 504)")),
    true,
  );

  const nonTransient = [
    new Error("Hosted read failed (HTTP 404)"),
    new Error("Hosted read failed (HTTP 500)"),
    new TypeError("fetch failed", { cause: new Error("unexpected redirect") }),
  ];

  for (const error of nonTransient) {
    assert.equal(isTransientHealthzError(error), false);
    const { io, data } = fixture();
    const baseRequest = io.request;
    let healthzCalls = 0;

    io.request = async (url, opts) => {
      if (url === "https://omnyo.link/healthz") {
        healthzCalls += 1;
        throw error;
      }

      return baseRequest(url, opts);
    };

    await assert.rejects(hostedRelease([...args, "--deploy", "--relay"], io));
    assert.equal(healthzCalls, 1);
    assert.equal(data.window, true);
  }
});

test("timeout preserves last transient relay healthz probe error", async () => {
  const { io, data } = fixture();
  data.pin = data.live = commit;
  const baseRequest = io.request;
  let time = 0;
  io.now = () => time;
  io.sleep = async () => {
    time += 40_000;
  };

  io.request = async (url, opts) => {
    if (url === "https://omnyo.link/healthz")
      throw new TypeError("fetch failed");

    return baseRequest(url, opts);
  };

  await assert.rejects(
    hostedRelease([...args, "--verify-only", "--relay"], io),
    /Relay health timed out: fetch failed/u,
  );
});
