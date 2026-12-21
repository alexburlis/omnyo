import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import { devNull } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { checkoutRemoteIdentity } from "@omnyo/host-daemon-contract";
import {
  checkoutClaim,
  cloneProject,
  inspectCheckout,
} from "../../src/command-handlers/project.js";
import { runGit } from "../../src/workspace/git.js";

const execute = promisify(execFile);

process.env.NODE_ENV = "test";

async function fixture(scratch: string, reopened: boolean) {
  assert(path.isAbsolute(scratch));

  const root = await fs.realpath(scratch);

  const remoteUrl = path.join(root, "remote.git");
  const source = path.join(root, "source");
  const original = path.join(root, "interrupted");
  const target = path.join(root, "sibling");
  const pending = path.join(root, "pending");
  const trace = path.join(root, "trace");

  const scope = {
    projectId: "project",
    ownerUserId: "owner",
    generation: "first",
    expectedRemote: checkoutRemoteIdentity(remoteUrl)!,
  };

  const command = {
    ...scope,
    type: "project.inspect_checkout" as const,
    path: target,
  };

  const operationId = "clone-fixture";

  const claim = {
    ...scope,
    type: "project.checkout_claim" as const,
    action: "reserve" as const,
    path: target,
    operationId,
  };

  const env = {
    GIT_CONFIG_GLOBAL: devNull,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
  };

  const git = (cwd: string, ...args: string[]) =>
    runGit(args, { cwd, env, timeoutMs: 20_000 });

  const proof = async () => {
    const hash = createHash("sha256");

    for (const name of ["config", "HEAD"])
      hash.update(await fs.readFile(path.join(original, ".git", name)));

    return hash.digest("hex");
  };

  if (reopened) {
    const stale = await inspectCheckout({ ...command, path: pending }, root);
    assert(stale.state === "blocked" && stale.reason === "unknown_writer");

    const ready = await inspectCheckout(
      { ...command, generation: "reopened" },
      root,
    );

    assert(ready.state === "ready" && ready.receipt === operationId);

    const consume = {
      ...claim,
      action: "consume" as const,
      generation: "reopened",
      fingerprint: ready.fingerprint,
    };

    assert((await checkoutClaim(consume, root)).ok);
    assert(!(await checkoutClaim(consume, root)).ok);

    return;
  }

  await fs.mkdir(source);
  await git(source, "init", "-b", "main");
  await fs.writeFile(
    path.join(source, ".gitattributes"),
    "* -text\nfixture text eol=crlf\n",
  );
  await fs.writeFile(path.join(source, "raw"), "raw\n");
  await fs.writeFile(path.join(source, "fixture"), "unchanged\n");
  await git(source, "add", ".");
  await git(
    source,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.test",
    "commit",
    "-m",
    "fixture",
  );
  await git(root, "clone", "--bare", source, remoteUrl);
  await git(root, "init", original);
  await git(original, "remote", "add", "origin", remoteUrl);
  await fs.writeFile(
    path.join(original, ".git", "HEAD"),
    "ref: refs/heads/.invalid\n",
  );
  const before = await proof();
  const link = path.join(root, "redirect");
  await fs.symlink(
    original,
    link,
    process.platform === "win32" ? "junction" : "dir",
  );

  const redirected = await inspectCheckout({ ...command, path: link }, root);
  assert(redirected.state === "blocked" && redirected.reason === "unsafe_path");

  for (let retry = 0; retry < 2; retry++) {
    const result = await inspectCheckout({ ...command, path: original }, root);
    assert(result.state === "blocked" && result.reason === "incomplete");

    const blocked = await checkoutClaim(
      { ...claim, path: original, fingerprint: "0".repeat(64) },
      root,
    );

    assert(!blocked.ok);
  }

  const empty = await inspectCheckout(command, root);
  assert(empty.state === "missing");
  const reservation = { ...claim, fingerprint: empty.fingerprint };
  assert((await checkoutClaim(reservation, root)).ok);

  if (process.platform === "win32") {
    const alias = path.join(root, "SIBLING");
    const same = await inspectCheckout({ ...command, path: alias }, root);
    assert(same.state === "running" && same.operationId === operationId);
    assert(
      !(
        await checkoutClaim(
          { ...reservation, path: alias, operationId: "other" },
          root,
        )
      ).ok,
    );
  }

  const clone = {
    dataDir: root,
    projectSlug: "fixture",
    targetPath: target,
    remoteUrl,
    operationId,
    env: { ...env, GIT_TRACE2_EVENT: trace },
    checkout: { ...scope, fingerprint: empty.fingerprint },
  };

  await cloneProject(clone);
  await assert.rejects(cloneProject(clone));
  const next = await inspectCheckout({ ...command, path: pending }, root);
  assert(next.state === "missing");
  assert(
    (
      await checkoutClaim(
        {
          ...claim,
          path: pending,
          operationId: "abandoned",
          fingerprint: next.fingerprint,
        },
        root,
      )
    ).ok,
  );
  await fs.writeFile(path.join(root, "before.sha256"), before);
}

const scratch = process.argv[2];

assert(scratch);

if (process.argv[3]) {
  await fixture(scratch, process.argv[3] === "reopened");
} else {
  assert(path.isAbsolute(scratch));

  const root = await fs.realpath(
    await fs.mkdtemp(path.join(scratch, "checkout-")),
  );

  try {
    for (const mode of ["writer", "reopened"]) {
      await execute(
        process.execPath,
        [...process.execArgv, fileURLToPath(import.meta.url), root, mode],
        { timeout: 60_000 },
      );
    }

    const before = await fs.readFile(path.join(root, "before.sha256"), "utf8");
    const target = path.join(root, "sibling");
    const original = path.join(root, "interrupted");
    const trace = path.join(root, "trace");

    const command = {
      type: "project.inspect_checkout" as const,
      projectId: "project",
      ownerUserId: "owner",
      generation: "verified",
      path: target,
      expectedRemote: checkoutRemoteIdentity(path.join(root, "remote.git"))!,
    };

    const hash = createHash("sha256");

    for (const name of ["config", "HEAD"])
      hash.update(await fs.readFile(path.join(original, ".git", name)));
    const ready = await inspectCheckout(command, root);
    assert(
      ready.state === "ready" && !ready.receipt && ready.branch === "main",
    );

    const processes = (await fs.readFile(trace, "utf8"))
      .split("\n")
      .filter(
        (line) =>
          line.includes('"event":"cmd_name"') &&
          line.includes('"name":"clone"'),
      ).length;

    assert.equal(processes, 1);
    assert.equal(hash.digest("hex"), before);
    assert.deepEqual(await fs.readdir(original), [".git"]);
    const file = path.join(target, "fixture");
    const raw = path.join(target, "raw");
    const index = path.join(target, ".git", "index");
    const bytes = await fs.readFile(index);

    const status = await runGit(
      ["--no-optional-locks", "status", "--porcelain"],
      {
        cwd: target,
        env: {
          GIT_CONFIG_GLOBAL: devNull,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_TERMINAL_PROMPT: "0",
        },
        timeoutMs: 20000,
      },
    );

    assert.equal(status.stdout, "");
    assert.equal(ready.unstaged, 0);
    assert.equal(await fs.readFile(file, "utf8"), "unchanged\r\n");
    assert.equal(await fs.readFile(raw, "utf8"), "raw\n");
    await fs.writeFile(file, "unchanged\n");
    const normalized = await inspectCheckout(command, root);
    assert(
      normalized.state === "ready" &&
        normalized.unstaged === 0 &&
        normalized.fingerprint !== ready.fingerprint,
    );
    await fs.writeFile(file, "edited\r\n");
    await fs.writeFile(raw, "raw\r\n");
    const edited = await inspectCheckout(command, root);
    assert(edited.state === "ready" && edited.unstaged === 2);
    assert.equal(await fs.readFile(file, "utf8"), "edited\r\n");
    assert.equal(await fs.readFile(raw, "utf8"), "raw\r\n");
    assert.deepEqual(await fs.readFile(index), bytes);
    console.info(
      JSON.stringify({
        platform: process.platform,
        ownerExitedBeforeReopen: true,
        originalRetries: 2,
        originalCloneProcesses: 0,
        originalStatus: "incomplete",
        matchingStatus: ready.state,
        crlfClean: ready.unstaged === 0,
        rawFingerprintChanged: normalized.fingerprint !== ready.fingerprint,
        unstagedAfterTextAndRawEdits: edited.unstaged,
        indexUnchanged: true,
        originalHash: before,
        cloneProcesses: processes,
        branch: ready.branch,
        commit: ready.head,
        junctionBlocked: process.platform === "win32",
        caseAliasBlocked: process.platform === "win32",
        receiptConsumedOnce: true,
        staleWriter: "unknown",
      }),
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }

  await assert.rejects(fs.stat(root), { code: "ENOENT" });
  console.info("fixture-removed");
}
