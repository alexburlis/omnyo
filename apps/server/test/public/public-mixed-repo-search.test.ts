import { createTestSdk, withTestHarness } from "../helpers/test-app.js";
import { registerHostRpcResponder } from "../helpers/host-rpc.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
} from "../helpers/seed.js";
import { installFakeGitWorktreeProvider } from "../helpers/environment-provider.js";
import { getEnvironmentProvider } from "../../src/services/plugins/plugin-extension-bridge.js";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  realpath,
  rm,
} from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import {
  environmentRepoMembers,
  environments,
  privateEnvironmentPrefix,
} from "@omnyo/db";
import type { RepositoryAction, RepositoryDraft } from "@omnyo/server-contract";
import { eq } from "drizzle-orm";

it("can inspect the same filename in two coordinated checkouts but cannot search an unverified root", async () => {
  const root = await realpath(
    await mkdtemp(path.join(tmpdir(), "omnyo-mixed-search-")),
  );

  const { dispatch } = await import(
    new URL(
      "../../../host-daemon/test/command/content-search-fixture.ts",
      import.meta.url,
    ).href
  );

  const { repositoryOperation } = await import(
    new URL(
      "../../../../plugins/environment-git-worktree/host/repository-member.ts",
      import.meta.url,
    ).href
  );

  try {
    const members: RepositoryDraft[] = [];

    for (const name of ["API", "Client", "Docs"]) {
      const source = path.join(root, name);
      await mkdir(source);

      const git = (...args: string[]) =>
        promisify(execFile)("git", args, { cwd: source });

      await git("init", "-b", "main");
      await writeFile(
        path.join(source, "same.ts"),
        "\n".repeat(members.length) + "Row " + name,
      );
      await git("add", "same.ts");
      await git(
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "commit",
        "-m",
        "Fixture",
      );
      members.push({
        label: name,
        source,
        remote: "local",
        base: "main",
        branch: name === "Docs" ? "main" : "review",
        ownership: name === "Docs" ? "adopt" : "create",
      });
    }

    await withTestHarness(async (h) => {
      const sdk = createTestSdk(h);
      const { host, session } = seedHostSession(h.deps, { id: "host-mixed" });

      const { project } = seedProjectWithSource(h.deps, {
        hostId: host.id,
        path: members[0]!.source,
      });

      const parent = seedEnvironment(h.deps, {
        hostId: host.id,
        projectId: project.id,
        path: root,
      });

      installFakeGitWorktreeProvider();
      getEnvironmentProvider("git-worktree")!.provider.experimental_repository =
        async ({ hostId, request, signal }) => {
          expect(hostId).toBe(host.id);

          return repositoryOperation(request, root, signal);
        };

      const manage = (request: RepositoryAction) =>
        sdk.environments.repositories({ environmentId: parent.id, request });

      const preview = await manage({ action: "preview", members });

      const reserved = await manage({
        action: "reserve",
        members,
        token: preview.token!,
      });

      const foreign = reserved.members.find(
        (row) => row.label === "Client",
      )!.path;

      await mkdir(foreign, { recursive: true });
      await writeFile(path.join(foreign, "same.ts"), "Foreign");

      for (const m of reserved.members)
        await manage({ action: "prepare", id: m.id, revision: m.revision });
      const report = await manage({ action: "list" });
      expect(report.ready).toBe(false);

      const find = (label: string) =>
        report.members.find((m) => m.label === label)!;

      expect(find("Client").state).toBe("failed");

      const api = find("API"),
        docs = find("Docs");

      expect(api.state).toBe("ready");
      expect(docs.state).toBe("ready");
      let calls = 0;
      registerHostRpcResponder(h, {
        hostId: host.id,
        sessionId: session.id,
        handle: async ({ command }) => {
          if (command.type !== "host.content_search_v1")
            throw Error("Unexpected RPC");
          calls++;

          return { ok: true, result: await dispatch(command) };
        },
      });
      h.hub.recordContentSearchSupport(session.id);

      const lookup = (environmentId: string, searchId: string) =>
        sdk.environments.contentSearch({
          environmentId,
          searchId,
          operation: {
            kind: "start",
            query: "Row",
            folder: "",
            matchCase: false,
            include: "",
            exclude: "",
          },
        });

      for (const [member, line] of [
        [api, 1],
        [docs, 3],
        [api, 1],
      ] as const) {
        const searchId = randomUUID();
        const found = await lookup(member.checkoutId!, searchId);
        expect(found).toMatchObject({
          root: member.path,
          hostId: host.id,
          result: {
            kind: "page",
            total: 1,
            matches: [{ path: "same.ts", line, column: 1 }],
          },
        });
        await sdk.environments.contentSearch({
          environmentId: member.checkoutId!,
          searchId,
          operation: { kind: "cancel" },
        });
      }

      const count = calls;
      await expect(lookup(parent.id, randomUUID())).rejects.toThrow();

      const aggregate = seedProjectWithSource(h.deps, {
        hostId: host.id,
        path: root,
      });

      await expect(
        sdk.projects.contentSearch({
          projectId: aggregate.project.id,
          hostId: host.id,
          searchId: randomUUID(),
          operation: {
            kind: "start",
            query: "Row",
            folder: "",
            matchCase: false,
            include: "",
            exclude: "",
          },
        }),
      ).rejects.toThrow();
      expect(calls).toBe(count);
      h.db
        .update(environmentRepoMembers)
        .set({ state: "uncertain" })
        .where(eq(environmentRepoMembers.id, api.id))
        .run();
      await expect(lookup(api.checkoutId!, randomUUID())).rejects.toThrow();
      expect(calls).toBe(count);
      expect(await readFile(path.join(foreign, "same.ts"), "utf8")).toBe(
        "Foreign",
      );
      expect(await readFile(path.join(docs.path, "same.ts"), "utf8")).toBe(
        "\n\nRow Docs",
      );
    });
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}, 60000);

it("blocks overlapping private storage on both routes, including a change during a search", async () => {
  const root = await realpath(
    await mkdtemp(path.join(tmpdir(), "omnyo-private-search-")),
  );

  const { dispatch } = await import(
    new URL(
      "../../../host-daemon/test/command/content-search-fixture.ts",
      import.meta.url,
    ).href
  );

  try {
    const retained = path.join(root, "retained");
    const sibling = path.join(root, "private-other");
    await mkdir(retained);
    await mkdir(sibling);
    await writeFile(path.join(retained, "content.txt"), "Row restricted");
    await writeFile(path.join(sibling, "content.txt"), "Row authorized");
    await withTestHarness(async (h) => {
      const sdk = createTestSdk(h);
      const { host, session } = seedHostSession(h.deps, { id: "host-private" });

      const { project } = seedProjectWithSource(h.deps, {
        hostId: host.id,
        path: root,
      });

      const scope = { projectId: project.id, hostId: host.id };

      const env = (path: string) =>
        seedEnvironment(h.deps, { ...scope, path }).id;

      const selected = env(root);
      const direct = env(retained);
      const allowed = env(sibling);
      const operations: string[] = [];

      const start = {
        kind: "start",
        query: "Row",
        folder: "",
        matchCase: false,
        include: "",
        exclude: "",
      } as const;

      const lookup = (environmentId: string, searchId = randomUUID()) =>
        sdk.environments.contentSearch({
          environmentId,
          searchId,
          operation: start,
        });

      const pending = randomUUID();
      let protect = false;
      registerHostRpcResponder(h, {
        hostId: host.id,
        sessionId: session.id,
        handle: async ({ command }) => {
          if (command.type !== "host.content_search_v1")
            throw Error("Unexpected RPC");
          operations.push(command.operation.kind);
          const result = await dispatch(command);

          if (protect && command.operation.kind === "start") {
            protect = false;
            h.db
              .insert(environments)
              .values({
                ...scope,
                id: privateEnvironmentPrefix + randomUUID(),
                path: path.join(root, "private"),
                status: "ready",
                resource: { directory: { path: retained } },
                createdAt: 1,
                updatedAt: 1,
              })
              .run();
          }

          return { ok: true, result };
        },
      });
      h.hub.recordContentSearchSupport(session.id);
      expect((await lookup(direct, pending)).result).toMatchObject({
        kind: "page",
        total: 1,
      });
      protect = true;
      await expect(lookup(selected)).rejects.toThrow();
      await expect(
        sdk.projects.contentSearch({
          ...scope,
          searchId: randomUUID(),
          operation: start,
        }),
      ).rejects.toThrow();
      await expect(lookup(direct)).rejects.toThrow();
      await expect(
        lookup(env(path.join(root, "private", "child"))),
      ).rejects.toThrow();

      for (const operation of [
        { kind: "page", offset: 0 },
        { kind: "open", index: 0 },
      ] as const)
        await expect(
          sdk.environments.contentSearch({
            environmentId: direct,
            searchId: pending,
            operation,
          }),
        ).rejects.toThrow();
      expect(operations.filter((k) => k !== "cancel")).toEqual([
        "start",
        "start",
      ]);
      expect(operations.filter((k) => k === "cancel")).toHaveLength(2);
      const permitted = randomUUID();
      expect((await lookup(allowed, permitted)).result).toMatchObject({
        kind: "page",
        total: 1,
        matches: [{ excerpt: "Row authorized" }],
      });
      await sdk.environments.contentSearch({
        environmentId: allowed,
        searchId: permitted,
        operation: { kind: "cancel" },
      });
    });
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});
