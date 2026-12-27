import { mergeHostAndProviderEnvironment } from "../hosts/host-environment.js";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, rm, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MachineGitProvider } from "./git-credentials.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  resolveBrokerGitHubToken,
  resolveGitCredentials,
  machineGitHealth,
  githubRepositoryIdentity,
} from "./git-credentials.js";

const exec = promisify(execFile);

const ownerScope = {
  principalKey: "local-owner",
  repo: "octocat/private",
};

it("derives an exact GitHub repository without treating credentials or another host as identity", async () => {
  for (const remote of [
    "git@github.com:Example/Repo.git",
    "ssh://git@github.com/Example/Repo.git",
    "https://github.com/Example/Repo.git",
  ])
    expect(githubRepositoryIdentity(remote)).toBe("example/repo");

  for (const remote of [
    null,
    "https://gitlab.com/example/repo",
    "https://fixture@github.com/example/repo",
    "https://github.com/example/repo?token=fixture",
    "git@github.com:example/repo/extra",
    "https://github.com/example",
    "https://github.com/other/../example/repo",
    "https://github.com/example/%72epo",
    "https://github.com:443/example/repo",
    "https://@github.com/example/repo",
    "https://github.com/example/repo#",
    "https://github.com/example/repo\n",
  ])
    expect(githubRepositoryIdentity(remote)).toBeNull();
});

const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const dispose of cleanup.splice(0)) await dispose();
});

function app(): MachineGitProvider {
  return {
    status: vi.fn(async () => ({
      connected: true,
      repositories: [ownerScope.repo],
    })),
    issueReadToken: vi.fn(async () => "test-private-token"),
  };
}

async function gitEnv() {
  const home = await mkdtemp(join(tmpdir(), "omnyo-git-env-"));
  cleanup.push(() => rm(home, { recursive: true, force: true }));
  const entries = await resolveGitCredentials(ownerScope, app());

  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    HOME: home,
    GIT_AUTHOR_NAME: "fixture",
    GIT_COMMITTER_NAME: "fixture",
    GIT_AUTHOR_EMAIL: "fixture@example.com",
    GIT_COMMITTER_EMAIL: "fixture@example.com",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: join(home, "gitconfig"),
    GIT_TERMINAL_PROMPT: "0",
  };

  for (const entry of entries) {
    if (typeof entry.value !== "string") throw new Error("Unresolved entry");
    env[entry.name] = entry.value;
  }

  return { home, env };
}

function fill(
  env: NodeJS.ProcessEnv,
  input: string,
): Promise<{ code: number | null; stdout: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", ["credential", "fill"], { env });
    let stdout = "";
    child.stdout.on("data", (value: Buffer) => {
      stdout += value.toString();
    });
    child.stderr.resume();
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout }));
    child.stdin.end(input);
  });
}

describe("machine Git environment", () => {
  it("does not mint for an unknown repository, missing connection or non-owner", async () => {
    const provider = app();

    for (const scope of [
      undefined,
      { ...ownerScope, repo: "" },
      { ...ownerScope, repo: "health" },
      { ...ownerScope, repo: "octocat/private;bad" },
      { ...ownerScope, principalKey: "member-a" },
      { ...ownerScope, principalKey: "company-bot" },
    ])
      expect(await resolveGitCredentials(scope, provider)).toEqual([]);
    expect(provider.issueReadToken).not.toHaveBeenCalled();
    expect(await resolveGitCredentials(ownerScope, undefined)).toEqual([]);
  });

  it("never caches or reuses a grant after revocation and keeps failures out of status", async () => {
    const provider = app();
    expect(await machineGitHealth(provider, ownerScope.repo)).toMatchObject({
      status: "ready",
    });
    expect(await machineGitHealth(provider, "octocat/other")).toMatchObject({
      status: "not configured",
    });
    expect(provider.issueReadToken).not.toHaveBeenCalled();
    const entries = await resolveGitCredentials(ownerScope, provider);
    expect(provider.issueReadToken).toHaveBeenCalledWith(ownerScope.repo);
    expect(entries.filter((entry) => entry.name === "GH_TOKEN")).toHaveLength(
      1,
    );
    expect(
      JSON.stringify(entries.filter((entry) => entry.name !== "GH_TOKEN")),
    ).not.toContain("test-private-token");
    const error = new Error("private-token-in-stderr");
    vi.mocked(provider.issueReadToken).mockRejectedValue(error);
    vi.mocked(provider.status).mockRejectedValue(error);
    expect(await resolveGitCredentials(ownerScope, provider)).toEqual([]);
    const health = await machineGitHealth(provider);
    expect(health.status).toBe("not configured");
    expect(JSON.stringify(health)).not.toContain(error.message);

    for (const value of ["", "invalid value", "token\nextra", "token\0"]) {
      vi.mocked(provider.issueReadToken).mockResolvedValue(value);
      expect(await resolveGitCredentials(ownerScope, provider)).toEqual([]);
    }
  });

  it("lets agent-provider contributions override host credentials", async () => {
    const host = await resolveGitCredentials(ownerScope, app());

    const provider = [
      {
        name: "GH_TOKEN",
        value: "provider-token",
        source: { plugin: "provider" },
        reason: "Override",
      },
    ];

    const merged = mergeHostAndProviderEnvironment(host, provider);
    expect(merged.filter((entry) => entry.name === "GH_TOKEN")).toEqual(
      provider,
    );
    expect(merged).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "GIT_CONFIG_COUNT" }),
      ]),
    );
  });

  it("expands GH_TOKEN when Git invokes the helper, and only for github.com HTTPS", async () => {
    const { env } = await gitEnv();
    env.GH_TOKEN = "rotated-token";

    const result = await fill(
      env,
      "protocol=https\nhost=github.com\npath=Octocat/Private.git\n\n",
    );

    expect(result.code).toBe(0);
    expect(result.stdout).toContain(
      "username=x-access-token\npassword=rotated-token\n",
    );

    for (const input of [
      "protocol=https\nhost=github.com.attacker.example\n\n",
      "protocol=https\nhost=github.com\n\n",
      "protocol=https\nhost=github.com\npath=octocat/other.git\n\n",
      "protocol=https\nhost=github.com\npath=someone/private\n\n",
      "protocol=https\nhost=github.com\npath=octocat/private/extra\n\n",
      "protocol=http\nhost=github.com\npath=Octocat/Private.git\n\n",
    ]) {
      const rejected = await fill(env, input);
      expect(rejected.code).not.toBe(0);
      expect(rejected.stdout).not.toContain("rotated-token");
    }
  });

  it("keeps local credential helpers for other hosts and replaces them only for github.com HTTPS", async () => {
    const { env, home } = await gitEnv();
    const config = join(home, "gitconfig");
    const log = join(home, "helpers.log");

    for (const [key, name] of [
      ["credential.https://gitlab.example.helper", "local-gitlab"],
      ["credential.https://github.com.helper", "local-github"],
      ["credential.helper", "local-default"],
    ] as const) {
      await exec("git", [
        "config",
        "--file",
        config,
        "--add",
        key,
        `!f() { test "$1" = get || exit 0; echo ${name} >> "${log}"; printf 'username=${name}\\npassword=synthetic\\n'; }; f`,
      ]);
    }

    for (const [host, username] of [
      ["gitlab.example", "local-gitlab"],
      ["bitbucket.example", "local-default"],
    ]) {
      const result = await fill(env, `protocol=https\nhost=${host}\n\n`);
      expect(result.code).toBe(0);
      expect(result.stdout).toContain(`username=${username}\n`);
    }

    await writeFile(log, "");

    const github = await fill(
      env,
      "protocol=https\nhost=github.com\npath=Octocat/Private.git\n\n",
    );

    expect(github.code).toBe(0);
    expect(github.stdout).toContain(
      "username=x-access-token\npassword=test-private-token\n",
    );
    expect(await readFile(log, "utf8")).toBe("");
  });

  it("clones a local bare repo through a fake HTTPS helper that requests Git credentials", async () => {
    const { env, home } = await gitEnv();
    const source = join(home, "source");
    const bare = join(home, "private.git");
    const helpers = join(home, "helpers");
    await mkdir(helpers);
    await exec("git", ["init", source], { env });
    await writeFile(join(source, "gate.txt"), "private clone succeeded");
    await exec("git", ["add", "."], { cwd: source, env });
    await exec("git", ["commit", "-m", "seed"], { cwd: source, env });
    await exec("git", ["clone", "--bare", source, bare], { env });

    const helper = `#!/usr/bin/env node
const assert = require("node:assert");
const { execFileSync, spawnSync } = require("node:child_process");
const { readSync, writeSync } = require("node:fs");
assert.strictEqual(process.argv[3], "https://github.com/octocat/private.git");
const auth = execFileSync("git", ["credential", "fill"], { input: "protocol=https\\nhost=github.com\\npath=octocat/private.git\\n\\n", encoding: "utf8" });
assert.ok(auth.includes("username=x-access-token\\n"));
assert.ok(auth.includes("password=" + process.env.GH_TOKEN + "\\n"));
function readLine() {
  const byte = Buffer.alloc(1);
  let line = "";
  for (;;) {
    let count = 0;
    try {
      count = readSync(0, byte, 0, 1, null);
    } catch (error) {
      if (error.code !== "EOF") throw error;
    }
    if (count === 0) return line === "" ? null : line;
    if (byte[0] === 10) return line;
    line += String.fromCharCode(byte[0]);
  }
}
for (let line = readLine(); line !== null; line = readLine()) {
  if (line.trim() === "capabilities") {
    writeSync(1, "connect\\n\\n");
  } else if (line.startsWith("connect ")) {
    writeSync(1, "\\n");
    const result = spawnSync("git", ["upload-pack", process.env.FAKE_BARE], { stdio: "inherit" });
    process.exit(result.status ?? 1);
  }
}
`;

    await writeFile(join(helpers, "git-remote-https"), helper, { mode: 0o755 });
    const target = join(home, "cloned");
    await exec("git", ["clone", "git@github.com:octocat/private.git", target], {
      env: { ...env, GIT_EXEC_PATH: helpers, FAKE_BARE: bare },
    });
    expect(await readFile(join(target, "gate.txt"), "utf8")).toBe(
      "private clone succeeded",
    );
  });

  it("rewrites both SSH forms without storing any Git configuration", async () => {
    const { env, home } = await gitEnv();
    await exec("git", ["init", home], { env });

    for (const remote of [
      "git@github.com:octocat/private.git",
      "ssh://git@github.com/octocat/private.git",
    ]) {
      const result = await exec("git", ["ls-remote", "--get-url", remote], {
        env,
        cwd: home,
      });

      expect(result.stdout.trim()).toBe(
        "https://github.com/octocat/private.git",
      );
    }

    const result = await exec("git", ["config", "--local", "--list"], {
      env,
      cwd: home,
    });

    expect(result.stdout).not.toContain("credential");
    expect(result.stdout).not.toContain("test-private-token");
  });

  it("issues scoped broker tokens and fails closed on disallowed operations or principals", async () => {
    const issueScopedToken = vi.fn(async () => ({
      token: "ghs_broker_scoped",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    }));

    const provider: MachineGitProvider = {
      status: vi.fn(async () => ({
        connected: true,
        repositories: ["octocat/private"],
      })),
      issueReadToken: vi.fn(async () => "ghs_read_only"),
      issueScopedToken,
    };

    expect(
      await resolveBrokerGitHubToken(
        {
          principalKey: "local-owner",
          repo: "Octocat/Private",
          operation: "pr-read",
          runId: "run-1",
        },
        provider,
      ),
    ).toMatchObject({
      ok: true,
      token: "ghs_broker_scoped",
      repository: "octocat/private",
      operation: "pr-read",
    });

    expect(
      await resolveBrokerGitHubToken(
        {
          principalKey: "local-owner",
          repo: "octocat/private",
          operation: "merge",
        },
        provider,
      ),
    ).toEqual({ ok: false, reason: "operation_denied" });

    expect(
      await resolveBrokerGitHubToken(
        {
          principalKey: "member-a",
          repo: "octocat/private",
          operation: "clone",
        },
        provider,
      ),
    ).toEqual({ ok: false, reason: "forbidden" });

    expect(
      await resolveBrokerGitHubToken(
        {
          principalKey: "local-owner",
          repo: "octocat/private",
          operation: "clone",
        },
        undefined,
      ),
    ).toEqual({ ok: false, reason: "provider_unavailable" });

    expect(
      await resolveBrokerGitHubToken(
        {
          principalKey: "local-owner",
          repo: "octocat/private",
          operation: "publish",
        },
        {
          status: provider.status,
          issueReadToken: provider.issueReadToken,
        },
      ),
    ).toEqual({ ok: false, reason: "operation_denied" });
  });
});
