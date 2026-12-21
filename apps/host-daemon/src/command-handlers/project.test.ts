import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { runGit } from "../workspace/index.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isExpectedCommandDispatchError } from "../command-dispatch-support.js";
import { checkoutRemoteIdentity } from "@omnyo/host-daemon-contract";
import {
  checkoutClaim,
  inspectCheckout,
  cloneProject,
  resolveProjectCloneDefaultPath,
} from "./project.js";

const tempDirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "omnyo-project-clone-"));
  tempDirs.push(dir);

  return dir;
}

async function createRemoteRepo(root: string): Promise<string> {
  const source = path.join(root, "source");
  const remote = path.join(root, "remote.git");
  await fs.mkdir(source, { recursive: true });
  await runGit(["init"], { cwd: source });
  await fs.writeFile(path.join(source, "README.md"), "hello\n");
  await fs.writeFile(path.join(source, ".gitattributes"), "* -text\n");
  await runGit(["add", "README.md", ".gitattributes"], { cwd: source });
  await runGit(
    [
      "-c",
      "user.name=Omnyo Test",
      "-c",
      "user.email=omnyo@example.test",
      "commit",
      "-m",
      "initial",
    ],
    { cwd: source },
  );
  await runGit(["clone", "--bare", source, remote], { cwd: root });

  return remote;
}

afterEach(async () => {
  await Promise.all(
    tempDirs
      .splice(0)
      .map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

describe("project.clone", () => {
  it("clones a real repository and reports the resolved path and origin", async () => {
    const root = await tempDir();
    const remoteUrl = await createRemoteRepo(root);
    const cloneUrl = pathToFileURL(remoteUrl).href;
    const progress: string[] = [];

    const result = await cloneProject({
      dataDir: path.join(root, "data"),
      projectSlug: "My Project",
      remoteUrl: cloneUrl,
      onProgress: (line) => progress.push(line),
    });

    expect(result).toEqual({
      path: path.join(root, "data", "checkouts", "my-project"),
      gitRemoteUrl: cloneUrl,
    });
    await expect(
      fs.readFile(path.join(result.path, "README.md"), "utf8"),
    ).resolves.toBe("hello\n");
    expect(progress.join("\n")).toContain("Cloning into");
    expect(progress.join("\n")).toContain("Receiving objects:");
  });

  it("checks out the tip and fetches historical blobs only on demand", async () => {
    const root = await tempDir();
    const remote = await createRemoteRepo(root);
    const source = path.join(root, "source");
    const remoteUrl = "https://example.invalid/repo.git";
    await runGit(["config", "uploadpack.allowFilter", "true"], { cwd: remote });
    await fs.writeFile(path.join(source, "README.md"), "updated");
    await runGit(
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.test",
        "commit",
        "-am",
        "update",
      ],
      { cwd: source },
    );
    await runGit(["push", remote, "HEAD"], { cwd: source });

    const env = {
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: `url.${pathToFileURL(remote).href}.insteadOf`,
      GIT_CONFIG_VALUE_0: remoteUrl,
    };

    const { path: cwd } = await cloneProject({
      dataDir: root,
      projectSlug: "filtered",
      remoteUrl,
      env,
    });

    expect(await fs.readFile(path.join(cwd, "README.md"), "utf8")).toBe(
      "updated",
    );

    const missing = await runGit(
      ["rev-list", "--objects", "--all", "--missing=print"],
      { cwd },
    );

    expect(missing.stdout).toMatch(/^\?/mu);
    await expect(
      inspectCheckout(
        {
          type: "project.inspect_checkout",
          path: await fs.realpath(cwd),
          expectedRemote: remoteUrl,
          generation: "filtered",
          ownerUserId: "owner",
          projectId: "project",
        },
        root,
      ),
    ).resolves.toMatchObject({
      state: "ready",
      staged: 0,
      unstaged: 0,
      untracked: 0,
    });
    expect(
      (
        await runGit(["rev-list", "--objects", "--all", "--missing=print"], {
          cwd,
        })
      ).stdout,
    ).toBe(missing.stdout);
    expect(
      (await runGit(["show", "HEAD~1:README.md"], { cwd, env })).stdout.trim(),
    ).toBe("hello");
  });

  it("refuses a non-empty target with a structured error", async () => {
    const root = await tempDir();
    const targetPath = path.join(root, "target");
    await fs.mkdir(targetPath);
    await fs.writeFile(path.join(targetPath, "keep.txt"), "keep");

    const error = await cloneProject({
      dataDir: path.join(root, "data"),
      projectSlug: "project",
      remoteUrl: path.join(root, "remote.git"),
      targetPath,
    }).catch((caught) => caught);

    expect(isExpectedCommandDispatchError(error)).toBe(true);
    expect(error).toMatchObject({ code: "target_not_empty" });
  });

  it("keeps a clone grant and its basic authorization value out of progress and errors", async () => {
    const root = await tempDir();
    const token = "synthetic-clone-grant";
    const encoded = Buffer.from(`x-access-token:${token}`).toString("base64");
    const progress: string[] = [];

    const error = await cloneProject({
      dataDir: path.join(root, "data"),
      projectSlug: "project",
      remoteUrl: path.join(root, token, encoded + ".git"),
      env: { GH_TOKEN: token },
      onProgress: (line) => progress.push(line),
    }).catch((caught: unknown) => caught);

    expect(error).toMatchObject({
      code: "git_command_failed",
      message: expect.stringContaining("[REDACTED]"),
    });
    expect(progress.join(" ")).toContain("[REDACTED]");

    for (const secret of [token, encoded]) {
      expect(progress.join(" ")).not.toContain(secret);
      expect(String(error)).not.toContain(secret);
    }
  });

  it("preserves git stderr in a structured clone failure", async () => {
    const root = await tempDir();
    const missingRemote = path.join(root, "missing.git");

    const error = await cloneProject({
      dataDir: path.join(root, "data"),
      projectSlug: "project",
      remoteUrl: missingRemote,
    }).catch((caught) => caught);

    expect(isExpectedCommandDispatchError(error)).toBe(true);
    expect(error).toMatchObject({ code: "git_command_failed" });
    expect(error.message).toContain(
      process.platform === "win32"
        ? `fatal: '${missingRemote}' does not appear to be a git repository`
        : `fatal: repository '${missingRemote}' does not exist`,
    );
  });

  it("derives the checkout convention without touching the filesystem", async () => {
    const root = await tempDir();
    const dataDir = path.join(root, "data");
    expect(resolveProjectCloneDefaultPath(dataDir, " Project / Name ")).toBe(
      path.join(dataDir, "checkouts", "project-name"),
    );
    await expect(fs.stat(dataDir)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects remote URLs starting with a dash to prevent git option injection", async () => {
    const root = await tempDir();

    const error = await cloneProject({
      dataDir: path.join(root, "data"),
      projectSlug: "project",
      remoteUrl: "--upload-pack=touch /tmp/pwned",
    }).catch((caught) => caught);

    expect(isExpectedCommandDispatchError(error)).toBe(true);
    expect(error).toMatchObject({ code: "invalid_remote_url" });
  });
});

async function recoveryFixture() {
  const root = await fs.realpath(await tempDir());
  const remoteUrl = await createRemoteRepo(root);
  const targetPath = path.join(root, "target");

  const scope = {
    projectId: "proj_fixture",
    ownerUserId: "user_fixture",
    generation: "first",
    expectedRemote: checkoutRemoteIdentity(remoteUrl)!,
  };

  const request = {
    ...scope,
    path: targetPath,
    type: "project.inspect_checkout" as const,
  };

  const inspect = () => inspectCheckout(request, root);

  const clone = {
    dataDir: root,
    targetPath,
    remoteUrl,
    projectSlug: "fixture",
    operationId: "project-clone-fixture",
  };

  return { root, remoteUrl, targetPath, request, inspect, clone, scope };
}

describe("checkout recovery", () => {
  it("reports a timeout without starting a stream once the deadline expires", async () => {
    const { targetPath, clone, inspect } = await recoveryFixture();
    await cloneProject(clone);
    const controller = new AbortController();
    const open = fs.open.bind(fs);
    const handles: Array<Awaited<ReturnType<typeof fs.open>>> = [];

    const clock = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValueOnce(controller.signal);

    const files = vi.spyOn(fs, "open").mockImplementation(async (...args) => {
      const file = await open(...args);

      if (typeof args[0] === "string" && path.dirname(args[0]) === targetPath) {
        handles.push(file);
        const stat = file.stat.bind(file);
        vi.spyOn(file, "stat").mockImplementationOnce(async () => {
          const info = await stat({ bigint: true });
          controller.abort();

          return info;
        });
        vi.spyOn(file, "createReadStream");
      }

      return file;
    });

    try {
      await expect(inspect()).resolves.toMatchObject({
        state: "blocked",
        reason: "timeout",
      });
      expect(controller.signal.aborted).toBe(true);
      await vi.waitFor(() => {
        expect(handles.map((file) => file.fd)).toEqual([-1, -1]);
      });

      for (const file of handles) {
        expect(file.createReadStream).not.toHaveBeenCalled();
      }
    } finally {
      files.mockRestore();
      clock.mockRestore();
    }
  });

  it("counts normalized CRLF text as clean while binding raw bytes and preserving binary edits", async () => {
    const {
      root,
      remoteUrl,
      targetPath: cwd,
      inspect,
      clone,
    } = await recoveryFixture();

    const source = path.join(root, "source");
    const text = "a".repeat(65535) + "\nnext\n";
    const crlf = text.replaceAll("\n", "\r\n");
    const data = Buffer.from([0, 10, 255]);
    await fs.writeFile(
      path.join(source, ".gitattributes"),
      "* -text\nREADME.md text eol=crlf\nauto.txt text=auto eol=crlf\nbinary.dat text=auto\n",
    );
    await fs.writeFile(path.join(source, "README.md"), text);
    await fs.writeFile(path.join(source, "auto.txt"), "auto\n");
    await fs.writeFile(path.join(source, "binary.dat"), data);
    await fs.writeFile(path.join(source, "raw"), "raw\n");
    await runGit(["add", "."], { cwd: source });
    await runGit(
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.test",
        "commit",
        "-m",
        "line endings",
      ],
      { cwd: source },
    );
    await runGit(["push", remoteUrl, "HEAD"], { cwd: source });
    await cloneProject(clone);
    const file = path.join(cwd, "README.md");

    const gitStatus = async () =>
      (await runGit(["--no-optional-locks", "status", "--porcelain"], { cwd }))
        .stdout;

    expect(await gitStatus()).toBe("");
    expect(await fs.readFile(file, "utf8")).toBe(crlf);
    expect(await fs.readFile(path.join(cwd, "auto.txt"), "utf8")).toBe(
      "auto\r\n",
    );
    const index = path.join(cwd, ".git", "index");
    const before = await fs.readFile(index);
    const clean = await inspect();
    expect(clean).toMatchObject({
      state: "ready",
      staged: 0,
      unstaged: 0,
      untracked: 0,
    });

    if (clean.state !== "ready") throw new Error("Missing clean checkout");
    expect(await fs.readFile(file, "utf8")).toBe(crlf);
    await fs.writeFile(file, text);
    const normalized = await inspect();
    expect(normalized).toMatchObject({ state: "ready", unstaged: 0 });
    expect(normalized).not.toMatchObject({ fingerprint: clean.fingerprint });
    await fs.writeFile(file, crlf.replace("next", "edit"));
    await fs.writeFile(path.join(cwd, "raw"), "raw\r\n");
    const binary = Buffer.from([0, 13, 10, 255]);
    await fs.writeFile(path.join(cwd, "binary.dat"), binary);
    expect((await gitStatus()).trimEnd().split("\n")).toHaveLength(3);
    expect(await inspect()).toMatchObject({
      state: "ready",
      staged: 0,
      unstaged: 3,
    });
    expect(await fs.readFile(file, "utf8")).toBe(crlf.replace("next", "edit"));
    expect(await fs.readFile(path.join(cwd, "binary.dat"))).toEqual(binary);
    expect(await fs.readFile(path.join(cwd, "raw"), "utf8")).toBe("raw\r\n");
    expect(await fs.readFile(index)).toEqual(before);
  }, 30000);

  it("bounds attribute checks by paths across more than 100,000 output fields", async () => {
    const { root, remoteUrl, clone, inspect } = await recoveryFixture();
    const { execFileSync } = await import("node:child_process");

    const git = (args: string[], input?: string) =>
      execFileSync("git", args, {
        cwd: remoteUrl,
        input,
        encoding: "utf8",
        timeout: 10000,
      }).trim();

    const oid = git(["rev-parse", "HEAD:README.md"]);
    const paths = Array.from({ length: 12167 }, (_, i) => "file-" + i);

    const tree = git(
      ["mktree", "-z"],
      paths.map((name) => "100644 blob " + oid + "\t" + name + "\0").join(""),
    );

    const commit = git([
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.test",
      "commit-tree",
      tree,
      "-p",
      "HEAD",
      "-m",
      "many paths",
    ]);

    git(["update-ref", "HEAD", commit]);
    await cloneProject(clone);
    expect(await inspect()).toMatchObject({
      state: "ready",
      unstaged: 0,
      staged: 0,
      untracked: 0,
    });
    const info = path.join(root, "target", ".git", "info");
    await fs.mkdir(info, { recursive: true });
    await fs.writeFile(
      path.join(info, "attributes"),
      "file-9999 filter=required\n",
    );
    expect(await inspect()).toMatchObject({
      state: "blocked",
      reason: "unsupported_layout",
    });
  }, 60000);

  it("only offers a real missing or empty target and refuses redirects, hidden entries and nested roots", async () => {
    const { root, request, targetPath, inspect } = await recoveryFixture();
    await expect(inspect()).resolves.toMatchObject({ state: "missing" });
    await fs.mkdir(targetPath);
    await expect(inspect()).resolves.toMatchObject({ state: "empty" });
    await fs.writeFile(path.join(targetPath, ".hidden"), "keep");
    await expect(inspect()).resolves.toMatchObject({
      state: "blocked",
      reason: "occupied",
    });
    const link = path.join(root, "link");
    await fs.symlink(
      targetPath,
      link,
      process.platform === "win32" ? "junction" : "dir",
    );

    for (const candidate of [link, path.join(link, "missing")]) {
      await expect(
        inspectCheckout({ ...request, path: candidate }, root),
      ).resolves.toMatchObject({ state: "blocked", reason: "unsafe_path" });
    }

    await expect(
      inspectCheckout(
        { ...request, path: path.join(root, "source", "nested") },
        root,
      ),
    ).resolves.toMatchObject({ state: "blocked" });
    await expect(
      inspectCheckout({ ...request, path: "relative" }, root),
    ).resolves.toMatchObject({ state: "blocked", reason: "invalid_path" });
  });

  it("distinguishes a template directory above the destination from an interrupted repository", async () => {
    const { root, inspect } = await recoveryFixture();
    const git = path.join(root, ".git");
    await fs.mkdir(path.join(git, "hooks"), { recursive: true });
    await expect(inspect()).resolves.toMatchObject({ state: "missing" });
    await fs.writeFile(path.join(git, "HEAD"), "ref: refs/heads/.invalid\n");
    await expect(inspect()).resolves.toMatchObject({
      state: "blocked",
      reason: "unsafe_path",
    });
  });

  it("recognizes the metadata-only interrupted checkout and never initializes its index", async () => {
    const { remoteUrl, targetPath, inspect } = await recoveryFixture();
    await runGit(["init", targetPath], { cwd: path.dirname(targetPath) });
    await runGit(["remote", "add", "origin", remoteUrl], { cwd: targetPath });
    const head = path.join(targetPath, ".git", "HEAD");
    await fs.writeFile(head, "ref: refs/heads/.invalid\n");
    await expect(inspect()).resolves.toMatchObject({
      state: "blocked",
      reason: "incomplete",
    });
    await expect(fs.readFile(head, "utf8")).resolves.toBe(
      "ref: refs/heads/.invalid\n",
    );
    await expect(
      fs.stat(path.join(targetPath, ".git", "index")),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("binds dirty files, index, input identity and origin without writes or helper invocations", async () => {
    const { clone, root, targetPath, inspect, request } =
      await recoveryFixture();

    await cloneProject(clone);
    const cwd = targetPath;
    const file = path.join(cwd, "README.md");
    const git = path.join(cwd, ".git");
    await fs.writeFile(file, "staged");
    await runGit(["add", "README.md"], { cwd });
    await fs.writeFile(file, "again!");
    await fs.writeFile(path.join(cwd, "notes"), "local");
    await fs.mkdir(path.join(git, "info"), { recursive: true });
    await fs.writeFile(path.join(git, "info", "exclude"), "generated\n");
    await fs.writeFile(path.join(cwd, "generated"), "ignored");
    const marker = path.join(root, "marker");
    await runGit(["config", "core.fsmonitor", `touch "${marker}"`], { cwd });

    const snapshot = async () =>
      Promise.all(
        [
          "index",
          "refs/heads/" +
            (
              await runGit(["branch", "--show-current"], {
                cwd,
                env: {
                  GIT_CONFIG_COUNT: "1",
                  GIT_CONFIG_KEY_0: "core.fsmonitor",
                  GIT_CONFIG_VALUE_0: "false",
                },
              })
            ).stdout.trim(),
          "HEAD",
          "config",
        ].map((name) => fs.readFile(path.join(git, name))),
      );

    const before = await snapshot();

    const inspected = await inspectCheckout(
      {
        ...request,
        inputs: [
          { path: "README.md", entryKind: "file", sizeBytes: 6 },
          { path: "notes", entryKind: "file", sha256: "0".repeat(64) },
          { path: "../source", entryKind: "directory" },
          { path: "missing", entryKind: "file" },
        ],
      },
      root,
    );

    expect(inspected).toMatchObject({
      state: "ready",
      staged: 1,
      unstaged: 1,
      untracked: 1,
      inputs: [true, false, false, false],
    });
    expect(await snapshot()).toEqual(before);
    await expect(fs.stat(marker)).rejects.toMatchObject({ code: "ENOENT" });
    await fs.writeFile(file, "other!");

    if (inspected.state !== "ready") throw new Error("Missing inspection");
    expect(await inspect()).not.toMatchObject({
      fingerprint: inspected.fingerprint,
    });
    await expect(
      inspectCheckout(
        { ...request, expectedRemote: "github:other/repo" },
        root,
      ),
    ).resolves.toMatchObject({ state: "blocked", reason: "wrong_remote" });
  });

  it.each([
    "removed",
    "assume-unchanged",
    "skip-worktree",
    "lock",
    "empty-index",
    "missing-object",
    "redirect",
    "duplicate-origin",
    "alternate",
    "filter",
    "detached",
  ])("fails closed on %s", async (fault) => {
    const {
      clone,
      targetPath: cwd,
      inspect,
      remoteUrl,
    } = await recoveryFixture();

    await cloneProject(clone);
    const git = path.join(cwd, ".git");

    switch (fault) {
      case "lock":
        await fs.writeFile(path.join(git, "index.lock"), "");
        break;
      case "empty-index":
        await runGit(["read-tree", "--empty"], { cwd });
        break;
      case "missing-object": {
        const hash = (
          await runGit(["rev-parse", "HEAD:README.md"], { cwd })
        ).stdout.trim();

        await fs.unlink(
          path.join(git, "objects", hash.slice(0, 2), hash.slice(2)),
        );
        break;
      }

      case "redirect":
        await runGit(
          ["config", "url.https://other.invalid/.insteadOf", remoteUrl],
          { cwd },
        );
        break;
      case "duplicate-origin":
        await runGit(["config", "--add", "remote.origin.url", remoteUrl], {
          cwd,
        });
        break;
      case "alternate":
        await fs.writeFile(
          path.join(git, "objects", "info", "alternates"),
          path.join(remoteUrl, "objects") + "\n",
        );
        break;
      case "filter":
        await fs.writeFile(
          path.join(cwd, ".gitattributes"),
          "README.md filter=external\n",
        );
        break;
      case "detached":
        await runGit(["checkout", "--detach"], { cwd });
        break;
      default:
        if (fault !== "removed")
          await runGit(["update-index", "--" + fault, "README.md"], { cwd });
        await fs.unlink(path.join(cwd, "README.md"));
    }

    await expect(inspect()).resolves.toMatchObject({ state: "blocked" });
  });

  it("admits one writer and consumes only the verified managed result once", async () => {
    const { root, request, clone, inspect, scope } = await recoveryFixture();
    const initial = await inspect();

    if (initial.state !== "missing") throw new Error("Expected missing target");

    const claim = {
      ...request,
      type: "project.checkout_claim" as const,
      action: "reserve" as const,
      fingerprint: initial.fingerprint,
      operationId: clone.operationId,
    };

    const contenders = [
      claim,
      { ...claim, operationId: "project-clone-2", projectId: "competing" },
    ];

    const results = await Promise.all(
      contenders.map((candidate) => checkoutClaim(candidate, root)),
    );

    expect(results.filter((result) => result.ok)).toHaveLength(1);
    const winner = contenders[results.findIndex((result) => result.ok)]!;
    await expect(
      inspectCheckout(
        { ...request, projectId: winner.projectId, generation: "reopened" },
        root,
      ),
    ).resolves.toMatchObject({
      state: "running",
      operationId: winner.operationId,
    });
    await expect(
      inspectCheckout({ ...request, ownerUserId: "other" }, root),
    ).resolves.toMatchObject({ state: "blocked", reason: "conflict" });

    const managed = {
      ...clone,
      operationId: winner.operationId,
      checkout: {
        ...scope,
        projectId: winner.projectId,
        fingerprint: initial.fingerprint,
      },
    };

    await cloneProject(managed);
    await expect(cloneProject(managed)).rejects.toThrow();

    const result = await inspectCheckout(
      { ...request, projectId: winner.projectId, generation: "reopened" },
      root,
    );

    expect(result).toMatchObject({
      state: "ready",
      receipt: winner.operationId,
    });

    if (result.state !== "ready") throw new Error("Expected verified checkout");

    const consume = {
      ...winner,
      action: "consume" as const,
      generation: "reopened",
      fingerprint: result.fingerprint,
    };

    await expect(
      checkoutClaim({ ...consume, ownerUserId: "other" }, root),
    ).resolves.toEqual({ ok: false });
    await expect(checkoutClaim(consume, root)).resolves.toEqual({ ok: true });
    await expect(checkoutClaim(consume, root)).resolves.toEqual({ ok: false });
    expect(
      await inspectCheckout({ ...request, projectId: winner.projectId }, root),
    ).not.toHaveProperty("receipt");
  });

  it("does not launch Git after a directory substitution", async () => {
    const { root, request, clone, inspect, scope, targetPath } =
      await recoveryFixture();

    await fs.mkdir(targetPath);
    const before = await inspect();

    if (before.state !== "empty") throw new Error("Expected empty target");
    const fingerprint = before.fingerprint;

    const claim = {
      ...request,
      type: "project.checkout_claim" as const,
      action: "reserve" as const,
      fingerprint,
      operationId: clone.operationId,
    };

    await expect(checkoutClaim(claim, root)).resolves.toEqual({ ok: true });
    await fs.rename(targetPath, path.join(root, "original"));
    await fs.mkdir(targetPath);
    await expect(
      cloneProject({ ...clone, checkout: { ...scope, fingerprint } }),
    ).rejects.toThrow();
    expect(await fs.readdir(targetPath)).toEqual([]);
  });
});

it("accepts a committed empty tree but withholds ownership after an edit or directory replacement", async () => {
  const { root, scope, request, clone, inspect, targetPath } =
    await recoveryFixture();

  const cwd = path.join(root, "source");
  await runGit(["rm", "-q", "README.md", ".gitattributes"], { cwd });
  await runGit(
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.test",
      "commit",
      "-m",
      "empty tree",
    ],
    { cwd },
  );
  await runGit(["push", clone.remoteUrl, "HEAD"], { cwd });
  const initial = await inspect();

  if (initial.state !== "missing") throw new Error("Missing initial proof");
  const fingerprint = initial.fingerprint;

  const claim = {
    ...request,
    type: "project.checkout_claim" as const,
    operationId: clone.operationId,
    fingerprint,
    action: "reserve" as const,
  };

  expect(await checkoutClaim(claim, root)).toEqual({ ok: true });
  await cloneProject({ ...clone, checkout: { ...scope, fingerprint } });
  const receipt = await inspect();

  if (receipt.state !== "ready") throw new Error("Missing empty commit proof");
  expect(receipt.receipt).toBe(clone.operationId);
  await fs.writeFile(path.join(targetPath, "new"), "local");
  expect(await inspect()).toMatchObject({ state: "ready", untracked: 1 });
  await expect(
    checkoutClaim(
      { ...claim, action: "consume", fingerprint: receipt.fingerprint },
      root,
    ),
  ).resolves.toEqual({ ok: false });
  await fs.rename(targetPath, path.join(root, "saved"));
  await runGit(["clone", clone.remoteUrl, targetPath], { cwd: root });
  const replacement = await inspect();

  expect(replacement).toMatchObject({ state: "ready", head: receipt.head });
  expect(replacement).not.toHaveProperty("receipt");
});

it("keeps an uncertain claim after Git exits if the terminal write fails", async () => {
  const { DatabaseSync } = await import("node:sqlite");

  const { root, request, clone, inspect, scope, targetPath } =
    await recoveryFixture();

  const initial = await inspect();

  if (initial.state !== "missing") throw new Error("Missing fixture");
  const { fingerprint } = initial;

  const reserve = {
    ...request,
    type: "project.checkout_claim" as const,
    action: "reserve" as const,
    fingerprint,
    operationId: clone.operationId,
  };

  expect(await checkoutClaim(reserve, root)).toEqual({ ok: true });

  const db = new DatabaseSync(
    path.join(root, "checkout-operations-v1", "operations.sqlite"),
  );

  try {
    db.exec(
      "CREATE TRIGGER fail_terminal BEFORE INSERT ON operations WHEN NEW.phase='completed' BEGIN SELECT RAISE(ABORT, 'fixture'); END",
    );
    await expect(
      cloneProject({ ...clone, checkout: { ...scope, fingerprint } }),
    ).rejects.toThrow();
    expect(db.prepare("SELECT phase FROM operations").get()).toMatchObject({
      phase: "running",
    });
    expect(await fs.readFile(path.join(targetPath, "README.md"), "utf8")).toBe(
      "hello\n",
    );

    for (let i = 0; i < 2; i++) {
      expect(await inspect()).toMatchObject({
        state: "blocked",
        reason: "unknown_writer",
      });
      expect(
        await checkoutClaim({ ...reserve, action: "release" }, root),
      ).toEqual({ ok: false });
      expect(
        await checkoutClaim({ ...reserve, operationId: "retry" }, root),
      ).toEqual({ ok: false });
    }
  } finally {
    db.close();
  }
});

it("rejoins only the matching live writer and keeps an overdue writer fenced", async () => {
  const { beginCheckout, finishCheckout } =
    await import("./checkout-claims.js");

  const { root, request, clone, scope, targetPath, inspect } =
    await recoveryFixture();

  const owner = {
    ...scope,
    path: targetPath,
    operationId: clone.operationId,
    fingerprint: "0".repeat(64),
  };

  expect(await beginCheckout(root, owner, true)).toBe(true);
  expect(await inspect()).toMatchObject({
    state: "running",
    operationId: owner.operationId,
  });
  expect(
    await inspectCheckout({ ...request, joinOperationId: "wrong" }, root),
  ).toMatchObject({ state: "blocked", reason: "conflict" });

  const joined = inspectCheckout(
    { ...request, joinOperationId: owner.operationId },
    root,
  );

  await new Promise((resolve) => setTimeout(resolve, 30));
  await finishCheckout(root, owner, { phase: "failed" });
  expect(await joined).toMatchObject({ state: "missing" });
  const overdue = { ...owner, operationId: "overdue" };
  expect(await beginCheckout(root, overdue, true)).toBe(true);
  const { DatabaseSync } = await import("node:sqlite");

  const db = new DatabaseSync(
    path.join(root, "checkout-operations-v1", "operations.sqlite"),
  );

  try {
    db.exec("UPDATE operations SET time=0 WHERE phase='running'");
  } finally {
    db.close();
  }

  expect(await inspect()).toMatchObject({
    state: "blocked",
    reason: "unknown_writer",
  });
  expect(await beginCheckout(root, owner, true)).toBe(false);
  await finishCheckout(root, overdue, { phase: "unknown" });
  expect(await beginCheckout(root, owner, true)).toBe(false);
});
