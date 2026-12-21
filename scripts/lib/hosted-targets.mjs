import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import { RELEASES_REPOSITORY } from "../../packages/config/src/public-mac-release.mjs";
import { checkGithub } from "./release-codeql.mjs";

const run = promisify(execFile);

async function command(program, ...args) {
  try {
    return (
      await run(program, args, { timeout: 45000, maxBuffer: 4 * 1024 * 1024 })
    ).stdout.trim();
  } catch {
    throw new Error(program + " " + args[0] + " failed");
  }
}

async function request(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });

  if (!res.ok) throw new Error("Hosted read failed (HTTP " + res.status + ")");

  return res.text();
}

export const hostedIO = {
  command,
  request,
  sleep,
  now: Date.now,
  env: process.env,
  async publishHosted(opts) {
    const { publishHosted } = await import("./hosted-publisher.mjs");

    return publishHosted(opts);
  },
  checks: (commit) => checkGithub(process.cwd(), commit),
};

export const branches = {
  "omnyo-landing": "landing-release",
  "omnyo-demo": "demo-release",
};

export const shaPattern = /^[a-f0-9]{40}$/u;

export function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

export function parseResponse(body) {
  try {
    return JSON.parse(body);
  } catch {
    throw new Error("Invalid JSON in hosted release readback");
  }
}

export async function overview(io, channels) {
  const url = new URL(io.env.OMNYO_CHIBISTACK_MCP_URL);
  requireValue(
    url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      url.pathname === "/mcp" &&
      !url.search &&
      !url.hash,
    "Expected HTTPS Chibistack MCP URL",
  );

  const response = parseResponse(
    await io.request(url.href, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "overview", arguments: {} },
      }),
    }),
  );

  const apps = response.result?.structuredContent?.apps;
  requireValue(
    !response.error && !response.result?.isError && Array.isArray(apps),
    "Chibistack overview unavailable",
  );

  return Object.fromEntries(
    channels.map((channel) => {
      const matches = apps.filter((a) => a.app === channel);
      const [row] = matches;
      const release = row?.deployment?.current?.release;
      requireValue(
        matches.length === 1 &&
          !row.error &&
          row.deployment?.hold === false &&
          release?.app === channel &&
          shaPattern.test(release.sha),
        channel + " on hold or missing live deployment",
      );

      return [
        channel,
        { sha: release.sha, healthy: row.health?.healthy === true },
      ];
    }),
  );
}

export async function readRelay(io) {
  const id = io.env.OMNYO_RELAY_APP_UUID;
  requireValue(
    /^[a-z0-9]{8,64}$/u.test(id ?? ""),
    "Expected OMNYO_RELAY_APP_UUID",
  );

  const [app, rows] = await Promise.all(
    [
      io.command("coolify-api", "app", id),
      io.command("coolify-api", "deployments", id, "10"),
    ].map(async (p) => parseResponse(await p)),
  );

  requireValue(
    app.uuid === id &&
      app.name === "omnyo-relay" &&
      app.git_repository === RELEASES_REPOSITORY &&
      app.git_branch === "main" &&
      shaPattern.test(app.git_commit_sha),
    "Unexpected Coolify app or source",
  );
  requireValue(
    Array.isArray(rows) &&
      rows.length > 0 &&
      rows.every((r) => /^[a-zA-Z0-9_-]{8,64}$/u.test(r.deployment_uuid ?? "")),
    "Missing Coolify deployment identity",
  );

  return { app, latest: rows[0] };
}

export async function readHostedBaselines({ channels }, io = hostedIO) {
  const targets = channels.filter((c) => Object.hasOwn(branches, c));
  const result = {};
  await Promise.all([
    targets.length &&
      overview(io, targets).then((rows) => {
        for (const [name, row] of Object.entries(rows)) {
          requireValue(row.healthy, name + " is unhealthy");
          result[name] = row.sha;
        }
      }),
    channels.includes("omnyo-relay") &&
      readRelay(io).then(({ app, latest }) => {
        requireValue(
          latest.status === "finished" &&
            latest.commit === app.git_commit_sha &&
            app.status === "running:healthy",
          "Relay deployment is unhealthy or does not match pin",
        );
        result["omnyo-relay"] = latest.commit;
      }),
  ]);

  return result;
}
