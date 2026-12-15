import { describe, expect, it, vi } from "vitest";
import type { SystemAppUpdateStatus } from "@omnyo/server-contract";
import { readJson } from "../helpers/json.js";
import { withTestHarness } from "../helpers/test-app.js";

const API = "/api/v1/system/app-update";

const MACHINE_HEADERS = {
  "x-omnyo-gate-user-role": "owner",
  "x-omnyo-gate-auth": "machine",
};

describe("/api/v1/system/app-update", () => {
  it("reports in-app updates as unavailable when Omnyo runs without the launcher shim", () =>
    withTestHarness({ isDevelopment: false }, async (harness) => {
      const response = await harness.app.request(API);

      expect(response.status).toBe(200);
      const body = (await readJson(response)) as SystemAppUpdateStatus;
      expect(body.support).toEqual({
        kind: "unsupported",
        reason: "unmanaged",
      });
      expect(body.activity).toEqual({ phase: "idle" });
      expect(body.runningThreadCount).toBe(0);
    }));

  it("refuses to apply an update the launcher cannot perform", () =>
    withTestHarness({ isDevelopment: false }, async (harness) => {
      const response = await harness.app.request(`${API}/apply`, {
        body: JSON.stringify({ confirmInterruptingThreads: true }),
        headers: { "content-type": "application/json" },
        method: "POST",
      });

      expect(response.status).toBe(409);
      expect(await readJson(response)).toMatchObject({
        code: "app_update_unsupported",
      });
    }));

  it("reports that there is no update to cancel when none is waiting", () =>
    withTestHarness({ isDevelopment: false }, async (harness) => {
      const response = await harness.app.request(`${API}/cancel`, {
        method: "POST",
      });

      expect(response.status).toBe(409);
      expect(await readJson(response)).toMatchObject({
        code: "app_update_unsupported",
      });
    }));

  it("rejects malformed apply requests", () =>
    withTestHarness(async (harness) => {
      const response = await harness.app.request(`${API}/apply`, {
        body: JSON.stringify({}),
        headers: { "content-type": "application/json" },
        method: "POST",
      });

      expect(response.status).toBe(400);
    }));

  it("does not let machine credentials update or dismiss results", () =>
    withTestHarness(async (harness) => {
      const machineHeaders = {
        ...MACHINE_HEADERS,
        "x-omnyo-tunnel-proof": harness.tunnelProofToken,
      };

      const responses = await Promise.all([
        harness.app.request(`${API}/apply`, {
          body: JSON.stringify({ confirmInterruptingThreads: true }),
          headers: { ...machineHeaders, "content-type": "application/json" },
          method: "POST",
        }),
        harness.app.request(`${API}/acknowledge`, {
          body: JSON.stringify({ id: "result-1" }),
          headers: { ...machineHeaders, "content-type": "application/json" },
          method: "POST",
        }),
        harness.app.request(`${API}/cancel`, {
          headers: machineHeaders,
          method: "POST",
        }),
      ]);

      for (const response of responses) {
        expect(response.status).toBe(403);
      }
    }));

  it("lets a signed-in owner phone force or cancel during a drain and binds that login to the paired device", async () => {
    const draining: SystemAppUpdateStatus = {
      support: { kind: "supported", mode: "private" },
      activity: {
        phase: "draining",
        startedAt: "2026-10-01T00:00:00Z",
        stopsRunningChatsAt: "2026-10-01T01:00:00Z",
        targetVersion: "1.0.2",
      },
      current: { commit: null, version: "1.0.1" },
      available: {
        channel: "private",
        version: "1.0.2",
        commit: null,
        commitCount: null,
        subjects: [],
      },
      blocked: null,
      idleWaitReason: null,
      lastResult: null,
      installsWhenIdle: true,
      newTurnsPausedForUpdate: true,
      runningThreadCount: 1,
    };

    const apply = vi.fn(async () => draining);

    const cancel = vi.fn(async () => ({
      ...draining,
      activity: { phase: "idle" as const },
      newTurnsPausedForUpdate: false,
    }));

    await withTestHarness(
      {
        appUpdateService: {
          tryReserveServiceRestart: async () => ({ kind: "updating" }),
          getStatus: async () => draining,
          apply,
          cancel,
          acknowledgeResult: async () => draining,
          dispose: () => undefined,
          getCurrentCommit: () => null,
        },
      },
      async (harness) => {
        const phone = {
          ...MACHINE_HEADERS,
          "x-omnyo-gate-user-id": "relay-owner",
          "x-omnyo-gate-machine-id": "phone",
          "x-omnyo-tunnel-proof": harness.tunnelProofToken,
        };

        const owner = {
          "x-omnyo-gate-user-role": "owner",
          "x-omnyo-gate-user-id": "relay-owner",
          "x-omnyo-gate-auth": "session",
          "x-omnyo-gate-caller-surface": "app",
          "x-omnyo-tunnel-proof": harness.tunnelProofToken,
        };

        const post = (
          path: string,
          headers: Record<string, string>,
          body?: object,
        ) =>
          harness.app.request(API + path, {
            method: "POST",
            headers: { ...headers, "content-type": "application/json" },
            ...(body ? { body: JSON.stringify(body) } : {}),
          });

        const start = await post("/mobile-login/start", phone);
        expect(start.status).toBe(200);
        const { code } = (await start.json()) as { code: string };
        const cookie = start.headers.get("set-cookie")!.split(";")[0]!;
        expect(start.headers.get("set-cookie")).toMatch(/HttpOnly/i);
        const signedPhone = { ...phone, cookie };
        const force = { confirmInterruptingThreads: true };
        expect((await post("/apply", signedPhone, force)).status).toBe(403);

        for (const headers of [
          phone,
          { ...owner, "x-omnyo-gate-user-id": "another-owner" },
          { ...owner, "x-omnyo-gate-user-role": "member" },
          { ...owner, "x-omnyo-gate-caller-surface": "cli" },
        ]) {
          expect(
            (await post("/mobile-login/confirm", headers, { code })).status,
          ).toBe(403);
        }

        expect(
          (await post("/mobile-login/confirm", owner, { code })).status,
        ).toBe(200);
        expect(
          (await post("/mobile-login/confirm", owner, { code })).status,
        ).toBe(403);

        for (const headers of [
          phone,
          { ...signedPhone, "x-omnyo-gate-machine-id": "worker" },
          { ...signedPhone, "x-omnyo-gate-user-id": "another-owner" },
          { ...signedPhone, "x-omnyo-gate-user-role": "member" },
        ]) {
          expect((await post("/apply", headers, force)).status).toBe(403);
        }

        expect((await post("/apply", signedPhone, force)).status).toBe(200);
        expect(apply).toHaveBeenCalledExactlyOnceWith(force);
        const cancelled = await post("/cancel", signedPhone);
        expect(await readJson(cancelled)).toMatchObject({
          newTurnsPausedForUpdate: false,
        });
        expect(cancel).toHaveBeenCalledOnce();
      },
    );
  });

  it("does not let machine credentials force launcher checks", async () => {
    const forced: boolean[] = [];

    const status: SystemAppUpdateStatus = {
      activity: { phase: "idle" },
      available: null,
      blocked: null,
      current: { commit: null, version: "1.0.0" },
      installsWhenIdle: false,
      lastResult: null,
      newTurnsPausedForUpdate: false,
      runningThreadCount: 0,
      support: { kind: "supported", mode: "source" },
    };

    await withTestHarness(
      {
        appUpdateService: {
          tryReserveServiceRestart: async () => ({ kind: "updating" }),
          acknowledgeResult: async () => status,
          apply: async () => status,
          cancel: async () => status,
          dispose: () => undefined,
          getCurrentCommit: () => null,
          getStatus: async ({ forceRefresh }) => {
            forced.push(forceRefresh);

            return status;
          },
        },
      },
      async (harness) => {
        await harness.app.request(`${API}?force=true`, {
          headers: {
            ...MACHINE_HEADERS,
            "x-omnyo-tunnel-proof": harness.tunnelProofToken,
          },
        });
        await harness.app.request(`${API}?force=true`);
      },
    );

    expect(forced).toEqual([false, true]);
  });
});
