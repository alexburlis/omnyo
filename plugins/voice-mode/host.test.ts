import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ExperimentalHostRpcContext } from "@omnyo/plugin-sdk";

const transportState = vi.hoisted(() => ({
  start: vi.fn(),
}));

vi.mock("../account-pool/src/codex-app-server-transport", () => ({
  CodexAppServerTransport: { start: transportState.start },
  isolatedEnvironment: () => ({}),
}));

import hostEntry from "./host";

function makeContext(): ExperimentalHostRpcContext {
  return {
    signal: new AbortController().signal,
    experimental_paths: { tempDir: "/tmp" },
    experimental_retainWorker: () => ({ dispose: async () => {} }),
  } as unknown as ExperimentalHostRpcContext;
}

describe("voice-mode host session state machine", () => {
  beforeEach(() => {
    transportState.start.mockReset();
  });

  it("awaits teardown on failed start so an immediate retry succeeds and closes created transports", async () => {
    const closeFirst = vi.fn(async () => {});
    const closeSecond = vi.fn(async () => {});
    let call = 0;

    transportState.start.mockImplementation(async () => {
      call += 1;

      if (call === 1) {
        return {
          request: async (method: string) => {
            if (method === "account/read") {
              return { account: { type: "apiKey" } };
            }

            return {};
          },
          onNotification: () => {},
          close: closeFirst,
        };
      }

      return {
        request: async (method: string) => {
          if (method === "account/read") {
            return { account: { type: "chatgpt" } };
          }

          if (method === "thread/start") {
            return { thread: { id: "thr-1" } };
          }

          return {};
        },
        onNotification: (
          cb: (event: { method: string; params: unknown }) => void,
        ) => {
          queueMicrotask(() =>
            cb({
              method: "thread/realtime/sdp",
              params: { threadId: "thr-1", sdp: "answer-sdp" },
            }),
          );
        },
        close: closeSecond,
      };
    });

    await expect(
      hostEntry.handlers.start({ id: "c1", offer: "off-1" }, makeContext()),
    ).rejects.toThrow("Sign in to Codex");
    expect(closeFirst).toHaveBeenCalledOnce();

    await expect(
      hostEntry.handlers.start({ id: "c2", offer: "off-2" }, makeContext()),
    ).resolves.toBe("answer-sdp");
    expect(hostEntry.handlers.heartbeat({ id: "c2" }, makeContext())).toBe(
      true,
    );
    expect(hostEntry.handlers.heartbeat({ id: "c1" }, makeContext())).toBe(
      false,
    );

    await hostEntry.dispose?.();
    expect(closeSecond).toHaveBeenCalledOnce();
    expect(hostEntry.handlers.heartbeat({ id: "c2" }, makeContext())).toBe(
      false,
    );
  });

  it("awaits an in-progress closing session on stop and cancels a start that arrives after an early stop", async () => {
    let releaseClose!: () => void;
    let closeEntered!: () => void;
    const closeStarted = new Promise<void>((r) => (closeEntered = r));
    const closeGate = new Promise<void>((r) => (releaseClose = r));

    transportState.start.mockImplementationOnce(async () => ({
      request: async (method: string) => {
        if (method === "account/read") return { account: { type: "chatgpt" } };

        if (method === "thread/start") return { thread: { id: "thr-2" } };

        return {};
      },
      onNotification: (
        cb: (event: { method: string; params: unknown }) => void,
      ) => {
        queueMicrotask(() =>
          cb({
            method: "thread/realtime/sdp",
            params: { threadId: "thr-2", sdp: "sdp-2" },
          }),
        );
      },
      close: async () => {
        closeEntered();
        await closeGate;
      },
    }));

    await expect(
      hostEntry.handlers.start({ id: "c3", offer: "off-3" }, makeContext()),
    ).resolves.toBe("sdp-2");

    const stop1 = hostEntry.handlers.stop({ id: "c3" }, makeContext());
    await closeStarted;
    let stop2Done = false;

    const stop2 = Promise.resolve(
      hostEntry.handlers.stop({ id: "c3" }, makeContext()),
    ).then(() => {
      stop2Done = true;
    });

    await Promise.resolve();
    await Promise.resolve();
    expect(stop2Done).toBe(false);
    releaseClose();
    await Promise.all([stop1, stop2]);
    expect(stop2Done).toBe(true);

    transportState.start.mockClear();
    await hostEntry.handlers.stop({ id: "early-stop" }, makeContext());
    await expect(
      hostEntry.handlers.start(
        { id: "early-stop", offer: "off-early" },
        makeContext(),
      ),
    ).rejects.toThrow("cancelled");
    expect(transportState.start).not.toHaveBeenCalled();
  });
});
