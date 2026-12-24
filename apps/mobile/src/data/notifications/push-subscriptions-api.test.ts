import { describe, expect, it, vi } from "vitest";
import {
  createPushSubscriptionsApi,
  PUSH_NOTIFICATIONS_PLUGIN_DISABLED_STATUS,
} from "./push-subscriptions-api";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const subscriptionRef = {
  subscriptionId: "sub_1",
  expoPushToken: "ExponentPushToken[abc]",
  tokenSuffix: "n[abc]",
};

describe("createPushSubscriptionsApi", () => {
  it("registers through the push-notifications plugin RPC", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse(200, {
        ok: true,
        result: { id: "sub_1", created: true },
      }),
    );

    const api = createPushSubscriptionsApi(fetchImpl);

    await expect(
      api.register("https://bee.example.test/", {
        expoPushToken: "ExponentPushToken[abc]",
        platform: "ios",
        deviceLabel: "Sawyer's iPhone",
      }),
    ).resolves.toEqual({ subscriptionId: "sub_1" });
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://bee.example.test/api/v1/plugins/push-notifications/rpc/pushSubscriptions.add",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          expoPushToken: "ExponentPushToken[abc]",
          platform: "ios",
          deviceLabel: "Sawyer's iPhone",
        }),
      }),
    );
  });

  it("treats a missing row as already removed", async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse(500, {
        ok: false,
        error: {
          code: "handler_error",
          message: "Push subscription not found: sub_1",
        },
      }),
    );

    const api = createPushSubscriptionsApi(fetchImpl);

    await expect(
      api.unregister("https://bee.example.test", subscriptionRef),
    ).resolves.toBeUndefined();
  });

  it.each([
    { status: 404, message: "unknown plugin" },
    {
      status: 503,
      message: 'plugin "push-notifications" is not running (status: disabled)',
    },
  ])(
    "maps the unavailable plugin response to the settings status",
    async ({ status, message }) => {
      const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
        jsonResponse(status, {
          ok: false,
          error: message,
        }),
      );

      const api = createPushSubscriptionsApi(fetchImpl);

      await expect(
        api.register("https://bee.example.test", {
          expoPushToken: "ExponentPushToken[abc]",
          platform: "ios",
          deviceLabel: "Sawyer's iPhone",
        }),
      ).rejects.toThrow(PUSH_NOTIFICATIONS_PLUGIN_DISABLED_STATUS);
    },
  );

  it("checks stale notifications and returns null when unsupported or disabled", async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse(200, {
          ok: true,
          result: { stale: [{ threadId: "thr_1", kind: "turn-finished" }] },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse(404, {
          ok: false,
          error: { code: "unknown_method", message: "unknown method" },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse(503, {
          ok: false,
          error:
            'plugin "push-notifications" is not running (status: disabled)',
        }),
      );

    const api = createPushSubscriptionsApi(fetchImpl);
    const items = [{ threadId: "thr_1", kind: "turn-finished" as const }];

    expect(await api.checkStale("https://bee.example.test/", items)).toEqual(
      items,
    );
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://bee.example.test/api/v1/plugins/push-notifications/rpc/notifications.stale",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ items }),
      }),
    );
    expect(await api.checkStale("https://bee.example.test", items)).toBeNull();
    expect(await api.checkStale("https://bee.example.test", items)).toBeNull();
  });
});
