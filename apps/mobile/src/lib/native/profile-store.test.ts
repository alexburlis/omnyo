import { afterEach, expect, it, vi } from "vitest";

const secure = vi.hoisted(() => ({
  entries: new Map<string, string>(),
  setItemAsync: vi.fn(),
}));

const cookies = vi.hoisted(() => ({
  get: vi.fn(async () => ({})),
  set: vi.fn(async () => true),
  clearByName: vi.fn(async () => true),
  clearAll: vi.fn(async () => true),
  setFromResponse: vi.fn(async () => true),
}));

vi.mock("expo-constants", () => ({
  default: {
    expoConfig: {
      extra: {
        omnyoMobileVariant: "private",
        defaultServerUrl: "https://app.omnyohq.com",
      },
    },
  },
}));

vi.mock("expo-secure-store", () => ({
  AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 0,
  getItemAsync: async (key: string) => secure.entries.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => {
    secure.setItemAsync(key);
    secure.entries.set(key, value);
  },
  deleteItemAsync: async (key: string) => {
    secure.entries.delete(key);
  },
}));

vi.mock("react-native", () => ({ AppState: {} }));

vi.mock("@react-native-cookies/cookies", () => ({
  default: cookies,
}));

vi.mock("react-native-mmkv", () => ({ createMMKV: vi.fn() }));

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

it("opens a fresh private installation with no saved server and writes nothing", async () => {
  const { getProfileStore } = await import("./bindings");

  expect(await getProfileStore().load()).toMatchObject({
    status: "ready",
    profiles: [],
    activeProfileId: null,
  });
  expect(secure.setItemAsync).not.toHaveBeenCalled();
  expect(secure.entries.size).toBe(0);
});

it("times out stalled native cookie storage calls instead of wedging mutations", async () => {
  vi.useFakeTimers();
  cookies.get.mockImplementationOnce(() => new Promise(() => {}));

  const { NATIVE_COOKIE_TIMEOUT_MS, nativeCookieManager } =
    await import("./bindings");

  const pending = nativeCookieManager.get("https://example.test", true);

  const assertion = expect(pending).rejects.toThrow(
    "Timed out waiting for device cookie storage.",
  );

  await vi.advanceTimersByTimeAsync(NATIVE_COOKIE_TIMEOUT_MS);
  await assertion;

  cookies.get.mockResolvedValueOnce({
    session: { name: "session", value: "ok" },
  });
  await expect(
    nativeCookieManager.get("https://example.test", true),
  ).resolves.toEqual({ session: { name: "session", value: "ok" } });
  expect(vi.getTimerCount()).toBe(0);
});
