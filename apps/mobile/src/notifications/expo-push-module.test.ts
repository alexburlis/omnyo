import { beforeEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({
  platform: { OS: "android" },
  autoRegistration: vi.fn(async () => undefined),
  unregister: vi.fn(async () => undefined),
  channel: vi.fn(async () => undefined),
  permission: vi.fn(async () => ({ granted: true })),
  token: vi.fn(async () => ({ data: "ExponentPushToken[test]" })),
  presented: vi.fn(async () => [
    {
      request: {
        identifier: "notif-1",
        content: { data: { threadId: "thr_1", kind: "turn-finished" } },
      },
    },
    {
      request: {
        identifier: "notif-2",
        content: { data: "invalid" },
      },
    },
  ]),
  dismiss: vi.fn(async () => undefined),
}));

vi.mock("react-native", () => ({ Platform: native.platform }));

vi.mock("expo-constants", () => ({ default: { expoConfig: {} } }));

vi.mock("expo-notifications", () => ({
  setAutoServerRegistrationEnabledAsync: native.autoRegistration,
  unregisterForNotificationsAsync: native.unregister,
  AndroidImportance: { MAX: 5 },
  IosAuthorizationStatus: { PROVISIONAL: 3 },
  setNotificationChannelAsync: native.channel,
  requestPermissionsAsync: native.permission,
  getExpoPushTokenAsync: native.token,
  getPresentedNotificationsAsync: native.presented,
  dismissNotificationAsync: native.dismiss,
}));

import { createExpoPushModule } from "./expo-push-module";

beforeEach(() => {
  vi.clearAllMocks();
  native.platform.OS = "android";
});

describe("Android notification permission", () => {
  it("stops Expo token recreation before deleting the Android token", async () => {
    await createExpoPushModule().unregisterDevicePushToken();
    expect(native.autoRegistration).toHaveBeenCalledWith(false);
    expect(native.autoRegistration.mock.invocationCallOrder[0]).toBeLessThan(
      native.unregister.mock.invocationCallOrder[0]!,
    );
  });

  it("creates the channel before asking permission, even before a token exists", async () => {
    const notifications = createExpoPushModule();
    expect(await notifications.requestPermission()).toBe("granted");
    expect(native.channel.mock.invocationCallOrder[0]).toBeLessThan(
      native.permission.mock.invocationCallOrder[0]!,
    );
    expect(native.token).not.toHaveBeenCalled();
    expect(await notifications.getExpoPushToken("project")).toBe(
      "ExponentPushToken[test]",
    );
    expect(native.channel.mock.invocationCallOrder[1]).toBeLessThan(
      native.token.mock.invocationCallOrder[0]!,
    );
  });

  it("does not call the Android channel API on iOS", async () => {
    native.platform.OS = "ios";
    await createExpoPushModule().requestPermission();
    await createExpoPushModule().unregisterDevicePushToken();
    expect(native.unregister).not.toHaveBeenCalled();
    expect(native.channel).not.toHaveBeenCalled();
    expect(native.permission).toHaveBeenCalledOnce();
  });

  it("reads and dismisses presented notifications", async () => {
    const notifications = createExpoPushModule();
    expect(await notifications.getPresentedNotifications()).toEqual([
      {
        identifier: "notif-1",
        data: { threadId: "thr_1", kind: "turn-finished" },
      },
      { identifier: "notif-2", data: {} },
    ]);
    await notifications.dismissNotification("notif-1");
    expect(native.dismiss).toHaveBeenCalledExactlyOnceWith("notif-1");
  });
});
