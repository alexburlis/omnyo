import { createHash } from "node:crypto";
import {
  deriveLocalSessionCookieValue,
  LOCAL_AUTH_COOKIE_NAME,
} from "@omnyo/config/local-auth";
import { PERSONAL_PROJECT_ID } from "@omnyo/domain";
import { getProjectAttachment } from "@omnyo/db";
import {
  connectLan,
  requestLanFile,
  type LanEndpoint,
} from "@omnyo/process-utils/lan-route";
import { expect, it } from "vitest";
import {
  seedEnvironment,
  seedHostSession,
  seedPrimaryHost,
  seedThread,
} from "../helpers/seed.js";
import { withTestHarness } from "../helpers/test-app.js";
import {
  reportQueuedCommandSuccess,
  waitForQueuedCommand,
} from "../helpers/commands.js";
import { registerLanListener } from "../../src/services/machines/lan-listener.js";

it.runIf(process.platform === "darwin")(
  "binds a private LAN upload to one session and verifies the staging pull through the coordinator",
  async () => {
    await withTestHarness(async (h) => {
      const { host, session } = seedHostSession(h.deps, { id: "host-test" });
      seedPrimaryHost(h.deps, host.id);
      const projectId = PERSONAL_PROJECT_ID;

      const env = seedEnvironment(h.deps, {
        hostId: host.id,
        projectId,
        environmentProviderId: "personal-workspace",
      });

      const thread = seedThread(h.deps, {
        environmentId: env.id,
        projectId,
        status: "idle",
      });

      const close = registerLanListener(h.deps, h.rawApp.fetch, {
        loopbackOnly: true,
      });

      const body = "private LAN fixture";

      const send = (fields: Record<string, string | number>, owner = true) =>
        h.app.request(
          "/api/v1/projects/" + projectId + "/managed-attachments",
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              ...(owner
                ? {
                    cookie:
                      LOCAL_AUTH_COOKIE_NAME +
                      "=" +
                      deriveLocalSessionCookieValue(h.localAuthToken),
                  }
                : {}),
            },
            body: JSON.stringify({
              threadId: thread.id,
              hostId: host.id,
              ...fields,
            }),
          },
        );

      const begin = {
        action: "begin",
        name: "file.txt",
        sizeBytes: body.length,
        sha256: createHash("sha256").update(body).digest("hex"),
      };

      try {
        expect((await send(begin, false)).status).toBe(403);
        expect((await send(begin)).status).toBe(409);
        h.deps.hub.recordManagedFileSupport(session.id);
        const started = await send(begin);
        expect(started.status).toBe(200);

        const data = (await started.json()) as {
          id: string;
          path: string;
          grant: string;
          endpoint: LanEndpoint;
        };

        const route = "/internal/managed-files/" + data.id;
        const headers = { "x-omnyo-file-grant": data.grant };
        const lan = await connectLan(data.endpoint);

        try {
          expect(
            (await h.rawApp.request(route, { method: "HEAD", headers })).status,
          ).toBe(403);
          expect(
            (await requestLanFile(lan, route, { method: "GET", headers }))
              .status,
          ).toBe(403);
          expect(
            (
              await requestLanFile(lan, route, { method: "HEAD", headers })
            ).headers.get("x-omnyo-offset"),
          ).toBe("0");

          const put = await requestLanFile(lan, route, {
            method: "PUT",
            body,
            headers: { ...headers, "content-length": String(body.length) },
          });

          expect(put.status).toBe(201);
          expect(
            getProjectAttachment(h.db, projectId, data.path)?.readyAt,
          ).toBeTypeOf("number");
          expect(
            (await requestLanFile(lan, route, { method: "DELETE", headers }))
              .status,
          ).toBe(403);
        } finally {
          lan.agent.destroy();
        }

        const resumed = await send({ ...begin, resume: data.path });
        expect(await resumed.json()).toEqual({ ready: true, path: data.path });
        expect(
          (await send({ ...begin, name: "changed.txt", resume: data.path }))
            .status,
        ).toBe(409);
        const stage = send({ action: "stage", path: data.path });

        const queued = await waitForQueuedCommand(
          h,
          (q) => q.command.type === "host.stage_managed_file",
          5000,
        );

        if (queued.command.type !== "host.stage_managed_file")
          throw new Error("Missing file command");
        const worker = await connectLan(queued.command.endpoint);

        try {
          const get = await requestLanFile(worker, route, {
            method: "GET",
            headers: { "x-omnyo-file-grant": queued.command.grant },
          });

          expect(get.status).toBe(200);
          expect(await get.text()).toBe(body);
        } finally {
          worker.agent.destroy();
        }

        await reportQueuedCommandSuccess(h, queued, {
          path: "/test/execution-copy",
        });
        const staged = await stage;
        expect(staged.status).toBe(200);
        expect(await staged.json()).toMatchObject({
          name: "file.txt",
          type: "localFile",
          path: data.path,
          sizeBytes: body.length,
        });
      } finally {
        await close();
      }
    });
  },
  20000,
);
