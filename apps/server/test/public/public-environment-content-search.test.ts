import {
  createTestSdk,
  requestRaw,
  withTestHarness,
} from "../helpers/test-app.js";
import { registerHostRpcResponder } from "../helpers/host-rpc.js";
import {
  seedEnvironment,
  seedHostSession,
  seedProjectWithSource,
} from "../helpers/seed.js";
import { TUNNEL_PROOF_HEADER } from "@omnyo/tunnel-client";
import { randomUUID } from "node:crypto";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { expect, it } from "vitest";
import { createDeferredPromise } from "@omnyo/test-helpers";
import type {
  HostDaemonOnlineRpcCommand,
  ContentSearchResult,
} from "@omnyo/host-daemon-contract";

const start = {
  kind: "start",
  query: "Row",
  folder: "",
  matchCase: false,
  include: "",
  exclude: "",
} as const;

const cancel = { kind: "cancel" } as const;

const page = { kind: "page", offset: 50 } as const;

type Dispatch = (
  cmd: Extract<HostDaemonOnlineRpcCommand, { type: "host.content_search_v1" }>,
) => Promise<ContentSearchResult>;

async function hostFixture(): Promise<{ dispatch: Dispatch }> {
  const fixture = new URL(
    "../../../host-daemon/test/command/content-search-fixture.ts",
    import.meta.url,
  );

  return import(fixture.href);
}

it("routes SDK calls only to the scoped machine and verifies a hit again in the daemon", async () => {
  const { dispatch } = await hostFixture();
  const left = await mkdtemp(path.join(tmpdir(), "omnyo-search-left-"));
  const right = await mkdtemp(path.join(tmpdir(), "omnyo-search-right-"));

  try {
    await writeFile(path.join(left, "same.ts"), "left");
    await writeFile(path.join(right, "same.ts"), "a\r\n😀Row");
    await withTestHarness(async (h) => {
      const sdk = createTestSdk(h);
      const one = seedHostSession(h.deps, { id: "host-left" });
      const two = seedHostSession(h.deps, { id: "host-right" });

      const { project } = seedProjectWithSource(h.deps, {
        hostId: one.host.id,
        path: left,
      });

      const { id: environmentId } = seedEnvironment(h.deps, {
        hostId: two.host.id,
        projectId: project.id,
        path: right,
      });

      const wire = ({ host, session }: typeof one) => {
        const handler = registerHostRpcResponder(h, {
          hostId: host.id,
          sessionId: session.id,
          handle: async ({ command }) => {
            if (command.type !== "host.content_search_v1")
              throw new Error("Unexpected RPC");

            return { ok: true, result: await dispatch(command) };
          },
        });

        h.hub.recordContentSearchSupport(session.id);

        return handler;
      };

      const a = wire(one),
        b = wire(two);

      const searchId = randomUUID();
      const request = { searchId, operation: start };

      const endpoint =
        "/api/v1/environments/" + environmentId + "/content-search";

      expect(
        (
          await requestRaw(h.app, endpoint, {
            body: { ...request, path: left },
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await requestRaw(h.app, endpoint, {
            body: { ...request, operation: { ...start, folder: "../" } },
          })
        ).status,
      ).toBe(400);
      expect(
        (
          await requestRaw(h.app, endpoint, {
            body: request,
            headers: {
              "x-omnyo-gate-auth": "session",
              "x-omnyo-gate-user-id": "reader",
              "x-omnyo-gate-user-role": "member",
              [TUNNEL_PROOF_HEADER]: h.tunnelProofToken,
            },
          })
        ).status,
      ).toBe(404);
      expect(b.requests).toHaveLength(0);
      const env = { environmentId, searchId };

      const first = await sdk.environments.contentSearch({
        ...env,
        operation: start,
      });

      expect(first).toMatchObject({
        root: right,
        hostId: two.host.id,
        result: {
          kind: "page",
          total: 1,
          matches: [{ path: "same.ts", line: 2, column: 3 }],
        },
      });
      const proj = { projectId: project.id, hostId: one.host.id, searchId };
      expect(
        (await sdk.projects.contentSearch({ ...proj, operation: page })).result
          .kind,
      ).toBe("expired");
      expect(a.requests).toHaveLength(0);
      expect(
        await sdk.projects.contentSearch({ ...proj, operation: start }),
      ).toMatchObject({
        root: left,
        result: { kind: "page", total: 0, reason: "complete" },
      });
      expect(a.requests).toHaveLength(1);
      const open = { ...env, operation: { kind: "open", index: 0 } as const };
      expect((await sdk.environments.contentSearch(open)).result).toMatchObject(
        { kind: "match", match: { line: 2, column: 3 } },
      );
      await writeFile(path.join(right, "same.ts"), "changed");
      expect((await sdk.environments.contentSearch(open)).result.kind).toBe(
        "changed",
      );
      await sdk.environments.contentSearch({ ...env, operation: cancel });
      await sdk.projects.contentSearch({ ...proj, operation: cancel });
    });
  } finally {
    await Promise.all(
      [left, right].map((root) => rm(root, { recursive: true, force: true })),
    );
  }
});

it("never substitutes a file search for an older daemon", async () => {
  await withTestHarness(async (h) => {
    const { host, session } = seedHostSession(h.deps, { id: "old-host" });
    const { project } = seedProjectWithSource(h.deps, { hostId: host.id });

    const old = registerHostRpcResponder(h, {
      hostId: host.id,
      sessionId: session.id,
      handle: () => {
        throw new Error("Unexpected command");
      },
    });

    const result = await createTestSdk(h).projects.contentSearch({
      projectId: project.id,
      hostId: host.id,
      searchId: randomUUID(),
      operation: start,
    });

    expect(result.result.kind).toBe("unsupported");
    expect(old.requests).toHaveLength(0);
  });
});

it("cancels the original worker, drops late results and never forwards them to a replacement", async () => {
  const { dispatch } = await hostFixture();
  const root = await mkdtemp(path.join(tmpdir(), "omnyo-search-delay-"));

  try {
    await writeFile(path.join(root, "same.ts"), "Row\n".repeat(51));
    await withTestHarness(async (h) => {
      const { host, session } = seedHostSession(h.deps, { id: "original" });
      const { project } = seedProjectWithSource(h.deps, { hostId: host.id });

      const { id: environmentId } = seedEnvironment(h.deps, {
        projectId: project.id,
        hostId: host.id,
        path: root,
      });

      const received = createDeferredPromise<ContentSearchResult>();
      const release = createDeferredPromise<void>();

      const bind = registerHostRpcResponder(h, {
        hostId: host.id,
        sessionId: session.id,
        handle: async ({ command }) => {
          if (command.type !== "host.content_search_v1")
            throw new Error("Unexpected RPC");

          const result = await dispatch(command);

          if (command.operation.kind === "page") {
            received.resolve(result);
            await release.promise;
          }

          return { ok: true, result };
        },
      });

      h.hub.recordContentSearchSupport(session.id);
      const sdk = createTestSdk(h);
      const env = { environmentId, searchId: randomUUID() };
      expect(
        (await sdk.environments.contentSearch({ ...env, operation: start }))
          .result,
      ).toMatchObject({ kind: "page", total: 51 });

      const delayed = sdk.environments.contentSearch({
        ...env,
        operation: page,
      });

      expect(await received.promise).toMatchObject({
        kind: "page",
        matches: [{ path: "same.ts", line: 51, column: 1 }],
      });
      expect(
        (await sdk.environments.contentSearch({ ...env, operation: cancel }))
          .result.kind,
      ).toBe("cancelled");
      release.resolve();
      expect((await delayed).result.kind).toBe("cancelled");
      expect(bind.requests.at(-1)?.command).toMatchObject({
        type: "host.content_search_v1",
        operation: cancel,
      });
      const original = bind.requests.at(-1)?.command;

      if (original?.type !== "host.content_search_v1")
        throw new Error("Missing worker cancellation");
      expect(await dispatch({ ...original, operation: page })).toEqual({
        kind: "expired",
      });
      bind.unregister();

      const newer = seedHostSession(h.deps, {
        id: "replacement",
        name: host.name,
      });

      const env2 = seedEnvironment(h.deps, {
        projectId: project.id,
        hostId: newer.host.id,
        path: root,
      });

      const replacement = registerHostRpcResponder(h, {
        hostId: newer.host.id,
        sessionId: newer.session.id,
        handle: () => {
          throw new Error("Unexpected replay");
        },
      });

      h.hub.recordContentSearchSupport(newer.session.id);
      expect(
        (
          await sdk.environments.contentSearch({
            ...env,
            environmentId: env2.id,
            operation: page,
          })
        ).result.kind,
      ).toBe("expired");
      expect(replacement.requests).toHaveLength(0);
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
