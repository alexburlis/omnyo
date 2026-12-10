// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import {
  getEnrolledChatReadScope,
  subscribeEnrolledChatReadScope,
} from "./enrolled-chat-read-scope";

const platform = vi.hoisted(() => ({ desktop: vi.fn(), native: vi.fn() }));

vi.mock("./omnyo-desktop", () => ({ getOmnyoDesktopInfo: platform.desktop }));

vi.mock("./native-shell/native-shell", () => ({
  getNativeShell: platform.native,
}));

let stop: (() => void) | undefined;

afterEach(() => {
  stop?.();
  stop = undefined;
  vi.resetAllMocks();
});

it("declines ordinary web pages and unverified origins", async () => {
  stop = subscribeEnrolledChatReadScope(vi.fn());
  expect(getEnrolledChatReadScope()).toBeNull();
  stop();
  platform.desktop.mockReturnValue({
    getReadReplicaScope: async () => ({
      serverOrigin: "https://other.example",
      serverIdentity: "x",
    }),
    onReadReplicaScopeChange: () => () => {},
  });
  stop = subscribeEnrolledChatReadScope(vi.fn());
  await Promise.resolve();
  expect(getEnrolledChatReadScope()).toBeNull();
});

it("discards an old native reply after a target change and clears synchronously on revocation", async () => {
  let announce: () => void = () => {};

  let finish: (result: unknown) => void = () => {};

  const valid = {
    serverOrigin: window.location.origin,
    serverIdentity: "server-B",
  };

  const request = vi
    .fn()
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    )
    .mockResolvedValueOnce(valid)
    .mockResolvedValue(null);

  platform.desktop.mockReturnValue({
    getReadReplicaScope: request,
    onReadReplicaScopeChange: (listener: () => void) => {
      announce = listener;

      return () => {};
    },
  });
  stop = subscribeEnrolledChatReadScope(vi.fn());
  announce();
  await Promise.resolve();
  finish({ ...valid, serverIdentity: "old" });
  await Promise.resolve();
  expect(getEnrolledChatReadScope()).toBe(
    JSON.stringify([valid.serverOrigin, valid.serverIdentity]),
  );
  announce();
  expect(getEnrolledChatReadScope()).toBeNull();
});
