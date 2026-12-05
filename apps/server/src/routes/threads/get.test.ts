import { expect, it, vi } from "vitest";
import { Hono } from "hono";
import {
  createConnection,
  createProject,
  createThread,
  migrate,
  noopNotifier,
  upsertHost,
} from "@omnyo/db";
import { NotificationHub } from "../../ws/hub.js";
import type { Thread } from "@omnyo/domain";
import {
  LOCAL_OWNER_USER_ID,
  setRequestPrincipal,
} from "../../request-context.js";
import { setAuthenticatedCallerSurface } from "../../caller-surface.js";
import { registerThreadGetRoute } from "./get.js";

it.each([
  { userId: LOCAL_OWNER_USER_ID, role: "owner", callerSurface: "app" },
  { userId: "admin-user", role: "admin", callerSurface: "app" },
  { userId: "admin-user", role: "admin", callerSurface: "agent" },
  { userId: "member-user", role: "member", callerSurface: "cli" },
] as const)(
  "forwards $role $callerSurface context through public thread GET",
  async ({ userId, role, callerSurface }) => {
    const db = createConnection(":memory:");
    migrate(db);

    try {
      const host = upsertHost(db, noopNotifier, { name: "Fixture host" });

      const { project } = createProject(db, noopNotifier, {
        name: "Fixture",
        source: { type: "local_path", hostId: host.id, path: "/fixture" },
      });

      const thread = createThread(db, noopNotifier, {
        projectId: project.id,
        environmentId: null,
        providerId: "codex",
        ownerUserId: userId,
      });

      const readThreadBootstrap = vi.fn(
        async (thread: Thread, _signal?: AbortSignal) => [
          {
            pluginId: "card",
            method: "read",
            outcome: {
              ok: true as const,
              result: {
                threadId: thread.id,
                headline: "Current stored outcome",
              },
            },
          },
        ],
      );

      const app = new Hono();
      const api = new Hono();
      api.use("*", async (context, next) => {
        setRequestPrincipal(context, {
          userId,
          role,
        });

        setAuthenticatedCallerSurface(context, callerSurface);

        return next();
      });
      registerThreadGetRoute(
        api,
        { db, hub: new NotificationHub() },
        { readThreadBootstrap },
      );
      app.route("/api/v1", api);

      const response = await app.request(
        `/api/v1/threads/${thread.id}?include=experimental_pluginData`,
      );

      expect(response.status).toBe(200);
      expect((await response.json()).experimental_pluginData).toEqual([
        {
          pluginId: "card",
          method: "read",
          outcome: {
            ok: true,
            result: { threadId: thread.id, headline: "Current stored outcome" },
          },
        },
      ]);
      expect(readThreadBootstrap).toHaveBeenCalledExactlyOnceWith(
        thread,
        expect.any(AbortSignal),
        { experimental_callerUser: { userId, role }, callerSurface },
      );
      readThreadBootstrap.mockClear();
      expect(
        (
          await app.request(
            "/api/v1/threads/missing?include=experimental_pluginData",
          )
        ).status,
      ).toBe(404);
      expect((await app.request(`/api/v1/threads/${thread.id}`)).status).toBe(
        200,
      );
      expect(readThreadBootstrap).not.toHaveBeenCalled();

      const controller = new AbortController();
      let invocationSignal: AbortSignal | undefined;
      readThreadBootstrap.mockImplementationOnce((_thread, signal) => {
        invocationSignal = signal;

        if (!signal)
          throw new Error("Bootstrap request must carry cancellation");

        return new Promise((resolve) => {
          signal.addEventListener("abort", () => resolve([]), { once: true });
        });
      });

      const pending = app.request(
        `/api/v1/threads/${thread.id}?include=experimental_pluginData`,
        { signal: controller.signal },
      );

      await vi.waitFor(() =>
        expect(invocationSignal).toBeInstanceOf(AbortSignal),
      );
      expect((await app.request(`/api/v1/threads/${thread.id}`)).status).toBe(
        200,
      );
      controller.abort();
      expect(invocationSignal?.aborted).toBe(true);
      expect((await pending).status).toBe(200);
    } finally {
      db.$client.close();
    }
  },
);
