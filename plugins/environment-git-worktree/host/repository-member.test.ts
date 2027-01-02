import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { CowWorkspaceEngine } from "omnyo-environment-provider-host/cow-workspace";
import { runGit } from "omnyo-environment-provider-host/git";
import type { RepositoryRequest } from "@omnyo/plugin-sdk/environment-provider";
import { repositoryOperation } from "./repository-member.js";

describe("coordinated repository checkout ownership", () => {
  let root: string, api: string, client: string, docs: string;

  const git = async (cwd: string, ...args: string[]) =>
    (await runGit(args, { cwd })).stdout.trim();

  const op = (input: RepositoryRequest) =>
    repositoryOperation(input, root, new AbortController().signal);

  const draft = (source: string, adopt = false) => ({
    id: randomUUID(),
    label: path.basename(source),
    source,
    branch: adopt ? "main" : "feature",
    base: "main",
    remote: "local",
    ownership: adopt ? ("adopt" as const) : ("create" as const),
  });

  async function init(name: string) {
    const source = path.join(root, name);
    await fs.mkdir(source, { recursive: true });
    await git(source, "init", "-b", "main");
    await fs.writeFile(path.join(source, "same.txt"), name);
    await git(source, "add", "same.txt");
    await git(
      source,
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-m",
      "Setup",
    );

    return source;
  }

  beforeEach(async () => {
    root = await fs.realpath(
      await fs.mkdtemp(path.join(tmpdir(), "repository-members-")),
    );
    [api, client, docs] = (await Promise.all(
      ["API", "Client", "Docs"].map(init),
    )) as [string, string, string];
  });
  afterEach(async () => fs.rm(root, { recursive: true, force: true }));

  async function plan() {
    const preview = await op({
      kind: "preview",
      members: [draft(api), draft(client), draft(docs, true)],
    });

    if (preview.kind !== "preview") throw new Error(JSON.stringify(preview));

    return preview.members;
  }

  it("only looks for an existing prepared image on enabled, newly created members", async () => {
    const [a, c, d] = await plan();

    if (!a || !c || !d) throw new Error("Missing member");

    const engine = new CowWorkspaceEngine({
      cowRoot: path.join(root, "store"),
    });

    const lookup = vi
      .spyOn(engine, "findCompatibleBase")
      .mockResolvedValue(null);

    const status = vi
      .spyOn(engine, "status")
      .mockRejectedValue(new Error("Member attempted image preparation"));

    for (const member of [a, c, d]) {
      const result = await repositoryOperation(
        { kind: "prepare", member },
        root,
        new AbortController().signal,
        { cowEngine: engine, cowImageWorktrees: member !== c },
      );

      expect(result.kind).toBe("ready");
      expect(await git(member.path, "rev-parse", "HEAD")).toBe(member.pin);
    }

    expect(lookup).toHaveBeenCalledTimes(1);
    expect(lookup).toHaveBeenCalledWith(
      expect.objectContaining({
        sourcePath: a.source,
        targetCommit: a.pin,
        requirePreparedBase: true,
      }),
    );
    expect(status).not.toHaveBeenCalled();
  });

  it("retains dirty, borrowed and unproven paths, then retires only an owned clean tree", async () => {
    const [a, c, d] = await plan();

    if (!a || !c || !d) throw new Error("Missing member");
    const ready = await op({ kind: "prepare", member: a });
    const adopted = await op({ kind: "prepare", member: d });

    if (ready.kind !== "ready" || adopted.kind !== "ready")
      throw new Error(JSON.stringify([ready, adopted]));
    await fs.mkdir(c.path, { recursive: true });
    const foreign = await git(client, "worktree", "list", "--porcelain");
    expect((await op({ kind: "prepare", member: c })).kind).toBe("failed");
    expect(await git(client, "worktree", "list", "--porcelain")).toBe(foreign);
    expect((await op({ kind: "prepare", member: a })).kind).toBe("failed");
    expect(await fs.readFile(path.join(a.path, "same.txt"), "utf8")).toBe(
      "API",
    );
    expect(await fs.readFile(path.join(d.path, "same.txt"), "utf8")).toBe(
      "Docs",
    );

    const remove = {
      kind: "remove" as const,
      receipt: ready.receipt,
      member: a,
      expectedHead: a.pin,
    };

    expect((await op({ ...remove, receipt: "0".repeat(64) })).kind).toBe(
      "uncertain",
    );
    expect(
      (await op({ ...remove, member: d, receipt: adopted.receipt })).kind,
    ).toBe("uncertain");
    await fs.writeFile(path.join(a.path, "mine"), "edited");
    expect((await op(remove)).kind).toBe("failed");
    expect(await fs.readFile(path.join(a.path, "mine"), "utf8")).toBe("edited");
    await fs.unlink(path.join(a.path, "mine"));
    expect((await op(remove)).kind).toBe("removed");
    expect(await git(api, "rev-parse", "feature")).toBe(a.pin);
    expect(await git(docs, "rev-parse", "HEAD")).toBe(d.pin);
  });
  it("retains the worktree when the reviewed remote changes", async () => {
    await git(api, "remote", "add", "origin", client);

    const result = await op({
      kind: "preview",
      members: [
        { ...draft(api), remote: "origin", base: "HEAD" },
        draft(docs, true),
      ],
    });

    if (result.kind !== "preview") throw new Error(JSON.stringify(result));
    const a = result.members[0]!;
    const created = await op({ kind: "prepare", member: a });

    if (created.kind !== "ready") throw new Error(JSON.stringify(created));
    const before = await git(api, "worktree", "list", "--porcelain");
    await git(api, "remote", "set-url", "origin", docs);
    expect(
      (
        await op({
          kind: "remove",
          member: a,
          receipt: created.receipt,
          expectedHead: a.pin,
        })
      ).kind,
    ).toBe("uncertain");
    expect(await git(api, "worktree", "list", "--porcelain")).toBe(before);
    expect(await fs.readFile(path.join(a.path, "same.txt"), "utf8")).toBe(
      "API",
    );
  });
  it("refuses aliases, nested repos, a moved base and another branch holder without resetting anything", async () => {
    const alias = path.join(root, "link");
    await fs.symlink(api, alias, "dir");
    expect(
      (await op({ kind: "preview", members: [draft(client), draft(alias)] }))
        .kind,
    ).toBe("failed");
    const nested = await init("API/nested");
    expect(
      (await op({ kind: "preview", members: [draft(api), draft(nested)] }))
        .kind,
    ).toBe("failed");
    const [a, c] = await plan();

    if (!a || !c) throw new Error("Missing member");
    await git(
      api,
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "--allow-empty",
      "-m",
      "Advance",
    );
    expect((await op({ kind: "prepare", member: a })).kind).toBe("failed");
    const holder = path.join(root, "foreign");
    await git(client, "worktree", "add", "-b", "feature", holder, "main");
    const before = await git(client, "worktree", "list", "--porcelain");
    expect((await op({ kind: "prepare", member: c })).kind).toBe("failed");
    expect(await git(client, "worktree", "list", "--porcelain")).toBe(before);
    expect(await fs.readFile(path.join(holder, "same.txt"), "utf8")).toBe(
      "Client",
    );
  });
});
