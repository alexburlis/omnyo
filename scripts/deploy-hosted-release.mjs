import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { parseReleaseVersion } from "../packages/config/src/release-version.mjs";
import {
  ALIAS_ASSET_NAME,
  FEED_NAME,
  RELEASE_TAG,
  ANDROID_ALIAS_ASSET_NAME,
  LINUX_ALIAS_ASSET_NAMES,
  WINDOWS_ALIAS_ASSET_NAMES,
  PUBLIC_MAC_RELEASE_URL,
  PUBLIC_ANDROID_RELEASE_URL,
  PUBLIC_LINUX_RELEASE_URL,
  PUBLIC_WINDOWS_RELEASE_URL,
  RELEASES_REPOSITORY,
} from "../packages/config/src/public-mac-release.mjs";
import {
  branches,
  hostedIO,
  overview,
  parseResponse,
  readRelay,
  requireValue,
  shaPattern,
} from "./lib/hosted-targets.mjs";

const remote = "https://github.com/" + RELEASES_REPOSITORY + ".git";

const relay = "https://omnyo.link/healthz";

const TRANSIENT_HEALTHZ_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "EPIPE",
  "EAI_AGAIN",
  "ENOTFOUND",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET",
  "UND_ERR_CLOSED",
  "UND_ERR_ABORTED",
  "ERR_SSL_UNEXPECTED_EOF_WHILE_READING",
]);

const MAX_TRANSIENT_HEALTHZ_RETRIES = 6;

export function isTransientHealthzError(error) {
  if (!error || typeof error !== "object") return false;

  const name = typeof error.name === "string" ? error.name : "";

  if (name === "TimeoutError" || name === "AbortError") return true;

  const message = typeof error.message === "string" ? error.message : "";

  const causeMessage =
    typeof error.cause?.message === "string" ? error.cause.message : "";

  if (/\bredirect\b/iu.test(message) || /\bredirect\b/iu.test(causeMessage))
    return false;

  if (/^Hosted read failed \(HTTP (?:429|502|503|504)\)$/u.test(message))
    return true;

  const code = typeof error.code === "string" ? error.code : "";

  const causeCode =
    typeof error.cause?.code === "string" ? error.cause.code : "";

  if (
    TRANSIENT_HEALTHZ_CODES.has(code) ||
    TRANSIENT_HEALTHZ_CODES.has(causeCode)
  )
    return true;

  return /\bfetch failed\b/iu.test(message);
}

async function until(io, minutes, description, read, detail) {
  const end = io.now() + minutes * 60000;

  do {
    if (await read()) return;
    await io.sleep(10000);
  } while (io.now() < end);

  const suffix = detail?.();
  throw new Error(description + " timed out" + (suffix ? ": " + suffix : ""));
}

async function liveMacVersion(io) {
  const feed = await io.command(
    "gh",
    "release",
    "download",
    RELEASE_TAG,
    "--repo",
    RELEASES_REPOSITORY,
    "--pattern",
    FEED_NAME,
    "--output",
    "-",
  );

  const versions = feed
    .split(/\r?\n/u)
    .filter((line) => line.startsWith("version:"));

  const version = versions[0]?.slice("version:".length).trim();

  requireValue(
    versions.length === 1 && parseReleaseVersion(version) !== null,
    "Missing or ambiguous public Mac feed version",
  );

  return version;
}

async function livePage(io, name) {
  if (name === "omnyo-demo") {
    const site = "https://demo.omnyohq.com";

    const [health, html, timeline] = await Promise.all(
      ["/health", "/", "/api/v1/threads/thr_demo00000001/timeline"].map(
        (path) => io.request(site + path),
      ),
    );

    const { rows } = parseResponse(timeline);
    requireValue(
      parseResponse(health).ok === true &&
        /<html\b[^>]*\bomnyo-app-shell-root\b/u.test(html) &&
        Array.isArray(rows) &&
        rows.length > 0,
      "Demo health, app shell or public timeline invalid",
    );

    return;
  }

  const [macVersion, health, html] = await Promise.all([
    liveMacVersion(io),
    io.request("https://omnyohq.com/api/v0/health"),
    io.request("https://omnyohq.com/"),
  ]);

  const links = new Set(
    Array.from(
      html.matchAll(/<a\s[^>]*?\bhref=["']([^"']+)["']/giu),
      (match) => match[1],
    ),
  );

  requireValue(
    parseResponse(health).ok === true &&
      [ALIAS_ASSET_NAME, "omnyo-" + macVersion + "-arm64.zip"].some((file) =>
        links.has(PUBLIC_MAC_RELEASE_URL + file),
      ) &&
      links.has(PUBLIC_ANDROID_RELEASE_URL + ANDROID_ALIAS_ASSET_NAME) &&
      links.has(PUBLIC_WINDOWS_RELEASE_URL + WINDOWS_ALIAS_ASSET_NAMES.x64) &&
      links.has(PUBLIC_LINUX_RELEASE_URL + LINUX_ALIAS_ASSET_NAMES.x64),
    "Landing health or release download links invalid",
  );
}

async function refs(io, names) {
  const rows = (
    await io.command(
      "git",
      "ls-remote",
      remote,
      ...names.map((n) => "refs/heads/" + n),
    )
  ).split("\n");

  return Object.fromEntries(
    names.map((name) => {
      const ref = "refs/heads/" + name;

      const matches = rows
        .map((r) => r.split(/\s+/u))
        .filter(([, n]) => n === ref);

      requireValue(
        matches.length === 1 && shaPattern.test(matches[0][0]),
        "Missing release ref " + name,
      );

      return [name, matches[0][0]];
    }),
  );
}

async function planChibistack(io, opts) {
  const { targets, commit, deploy } = opts;

  const [live, tips] = await Promise.all([
    overview(io, targets),
    refs(
      io,
      targets.map((t) => branches[t]),
    ),
  ]);

  const updates = [];

  for (const name of targets) {
    const branch = branches[name];
    const tip = tips[branch];
    const row = live[name];

    if (tip === commit) continue;
    requireValue(
      deploy && tip === row.sha && row.healthy,
      name + " ref or live deployment changed",
    );
    await io.command("git", "merge-base", "--is-ancestor", tip, commit);
    updates.push(commit + ":refs/heads/" + branch);
  }

  return async () => {
    if (updates.length) {
      await io.publishHosted(opts);

      const current = await refs(io, [
        "main",
        ...targets.map((t) => branches[t]),
      ]);

      requireValue(
        current.main === commit &&
          targets.every((t) => current[branches[t]] === tips[branches[t]]),
        "Hosted release inputs changed before push",
      );
      await io.command("git", "push", "--atomic", remote, ...updates);
    }

    await until(io, deploy ? 25 : 1, "Chibistack", async () => {
      const next = await overview(io, targets);

      return targets.every((n) => next[n].sha === commit && next[n].healthy);
    });

    const final = await refs(
      io,
      targets.map((t) => branches[t]),
    );

    requireValue(
      Object.values(final).every((sha) => sha === commit),
      "Release branch advanced during rollout",
    );
    await Promise.all(targets.map((name) => livePage(io, name)));

    return targets;
  };
}

function windows(raw) {
  if (raw === "No maintenance windows exist. Monitoring is live.") return [];
  const blocks = raw.trim().split(/\n(?=\s*\d+\s+)/u);

  return blocks.map((block) => {
    const match = /^\s*(\d+)\s+\S+\s+(ACTIVE|inactive)\s+[^\n]+/u.exec(block);
    requireValue(match, "Unrecognized Kuma status");

    return {
      id: match[1],
      titleLine: match[0],
      active: match[2] === "ACTIVE",
      groups: Array.from(block.matchAll(/^\s*covers (\d+) (.+)$/gmu), (m) => [
        m[1],
        m[2],
      ]),
    };
  });
}

async function planRelay(io, { commit, deploy }) {
  const { app, latest } = await readRelay(io);
  const id = app.uuid;
  const group = io.env.OMNYO_RELAY_KUMA_GROUP;
  const title = "Omnyo relay " + commit;
  const kuma = (...args) => io.command("kuma-maintenance", ...args);
  const status = async () => windows(await kuma("status"));

  const coolify = async (...args) =>
    parseResponse(await io.command("coolify-api", ...args));

  const needsDeploy = latest.commit !== commit;

  if (needsDeploy) {
    requireValue(
      deploy &&
        latest.status === "finished" &&
        app.status === "running:healthy" &&
        app.git_commit_sha === latest.commit,
      "Unexpected relay baseline or deployment in progress",
    );
    await io.command(
      "git",
      "merge-base",
      "--is-ancestor",
      latest.commit,
      commit,
    );
  } else {
    requireValue(app.git_commit_sha === commit, "Relay pin drift");
  }

  let windowId;

  if (deploy) {
    requireValue(
      /^[1-9]\d*$/u.test(group ?? ""),
      "Expected numeric OMNYO_RELAY_KUMA_GROUP",
    );

    const relevant = (await status()).filter(
      (w) => w.active && w.groups.some(([n]) => n === group),
    );

    if (relevant.length) {
      const [w] = relevant;
      requireValue(
        !needsDeploy &&
          relevant.length === 1 &&
          w.titleLine.endsWith(title) &&
          w.groups.length === 1 &&
          w.groups[0][1] === "Omnyo relay",
        "Inspect the existing relay maintenance window",
      );
      windowId = w.id;
    }
  }

  return async () => {
    let deployment = needsDeploy ? undefined : latest.deployment_uuid;

    try {
      if (needsDeploy) {
        const opened = await kuma(
          "open",
          "--group",
          group,
          "--minutes",
          "20",
          "--i-will-close-it-early",
          "--title",
          title,
          "--reason",
          "Deploy " + commit,
        );

        windowId = /kuma-maintenance close (\d+)\b/u.exec(opened)?.[1];
        requireValue(
          windowId &&
            opened
              .split("\n")
              .some((l) => l.trim() === "covers " + group + " Omnyo relay"),
          "Kuma window or monitor mismatch",
        );
        const fresh = await readRelay(io);
        requireValue(
          fresh.latest.deployment_uuid === latest.deployment_uuid &&
            fresh.app.git_commit_sha === latest.commit,
          "Relay changed before pin",
        );
        const pin = await coolify("pin", id, commit);
        requireValue(
          pin.http === 200 && pin.uuid === id && pin.git_commit_sha === commit,
          "Relay pin failed verification",
        );
        const result = await coolify("deploy", id, "--force");
        const [row] = result.deployments ?? [];
        requireValue(
          [200, 201].includes(result.http) &&
            result.deployments?.length === 1 &&
            row.resource_uuid === id &&
            /^[a-zA-Z0-9_-]{8,64}$/u.test(row.deployment_uuid ?? ""),
          "Missing relay deployment ID",
        );
        deployment = row.deployment_uuid;
      }

      let transientHealthzErrors = 0;
      let lastHealthzError;

      await until(
        io,
        deploy ? 16 : 1,
        "Relay health",
        async () => {
          const state = await readRelay(io);
          const row = state.latest;
          requireValue(
            state.app.git_commit_sha === commit,
            "Relay pin changed",
          );

          if (needsDeploy && row.deployment_uuid === latest.deployment_uuid)
            return false;
          requireValue(
            row.deployment_uuid === deployment,
            "Relay deployment superseded",
          );

          if (["queued", "in_progress", "pending"].includes(row.status))
            return false;
          requireValue(
            row.status === "finished" && row.commit === commit,
            "Relay deployment failed or wrong commit",
          );

          if (state.app.status === "running:starting") return false;
          requireValue(
            state.app.status === "running:healthy",
            "Relay unhealthy",
          );

          let body;

          try {
            body = await io.request(relay);
          } catch (error) {
            if (
              !isTransientHealthzError(error) ||
              transientHealthzErrors >= MAX_TRANSIENT_HEALTHZ_RETRIES
            )
              throw error;

            transientHealthzErrors += 1;
            lastHealthzError =
              error instanceof Error ? error.message : String(error);

            return false;
          }

          transientHealthzErrors = 0;
          lastHealthzError = undefined;

          return body.trim() === "live";
        },
        () => lastHealthzError,
      );

      if (windowId) {
        await kuma("close", windowId);
        requireValue(
          !(await status()).some((w) => w.id === windowId),
          "Kuma window still present",
        );
      }

      return ["omnyo-relay"];
    } catch (error) {
      if (deployment)
        await Promise.allSettled([
          io.command("coolify-api", "deploy-error", deployment),
          io.command("coolify-api", "deploy-log", deployment, "60"),
        ]);

      const state = await status().then(
        (rows) => (rows.some((w) => w.id === windowId) ? "present" : "absent"),
        () => "unknown",
      );

      throw new Error(
        error.message +
          ". Deployment " +
          (deployment ?? "unconfirmed") +
          ". Kuma " +
          (windowId ? windowId + " " + state : "ID unconfirmed, check status"),
      );
    }
  };
}

export async function hostedRelease(argv, io = hostedIO) {
  const flag = { type: "boolean" };

  const { values: v } = parseArgs({
    args: argv,
    options: {
      commit: { type: "string" },
      version: { type: "string" },
      deploy: flag,
      prepare: flag,
      out: { type: "string" },
      expect: { type: "string" },
      "host-signing-overlay": { type: "string" },
      "verify-only": flag,
      relay: flag,
      chibistack: flag,
      landing: flag,
      demo: flag,
    },
  });

  const { commit, version, deploy = false } = v;

  const targets = Object.keys(branches).filter(
    (name) => v.chibistack || v[name.slice(6)],
  );

  requireValue(
    (v.relay || targets.length) &&
      !(v.deploy && v["verify-only"]) &&
      shaPattern.test(commit ?? "") &&
      /^\d+\.\d+\.\d+$/u.test(version ?? ""),
    "Specify --commit SHA --version X.Y.Z and --relay, --chibistack, --landing or --demo. Choose --verify-only (default) or --deploy",
  );

  const opts = {
    commit,
    version,
    deploy,
    targets,
    out: v.out,
    expect: v.expect,
    overlay: v["host-signing-overlay"],
  };

  if (v.prepare) {
    requireValue(
      !deploy && !v["verify-only"] && !v.relay && targets.length && v.out,
      "Use --prepare --out DIR for a website or demo build",
    );
    const { prepareHosted } = await import("./lib/hosted-publisher.mjs");

    return prepareHosted(opts);
  }

  const tasks = await Promise.all(
    [
      v.relay && planRelay(io, opts),
      targets.length && planChibistack(io, opts),
    ].filter(Boolean),
  );

  if (deploy) {
    await io.checks(commit);

    const [heads, manifest] = await Promise.all([
      refs(io, ["main"]),
      io.command("git", "show", commit + ":apps/desktop/package.json"),
    ]);

    requireValue(
      heads.main === commit && parseResponse(manifest).version === version,
      "Expected exact main release version",
    );
  }

  const done = await Promise.allSettled(tasks.map((start) => start()));
  const errors = done.filter((r) => r.status === "rejected");

  if (errors.length)
    throw new Error(errors.map((r) => r.reason.message).join("\n"));

  return { commit, version, verified: done.flatMap((r) => r.value) };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  hostedRelease(process.argv.slice(2)).then(
    (result) => console.log(JSON.stringify(result)),
    (error) => {
      console.error(error.message);
      process.exitCode = 1;
    },
  );
}
