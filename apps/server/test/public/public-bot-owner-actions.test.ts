import { seedThreadFixture } from "../helpers/seed.js";
import { threadQuestionInputSchema } from "@omnyo/domain";
import { executeAttentionCommand } from "../../src/services/interactions/thread-attention.js";
import {
  deriveLocalCliAuthToken,
  deriveLocalSessionCookieValue,
  LOCAL_AUTH_COOKIE_NAME,
} from "@omnyo/config/local-auth";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { createApp } from "../../src/server.js";
import { verifyInstalledKnowledge } from "../helpers/bot-knowledge.js";
import { installProjectMemory } from "../helpers/bot-memory.js";
import { activeBotGrantSession } from "../../src/services/system/bot-access.js";
import { LOCAL_OWNER_USER_ID } from "../../src/request-context.js";
import {
  appSettingsValues,
  createConnection,
  listThreadQuestions,
} from "@omnyo/db";
import { botAccessStateSchema } from "@omnyo/server-contract";
import {
  startTestServer,
  withTestHarness,
  type TestAppHarness,
} from "../helpers/test-app.js";

const endpoint = "/api/v1/system/bot-access";

const origin = "https://omnyo.example.test";

const request = { action: "request", tier: "review", device: "My iPhone" };

const admin = { ...request, tier: "admin", device: "My browser" };

const status = { action: "status" };

const start = Date.UTC(2026, 11, 13);

function client(
  h: TestAppHarness,
  type: "web" | "desktop" | "paired" | "direct" | "local" = "web",
) {
  const paired = type === "paired";

  const headers: Record<string, string> = {
    origin,
    "content-type": "application/json",
    "x-omnyo-app-surface":
      paired || type === "direct"
        ? "mobile"
        : type === "local"
          ? "desktop"
          : type,
    ...(type === "direct" || type === "local"
      ? {}
      : {
          "x-omnyo-tunnel-proof": h.tunnelProofToken,
          "x-omnyo-gate-auth": paired ? "machine" : "session",
          "x-omnyo-gate-caller-surface": paired ? "cli" : "app",
          "x-omnyo-gate-user-role": "owner",
          "x-omnyo-gate-user-id": "alice",
          "x-omnyo-gate-app-binding": (paired
            ? "b"
            : type === "desktop"
              ? "c"
              : "a"
          ).repeat(64),
          ...(paired ? { "x-omnyo-gate-machine-id": "phone" } : {}),
        }),
  };

  const cookies = new Map<string, string>();

  async function send(
    command: unknown,
    path = endpoint,
    extra: Record<string, string> = {},
  ) {
    const response = await h.rawApp.request(path, {
      method: "POST",
      headers: {
        ...headers,
        cookie: [...cookies.values()].join("; "),
        ...extra,
      },
      body: JSON.stringify(command),
    });

    for (const cookie of response.headers.getSetCookie()) {
      const pair = cookie.split(";")[0]!;
      cookies.set(pair.split("=")[0]!, pair);
    }

    return response;
  }

  async function act(command: unknown) {
    const res = await send(command);
    expect(res.status).toBe(200);

    return botAccessStateSchema.parse(await res.json());
  }

  return { act, send, headers, cookies };
}

afterEach(() => {
  vi.restoreAllMocks();
});

const decisions: Array<(allowed: boolean) => void> = [];

const dialog = vi.fn(
  (_challenge: unknown, _signal?: AbortSignal) =>
    new Promise<boolean>((resolve) => decisions.push(resolve)),
);

describe("owner-only bot access", () => {
  it("keeps a private question bound to a verified human or its originating native chat", () =>
    withTestHarness(async (h) => {
      const { thread } = seedThreadFixture(h);
      const path = "/api/v1/threads/" + thread.id + "/attention";
      h.db.$client
        .prepare(
          "UPDATE threads SET protection_scope_json=?,protection_digest=? WHERE id=?",
        )
        .run('{"audience":"private"}', "scope", thread.id);
      const owner = client(h);
      await owner.act(admin);
      const native = { kind: "thread" as const, threadId: thread.id };
      const origin = { kind: "native" as const, invokingThreadId: thread.id };

      for (const mode of ["optional", "required"] as const) {
        const question = threadQuestionInputSchema.parse({
          prompt: "Review this",
          mode,
          delegable: false,
        });

        const opened = await executeAttentionCommand(
          h.deps,
          thread.id,
          { action: "open", questions: [question] },
          native,
          origin,
        );

        const { id, revision } = opened.questions[0]!;
        const unverified = client(h);
        expect(
          (await unverified.send({ action: "skip", id, revision }, path))
            .status,
        ).toBe(403);
        const withdraw = { action: "withdraw" as const, id, revision };
        expect(
          (
            await unverified.send(withdraw, path, {
              "x-omnyo-caller-thread-id": thread.id,
            })
          ).status,
        ).toBe(403);
        await expect(
          executeAttentionCommand(h.deps, thread.id, withdraw, native, {
            ...origin,
            invokingThreadId: "sibling",
          }),
        ).rejects.toThrow();

        const result = await executeAttentionCommand(
          h.deps,
          thread.id,
          withdraw,
          native,
          origin,
        );

        expect(result.questions[0]).toMatchObject({
          state: "withdrawn",
          answer: null,
          queuedMessageId: null,
        });
        expect(
          (await owner.send({ action: "skip", id, revision }, path)).status,
        ).toBe(409);
      }

      const opened = await executeAttentionCommand(
        h.deps,
        thread.id,
        {
          action: "open",
          questions: [
            threadQuestionInputSchema.parse({
              prompt: "Choose",
              mode: "optional",
            }),
          ],
        },
        native,
        origin,
      );

      const { id, revision } = opened.questions[0]!;

      const answer = {
        action: "answer",
        id,
        revision,
        answer: { selected: [], freeText: "Investigate privately" },
      };

      expect((await client(h).send(answer, path)).status).toBe(403);
      expect((await owner.send(answer, path)).status).toBe(200);
      expect(
        listThreadQuestions(h.db, thread.id, true).find((q) => q.id === id),
      ).toMatchObject({
        state: "answered",
        answer: { freeText: "Investigate privately" },
        queuedMessageId: null,
      });
    }));
  it("binds Relay web and desktop to their verified sign-ins and consumes a phone request once", () =>
    withTestHarness(async (h) => {
      const a = client(h),
        b = client(h, "paired"),
        desktop = client(h, "desktop");

      vi.spyOn(Date, "now").mockReturnValue(start);
      expect((await a.act(admin)).current?.tier).toBe("admin");
      expect((await desktop.act(admin)).current?.tier).toBe("admin");
      const pending = await b.act(request);
      const id = pending.current!.id;
      expect(pending.status).toBe("pending");
      expect(pending.current?.expiresAt).toBe(start + 300000);
      const confirm = { action: "confirm", id };
      expect((await b.send(confirm)).status).toBe(403);
      expect((await b.send(admin)).status).toBe(403);
      expect((await a.act(status)).requests).toEqual([pending.current]);
      vi.mocked(Date.now).mockReturnValue(start + 299999);
      const both = await Promise.all([a.send(confirm), desktop.send(confirm)]);
      expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
      expect((await b.act(status)).current?.tier).toBe("review");
      expect((await b.send(confirm)).status).toBe(403);
      expect((await a.send(confirm)).status).toBe(409);
      const overview = await desktop.act(status);
      expect(overview.requests).toEqual([]);
      expect(overview.sessions.filter((s) => s.tier === "review")).toHaveLength(
        1,
      );
      expect(overview.sessions.find((s) => s.id === id)?.expiresAt).toBe(
        Date.now() + 604800000,
      );
      expect((await b.send({ action: "revoke", id })).status).toBe(403);
      await desktop.act({ action: "revoke", id });
      expect((await b.act(status)).status).toBe("revoked");
    }));

  it("keeps a grant tied to its original owner session across revocation", () =>
    withTestHarness(async (h) => {
      const first = client(h);
      const second = client(h, "desktop");
      const id = (await first.act(admin)).current!.id;
      const other = (await second.act(admin)).current!.id;
      expect(activeBotGrantSession(h.db, LOCAL_OWNER_USER_ID, id)).toBe(true);
      expect(activeBotGrantSession(h.db, "someone-else", id)).toBe(false);
      await second.act({ action: "revoke", id });
      expect(activeBotGrantSession(h.db, LOCAL_OWNER_USER_ID, id)).toBe(false);
      expect(activeBotGrantSession(h.db, LOCAL_OWNER_USER_ID, other)).toBe(
        true,
      );
    }));

  it("expires exactly at the boundary, supports decline and cancellation and isolates sign-ins", () =>
    withTestHarness(async (h) => {
      const a = client(h),
        b = client(h, "paired");

      const now = vi.spyOn(Date, "now").mockReturnValue(start);
      await a.act(admin);
      const id = (await b.act(request)).current!.id;
      const allow = () => a.send({ action: "confirm", id });
      now.mockReturnValue(start + 300000);
      expect((await allow()).status).toBe(409);
      expect((await b.act(status)).status).toBe("expired");
      const next = (await b.act(request)).current!;
      expect((await b.act({ action: "cancel" })).status).toBe("cancelled");
      expect((await a.send({ action: "confirm", id: next.id })).status).toBe(
        409,
      );
      const declined = (await b.act(request)).current!;
      await a.act({ action: "decline", id: declined.id });
      expect((await b.act(status)).status).toBe("declined");
      expect(
        (await a.send({ action: "confirm", id: declined.id })).status,
      ).toBe(409);
      const fresh = (await b.act(request)).current!;
      await a.act({ action: "confirm", id: fresh.id });
      const old = b.headers["x-omnyo-gate-machine-id"]!;
      b.headers["x-omnyo-gate-machine-id"] = "other";
      expect((await b.act(status)).status).toBe("idle");
      b.headers["x-omnyo-gate-machine-id"] = old;
      expect((await b.act(status)).status).toBe("confirmed");
      a.headers["x-omnyo-gate-app-binding"] = "e".repeat(64);
      expect((await a.act(status)).status).toBe("idle");
      expect((await a.send({ action: "revoke", id: fresh.id })).status).toBe(
        403,
      );
      now.mockReturnValue(fresh.expiresAt + 604800000);
      expect((await b.act(status)).status).toBe("expired");
      expect(
        (
          await h.rawApp.request("/api/v1/system/config", {
            headers: b.headers,
          })
        ).status,
      ).toBe(200);
    }));

  it("asks the native owner for a matching script decision without granting bot administration", () => {
    const opened = vi.fn();

    return withTestHarness(
      {
        botOwnerDialog: async (challenge) => {
          opened(challenge);

          return false;
        },
      },
      async (h) => {
        const actor = client(h, "local");
        await actor.send({ token: h.localAuthToken }, "/_omnyo/auth/local");

        const res = await actor.send(
          { action: "approve", review: "abcd1234".repeat(8), id: "req" },
          "/api/v1/plugins/automations/rpc/automation_approval_decide",
        );

        expect(res.status).toBe(403);
        expect(opened).toHaveBeenCalledWith(
          expect.objectContaining({ scriptAction: "approve", id: "abcd1234" }),
        );
        expect((await actor.act(status)).current).toBeNull();
      },
    );
  });
  it("requires an independent desktop decision after local sign-in and cancels outstanding requests on logout", () =>
    withTestHarness({ botOwnerDialog: dialog }, async (h) => {
      const a = client(h, "local"),
        b = client(h, "direct");

      for (const actor of [a, b])
        expect(
          (await actor.send({ token: h.localAuthToken }, "/_omnyo/auth/local"))
            .status,
        ).toBe(200);
      const pending = await a.act(admin);
      expect(pending.status).toBe("pending");
      expect(dialog).toHaveBeenCalledWith(
        expect.objectContaining({
          id: pending.current!.id,
          device: admin.device,
          installationId: pending.installation,
        }),
        expect.any(AbortSignal),
      );
      expect(
        (await a.send({ action: "confirm", id: pending.current!.id })).status,
      ).toBe(403);
      await a.act({ action: "cancel" });
      expect(dialog.mock.calls[0]?.[1]?.aborted).toBe(true);
      decisions.shift()!(true);
      expect((await a.act(status)).status).toBe("cancelled");
      await a.act(admin);
      decisions.shift()!(true);
      expect((await a.act(status)).current?.tier).toBe("admin");
      expect((await b.send(admin)).status).toBe(403);
      const aborted = (await b.act(request)).current!;
      const cookies = new Map(b.cookies);
      expect((await b.send({}, "/_omnyo/auth/logout")).status).toBe(200);
      expect((await a.send({ action: "confirm", id: aborted.id })).status).toBe(
        409,
      );

      for (const [k, v] of cookies) b.cookies.set(k, v);
      expect((await b.act(status)).status).toBe("cancelled");
      const fresh = (await b.act(request)).current!;
      await a.act({ action: "confirm", id: fresh.id });
      expect((await b.act(status)).current?.tier).toBe("review");
      expect((await b.send({ action: "confirm", id: fresh.id })).status).toBe(
        403,
      );
      const saved = new Map(a.cookies);
      await a.send({}, "/_omnyo/auth/logout");

      for (const [k, v] of saved) a.cookies.set(k, v);
      expect((await a.act(status)).status).toBe("revoked");
      expect((await a.send({ action: "revoke", id: fresh.id })).status).toBe(
        403,
      );
    }));

  it("holds local setup without a native channel, including both real login exchanges and a derived cookie", () =>
    withTestHarness(async (h) => {
      const a = client(h, "local");
      const token = h.localAuthToken;
      const headers = { "x-omnyo-local-token": token };
      expect((await a.send(admin, endpoint, headers)).status).toBe(403);
      const cli = { "x-omnyo-local-token": deriveLocalCliAuthToken(token) };
      expect((await a.send(admin, endpoint, cli)).status).toBe(403);

      const get = await h.rawApp.request(
        "/_omnyo/auth/local?token=" + encodeURIComponent(token),
      );

      expect(get.status).toBe(302);
      const post = await a.send({ token }, "/_omnyo/auth/local");
      expect(post.status).toBe(200);

      for (const pair of [
        get.headers.get("set-cookie")!.split(";")[0]!,
        post.headers.get("set-cookie")!.split(";")[0]!,
        LOCAL_AUTH_COOKIE_NAME + "=" + deriveLocalSessionCookieValue(token),
      ]) {
        const extra = { cookie: pair };
        expect((await a.send(admin, endpoint, extra)).status).toBe(403);
        expect(
          (
            await a.send(
              { action: "confirm", id: crypto.randomUUID() },
              endpoint,
              extra,
            )
          ).status,
        ).toBe(403);
        expect(
          (await h.rawApp.request("/api/v1/system/config", { headers: extra }))
            .status,
        ).toBe(200);
      }

      expect((await a.act(status)).adminRoute).toBeNull();
      expect((await a.act(status)).sessions).toHaveLength(0);
    }));

  it("keeps a challenge on its installation and denies unknown, delegated and non-owner callers", () =>
    withTestHarness(async (h) => {
      const a = client(h),
        b = client(h, "paired");

      await a.act(admin);
      const pending = (await b.act(request)).current!;
      await withTestHarness(async (other) => {
        const elsewhere = client(other);
        await elsewhere.act(admin);
        expect(
          (await elsewhere.send({ action: "confirm", id: pending.id })).status,
        ).toBe(409);
        const phone = client(other, "paired");

        for (const [k, v] of b.cookies) phone.cookies.set(k, v);
        expect((await phone.act(status)).status).toBe("idle");
      });
      const confirm = { action: "confirm", id: pending.id };

      for (const [name, value] of [
        ["origin", "https://other.invalid"],
        ["origin", ""],
        ["authorization", "Bearer machine"],
        ["x-omnyo-gate-auth", "machine"],
        ["x-omnyo-gate-caller-surface", "cli"],
        ["x-omnyo-caller-thread-id", "thread"],
        ["x-omnyo-automation-id", "auto"],
        ["x-omnyo-caller-plugin", "plugin"],
        ["x-omnyo-plugin-caller", "plugin"],
        ["x-omnyo-gate-user-role", "member"],
        ["x-omnyo-app-surface", "unknown"],
        ["x-omnyo-gate-app-binding", ""],
        ["x-omnyo-local-token", h.localAuthToken],
      ] as const) {
        expect(
          (await a.send(confirm, endpoint, { [name]: value })).status,
          name,
        ).toBe(403);
      }

      expect(
        (await a.send({ ...confirm, role: "owner", pluginId: "automations" }))
          .status,
      ).toBe(400);
      expect((await b.act(status)).status).toBe("pending");
      expect((await a.act(status)).sessions).toHaveLength(1);
      expect(
        (
          await a.send(confirm, endpoint, {
            "x-omnyo-gate-user-id": "mismatch",
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await client(h).send(admin, endpoint, {
            "x-omnyo-gate-user-id": "mismatch",
          })
        ).status,
      ).toBe(403);
      expect((await a.act(status)).status).toBe("confirmed");
    }));

  it("reopens only confirmed bindings and cannot revive an approval after revocation", () =>
    withTestHarness(async (h) => {
      const a = client(h),
        b = client(h, "paired"),
        pending = client(h, "desktop");

      await a.act(admin);
      const phone = (await b.act(request)).current!;
      await a.act({ action: "confirm", id: phone.id });
      await pending.act(request);

      async function reopen(revoke: boolean) {
        const db = createConnection(h.db.$client.serialize());

        const server = createApp(
          { ...h.deps, db },
          {
            localAuthToken: h.localAuthToken,
            tunnelProofToken: h.tunnelProofToken,
            botOwnerDialog: null,
          },
        );

        const restart = { ...h, rawApp: server.app };

        const read = async (previous: ReturnType<typeof client>) => {
          const next = client(restart);
          Object.assign(next.headers, previous.headers);

          for (const [k, v] of previous.cookies) next.cookies.set(k, v);

          return next.act(status);
        };

        try {
          expect((await read(a)).status).toBe("confirmed");
          expect((await read(pending)).status).toBe("idle");
          expect((await read(b)).status).toBe(revoke ? "idle" : "confirmed");
        } finally {
          await server.pluginService.stop();
          await server.closeWebSockets();
          db.$client.close();
        }
      }

      await reopen(false);
      await a.act({ action: "revoke", id: phone.id });
      await reopen(true);
    }));

  it("checks a live session at HTTP and RPC effects, with no writes for a rejected edit or a restored draft", () =>
    withTestHarness(async (h) => {
      const fixture = join(h.config.dataDir, "omnyo-plugin-action-probe");
      await mkdir(fixture);
      await writeFile(
        join(fixture, "package.json"),
        JSON.stringify({
          name: "omnyo-plugin-action-probe",
          version: "0.1.0",
          omnyo: {
            name: "Action probe",
            description: "Bot session fixture",
            branding: { icon: "Zap" },
            server: "./server.ts",
          },
        }),
      );
      await writeFile(
        join(fixture, "server.ts"),
        `
      import {defineRpcContract, experimental_getHttpHumanActionContext} from "@omnyo/plugin-sdk";
      import {z} from "zod";
      export default function plugin(api) {
        let edits=0, reviews=0;
        const started=Promise.withResolvers(), resume=Promise.withResolvers();
        api.http.route("POST","/ready", async c=>{await started.promise;return c.json(true)});
        api.http.route("POST","/resume", c=>{resume.resolve();return c.json(true)});
        const contract=defineRpcContract({apply:{input:z.object({edit:z.boolean(),wait:z.boolean().optional()}),output:z.any()}});
        api.rpc.register(contract,{async apply({edit,wait},ctx){
          if(wait && ctx.experimental_humanActionContext){
            started.resolve();
            await resume.promise;
          }
          const session=ctx.experimental_humanActionContext;
          if(edit && session?.ownerAdminInteractive) edits++;
          if(!edit && session?.ownerInteractive) reviews++;
          return {edits,reviews,surface:ctx.callerSurface};
        }});
        api.http.route("POST","/session",c=>c.json({session:experimental_getHttpHumanActionContext(c), hasToken:c.req.header("cookie")?.includes("omnyo_bot_access=")??false}));
      }
    `,
      );
      const plugin = await h.pluginService.installPath(fixture);
      expect(plugin.status, plugin.statusDetail ?? undefined).toBe("running");

      const a = client(h),
        b = client(h, "paired");

      const path = "/api/v1/plugins/action-probe/";

      const invoke = async (
        actor: ReturnType<typeof client>,
        edit: boolean,
        extra: Record<string, string> = {},
      ) => {
        const res = await actor.send(
          {
            edit,
            experimental_humanActionContext: { ownerAdminInteractive: true },
          },
          path + "rpc/apply",
          extra,
        );

        expect(res.status).toBe(200);

        return ((await res.json()) as { result: unknown }).result;
      };

      const http = async () =>
        await (await b.send({}, path + "http/session")).json();

      await a.act(admin);
      const pending = (await b.act(request)).current!;
      expect(await http()).toEqual({ session: null, hasToken: false });
      expect(await invoke(b, true)).toEqual({
        edits: 0,
        reviews: 0,
        surface: "cli",
      });
      await a.act({ action: "confirm", id: pending.id });
      expect(await http()).toMatchObject({
        session: {
          sessionId: pending.id,
          ownerAdminInteractive: false,
          ownerInteractive: true,
        },
        hasToken: false,
      });
      expect(await invoke(b, true)).toEqual({
        edits: 0,
        reviews: 0,
        surface: "cli",
      });
      expect(await invoke(b, false)).toEqual({
        edits: 0,
        reviews: 1,
        surface: "cli",
      });
      expect(
        await invoke(a, true, { "x-omnyo-caller-thread-id": "agent" }),
      ).toEqual({ edits: 0, reviews: 1, surface: "agent" });
      expect(await invoke(a, true)).toEqual({
        edits: 1,
        reviews: 1,
        surface: "app",
      });
      const inFlight = b.send({ edit: false, wait: true }, path + "rpc/apply");
      expect((await a.send({}, path + "http/ready")).status).toBe(200);
      await a.act({ action: "revoke", id: pending.id });
      expect((await a.send({}, path + "http/resume")).status).toBe(200);
      expect(await (await inFlight).json()).toMatchObject({
        result: { edits: 1, reviews: 1 },
      });
      expect(await invoke(b, false)).toEqual({
        edits: 1,
        reviews: 1,
        surface: "cli",
      });
      const next = (await b.act(request)).current!;
      await a.act({ action: "confirm", id: next.id });
      expect(await invoke(b, true)).toEqual({
        edits: 1,
        reviews: 1,
        surface: "cli",
      });

      const sessions = h.db
        .select()
        .from(appSettingsValues)
        .all()
        .filter((r) => r.key.startsWith("botAccess:"));

      expect(sessions).toHaveLength(2);

      for (const row of sessions) {
        expect(row.value).not.toContain(
          b.cookies.get("omnyo_bot_access")!.split("=")[1],
        );
      }

      const local = client(h, "local");
      await local.send({ token: h.localAuthToken }, "/_omnyo/auth/local");
      expect(await invoke(local, true)).toEqual({
        edits: 1,
        reviews: 1,
        surface: "app",
      });
      expect(
        await invoke(local, false, { "x-omnyo-local-token": h.localAuthToken }),
      ).toEqual({ edits: 1, reviews: 1, surface: "cli" });
    }));
});

it("enforces owner tiers on the installed Automations RPC and reloads a personal profile without creating work", async () => {
  const h = await startTestServer();

  try {
    h.pluginService.bindSdk({ baseUrl: h.baseUrl });

    const entry = await h.pluginService.install("builtin:automations", {
      kind: "root",
    });

    expect(entry.status, entry.statusDetail ?? undefined).toBe("running");

    const a = client(h),
      b = client(h, "paired");

    const rpc = (
      actor: ReturnType<typeof client>,
      name: string,
      input: unknown,
    ) => actor.send(input, "/api/v1/plugins/automations/rpc/" + name);

    const approvals = "automation_approvals";
    const path = "/api/v1/plugins/automations/rpc/" + approvals;

    for (const actor of [a, client(h, "desktop")]) {
      const result = await rpc(actor, approvals, {});
      expect(result.status).toBe(200);
      expect(await result.json()).toMatchObject({
        ok: true,
        result: { requests: [] },
      });
      expect((await actor.act(status)).current).toBeNull();
      expect(
        (await rpc(actor, "bot_profiles_list", { projectId: null })).ok,
      ).toBe(false);
    }

    expect((await rpc(b, approvals, {})).status).toBe(403);

    for (const extra of [
      { "x-omnyo-caller-thread-id": "agent" },
      { "x-omnyo-gate-app-binding": "" },
      { "content-type": "text/plain" },
    ] as Record<string, string>[]) {
      expect((await a.send({}, path, extra)).ok).toBe(false);
    }

    await a.act(admin);
    const id = (await b.act(request)).current!.id;
    await a.act({ action: "confirm", id });

    const list = async () => {
      const response = await rpc(a, "bot_profiles_list", { projectId: null });
      const body = await response.json();
      expect(response.status, JSON.stringify(body)).toBe(200);

      return z
        .object({
          result: z.object({
            registration: z.string(),
            ownerKey: z.string(),
            profiles: z.array(
              z.object({
                profileId: z.string(),
                state: z.string(),
                revision: z.number(),
                assignments: z.array(
                  z.object({
                    assignmentId: z.string(),
                    projectId: z.string(),
                    revision: z.number(),
                    generation: z.number(),
                    bindings: z.array(z.object({ sourceId: z.string() })),
                  }),
                ),
              }),
            ),
            jobs: z.array(
              z.object({
                source: z.string(),
                sourceId: z.string(),
                registration: z.string(),
                name: z.string(),
                openPath: z.string(),
              }),
            ),
          }),
        })
        .parse(body).result;
    };

    const before = await list();

    const create = {
      requestId: "reviewed",
      registration: before.registration,
      command: {
        action: "create",
        role: {
          name: "Personal brief",
          role: "Summarize",
          handle: "brief",
          skills: [],
          playbook: "",
        },
        projectId: "proj_personal",
        local: {
          instructions: "",
          providerId: null,
          model: null,
          reasoning: null,
          pinned: false,
          hostId: null,
          ceiling: "interactive",
          backgroundLimit: 0,
        },
        proposalId: null,
      },
    };

    const invoke = (actor: ReturnType<typeof client>, input: unknown) =>
      rpc(actor, "bot_profile_apply", input);

    expect((await invoke(b, create)).ok).toBe(false);
    const response = await invoke(a, create);
    expect(await response.json()).toMatchObject({ result: { ok: true } });
    const profile = (await list()).profiles[0]!;
    expect(profile).toMatchObject({
      state: "draft",
      assignments: [{ projectId: "proj_personal" }],
    });

    const personal = profile.assignments[0]!;

    const target = {
      projectId: personal.projectId,
      assignmentId: personal.assignmentId,
      generation: personal.generation,
    };

    const home = await rpc(a, "bot_home_inspect", target);
    expect(await home.json()).toMatchObject({
      result: {
        target,
        project: expect.any(String),
        name: "Personal brief",
        hold: expect.stringMatching(/Enable/),
        homeId: null,
        requests: [],
      },
    });
    expect((await rpc(client(h), "bot_home_inspect", target)).ok).toBe(false);
    const resourceId = await installProjectMemory(h);
    await verifyInstalledKnowledge(h, target, a.send, client(h).send);

    const key = {
      projectId: personal.projectId,
      operationId: "read-preference",
      revision: 1,
    };

    const scope = {
      workspaceId: before.ownerKey,
      profileId: profile.profileId,
      assignmentId: personal.assignmentId,
      generation: personal.generation,
      assignmentRevision: personal.revision,
      audience: "private",
      hostId: "coordinator",
      operation: "memory.read",
      resourceId,
      accountId: "workspace",
      organizationId: key.projectId,
      purpose: "Check review preferences",
      unattended: false,
      rule: null,
    };

    const accessDraft = { ...key, scope, required: true };

    const access = async (name: string, input: unknown) => {
      const response = await rpc(a, "bot_access_" + name, input);
      const body = await response.json();
      expect(response.status, JSON.stringify(body)).toBe(200);

      return z.object({ result: z.unknown() }).parse(body).result;
    };

    expect((await rpc(b, "bot_access_save", accessDraft)).ok).toBe(false);

    for (const override of [
      { workspaceId: "different" },
      { generation: 2 },
      { assignmentRevision: 9 },
    ]) {
      expect(
        (
          await rpc(a, "bot_access_save", {
            ...accessDraft,
            scope: { ...scope, ...override },
          })
        ).ok,
      ).toBe(false);
    }

    const selected = {
      projectId: key.projectId,
      assignmentId: personal.assignmentId,
    };

    expect(await access("memories", selected)).toEqual([
      { id: resourceId, name: "review-checks" },
    ]);
    expect(await access("save", accessDraft)).toEqual(key);
    expect(await access("list", selected)).toMatchObject({
      requests: [accessDraft],
    });

    const review = async () => {
      const result = await access("review", key);
      expect(result).toMatchObject({ status: "review", grant: null });

      return z
        .object({ connection: z.object({ reviewId: z.string() }) })
        .parse(result).connection.reviewId;
    };

    const allow = {
      ...key,
      duration: "once",
      expiresAt: null,
      reviewId: await review(),
    };

    await h.pluginService.reload("memory");
    expect((await rpc(a, "bot_access_allow", allow)).ok).toBe(false);

    const granted = await access("allow", {
      ...allow,
      reviewId: await review(),
    });

    const ready = z
      .object({
        status: z.literal("ready"),
        grant: z.object({
          id: z.string(),
          revision: z.number(),
          state: z.literal("active"),
        }),
        connection: z.object({ reviewId: z.string() }),
      })
      .parse(granted);

    const test = { ...key, reviewId: ready.connection.reviewId };
    expect(await access("test", test)).toMatchObject({
      status: "ready",
      grant: ready.grant,
    });
    await h.pluginService.reload("automations");
    expect(await access("review", key)).toMatchObject({
      status: "ready",
      grant: ready.grant,
    });
    expect(
      await access("revoke", {
        ...key,
        grantId: ready.grant.id,
        grantRevision: ready.grant.revision,
      }),
    ).toEqual({ state: "revoked" });
    await h.pluginService.reload("automations");
    expect(await access("review", key)).toMatchObject({
      status: "review",
      grant: { state: "revoked" },
    });
    expect((await rpc(a, "bot_access_test", test)).ok).toBe(false);
    expect(await list()).toMatchObject({
      profiles: [{ state: "draft" }],
      jobs: before.jobs,
    });
    const currentRegistration = (await list()).registration;

    const update = (action: string, revision: number) => ({
      registration: currentRegistration,
      requestId: action,
      command: { action, profileId: profile.profileId, revision },
    });

    expect((await invoke(a, update("enable", 1))).ok).toBe(true);
    expect((await invoke(b, update("pause", 2))).ok).toBe(true);
    await a.act({ action: "revoke", id });
    expect((await invoke(b, update("resume", 3))).ok).toBe(false);
    await h.pluginService.reload("automations");
    expect(await list()).toMatchObject({
      profiles: [{ state: "paused", revision: 3 }],
      jobs: before.jobs,
    });
    expect((await invoke(a, update("resume", 3))).status).toBe(200);
    const restored = await list();
    expect(restored.profiles[0]!.state).toBe("paused");

    const machineEntry = await h.pluginService.install(
      "builtin:state-machines",
      {
        kind: "root",
      },
    );

    expect(machineEntry.status, machineEntry.statusDetail ?? undefined).toBe(
      "running",
    );

    async function machine(method: string, input: unknown) {
      const result = await a.send(
        input,
        "/api/v1/plugins/state-machines/rpc/" + method,
      );

      expect(result.status).toBe(200);

      return z
        .object({
          result: z.object({ ok: z.literal(true), value: z.unknown() }),
        })
        .parse(await result.json()).result.value;
    }

    const { machineId } = z.object({ machineId: z.string() }).parse(
      await machine("sm_machine_create", {
        projectId: "proj_personal",
        name: "Local checks",
        description: "",
        template: "blank",
        requestId: "initial",
      }),
    );

    const { jobs } = await list();
    const item = jobs.find((j) => j.sourceId === machineId);

    if (!item) throw new Error("Machine missing from Automations inventory");
    expect(item.openPath).toBe(
      "/plugins/state-machines/machines/m/" + machineId,
    );
    const assignment = restored.profiles[0]!.assignments[0]!;

    const link = await invoke(a, {
      requestId: "machine-link",
      registration: restored.registration,
      command: {
        action: "bind",
        profileId: profile.profileId,
        revision: 3,
        assignment: {
          assignmentId: assignment.assignmentId,
          projectId: assignment.projectId,
          generation: assignment.generation,
          revision: assignment.revision,
        },
        job: {
          source: item.source,
          sourceId: machineId,
          registration: item.registration,
        },
      },
    });

    expect(await link.json()).toMatchObject({ result: { ok: true } });

    const draft = z
      .object({
        draftRevision: z.number(),
        document: z.record(z.string(), z.unknown()),
      })
      .parse(await machine("sm_machine_draft_get", { machineId }));

    await machine("sm_machine_draft_save", {
      machineId,
      expectedRevision: draft.draftRevision,
      document: { ...draft.document, name: "Renamed checks" },
      requestId: "renamed",
    });
    expect(await list()).toMatchObject({
      profiles: [
        {
          state: "paused",
          assignments: [{ bindings: [{ sourceId: machineId }] }],
        },
      ],
      jobs: [
        {
          sourceId: machineId,
          name: "Renamed checks",
          openPath: item.openPath,
        },
      ],
    });
  } finally {
    await h.close();
  }
}, 90000);

it("rebinds the signed Team Chat registration to the active Automations grant owner", async () => {
  const h = await startTestServer();

  try {
    h.pluginService.bindSdk({ baseUrl: h.baseUrl });

    for (const name of ["team-chat", "automations"]) {
      const result = await h.pluginService.install("builtin:" + name, {
        kind: "root",
      });

      expect(result.status, result.statusDetail ?? undefined).toBe("running");
    }

    const app = client(h);
    await app.act(admin);

    async function team(name: string, input: unknown) {
      const res = await app.send(
        input,
        "/api/v1/plugins/team-chat/rpc/" + name,
      );

      const data = await res.json();
      expect(res.status, JSON.stringify(data)).toBe(200);

      return z.object({ result: z.unknown() }).parse(data).result;
    }

    await team("bootstrap", {});

    const {
      channel: { id: channelId },
    } = z
      .object({ channel: z.object({ id: z.string() }) })
      .parse(
        await team("channels.create", { kind: "public", name: "release" }),
      );

    const list = () => team("bots.list", { channelId });
    await expect(list()).resolves.toMatchObject({
      available: true,
      admin: true,
      profiles: [],
      grants: [],
    });
    await h.pluginService.reload("automations");
    await h.pluginService.reload("team-chat");
    await expect(list()).resolves.toMatchObject({
      available: true,
      admin: true,
      profiles: [],
      grants: [],
    });
  } finally {
    await h.close();
  }
}, 90000);
