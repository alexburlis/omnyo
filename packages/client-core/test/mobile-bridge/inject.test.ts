import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import {
  buildBridgeEventScript,
  buildBridgeInjectionScript,
  parsePageToShellMessage,
  type NativeShellApi,
  type NativeShellHandshake,
} from "../../src/mobile-bridge/index.js";

const handshake: NativeShellHandshake = {
  bridgeVersion: 3,
  appVersion: "0.39.0",
  platform: "ios",
  profileMode: "connect",
  secureContext: true,
  safeArea: { top: 59, right: 0, bottom: 34, left: 0 },
  capabilities: [
    "haptic",
    "badge",
    "share",
    "open-external",
    "safe-area",
    "open-native",
  ],
};

interface FakeWindow {
  location: { href: string };
  ReactNativeWebView: { postMessage(raw: string): void };
  omnyo?: { native?: NativeShellApi };
}

function installBridge(
  overrides: Partial<NativeShellHandshake> = {},
  page: Record<string, unknown> = {},
  trustedServerUrl?: string,
) {
  const posted: string[] = [];

  const fakeWindow: FakeWindow = {
    location: { href: "https://test/threads/one" },
    ReactNativeWebView: {
      postMessage: (raw: string) => {
        posted.push(raw);
      },
    },
  };

  const run = (script: string) => {
    // eslint-disable-next-line no-new-func
    new Function(
      "window",
      "document",
      "DataTransfer",
      "ClipboardEvent",
      "fetch",
      script,
    )(
      fakeWindow,
      page.document,
      page.DataTransfer,
      page.ClipboardEvent,
      page.fetch,
    );
  };

  run(
    buildBridgeInjectionScript(
      { ...handshake, ...overrides },
      trustedServerUrl,
    ),
  );
  const native = fakeWindow.omnyo?.native;

  if (native === undefined) throw new Error("bridge did not install");

  return { native, posted, run, fakeWindow };
}

describe("buildBridgeInjectionScript", () => {
  it.each(["image", "html"])(
    "sends Android %s copy through the request/reply bridge",
    async (format) => {
      const { native, posted, run } = installBridge({ platform: "android" });

      const promise =
        format === "image"
          ? native.copyTextAndImage?.("A photo", "https://test/photo.png")
          : native.copyRichText?.("A photo", "<pre>A photo</pre>");

      const parsed = parsePageToShellMessage(posted[0]);

      if (!parsed.ok || parsed.message.type !== "request")
        throw new Error("Invalid clipboard request");
      expect(parsed.message.request).toEqual(
        format === "image"
          ? {
              kind: "clipboard",
              payload: { text: "A photo", imageUrl: "https://test/photo.png" },
            }
          : {
              kind: "clipboard-html",
              payload: { text: "A photo", html: "<pre>A photo</pre>" },
            },
      );
      run(
        buildBridgeEventScript({
          type: "response",
          id: parsed.message.id,
          response: { ok: true, result: { copied: true } },
        }),
      );
      await expect(promise).resolves.toEqual({ copied: true });
      expect(native.capabilities).toEqual(handshake.capabilities);
      const ios = installBridge({ platform: "ios" }).native;
      expect(
        format === "image" ? ios.copyTextAndImage : ios.copyRichText,
      ).toBeUndefined();
    },
  );
  it("installs the handshake the page reads at boot", () => {
    const { native } = installBridge();
    expect(native.bridgeVersion).toBe(3);
    expect(native.platform).toBe("ios");
    expect(native.profileMode).toBe("connect");
    expect(native.safeArea).toEqual({ top: 59, right: 0, bottom: 34, left: 0 });
    expect(native.capabilities).toContain("share");
  });

  it("posts a request the shell can parse, and resolves it on the reply", async () => {
    const { native, posted, run } = installBridge();

    const promise = native.request("share", {
      url: "https://bee.example.test/threads/thr_1",
    });

    const parsed = parsePageToShellMessage(posted[0]);

    if (!parsed.ok) throw new Error(`shell could not parse: ${parsed.reason}`);

    if (parsed.message.type !== "request") throw new Error("wrong type");
    const { id } = parsed.message;
    run(
      buildBridgeEventScript({
        type: "response",
        id,
        response: { ok: true, result: { shared: true } },
      }),
    );
    await expect(promise).resolves.toEqual({ shared: true });
  });

  it("rejects a request the shell could not perform", async () => {
    const { native, posted, run } = installBridge();
    const promise = native.request("share", { text: "hello" });
    const parsed = parsePageToShellMessage(posted[0]);

    if (!parsed.ok || parsed.message.type !== "request") {
      throw new Error("unexpected message");
    }

    run(
      buildBridgeEventScript({
        type: "response",
        id: parsed.message.id,
        response: { ok: false, error: "share sheet unavailable" },
      }),
    );
    await expect(promise).rejects.toThrow("share sheet unavailable");
  });

  it("times out a request the shell never answers", async () => {
    vi.useFakeTimers();

    try {
      const { native } = installBridge();
      const promise = native.request("share", { text: "hello" });
      const assertion = expect(promise).rejects.toThrow("timed out");
      await vi.advanceTimersByTimeAsync(10_001);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    {
      kind: "confirm",
      payload: {
        title: "Confirm",
        actions: [{ id: "ok", label: "OK", style: "default" }],
      },
      result: { actionId: "ok" },
    },
    {
      kind: "prompt",
      payload: {
        title: "Rename",
        defaultValue: "Previous",
        actionLabel: "Save",
      },
      result: { value: "New name" },
    },
  ])(
    "waits for the user to answer $kind",
    async ({ kind, payload, result }) => {
      vi.useFakeTimers();

      try {
        const { native, posted, run } = installBridge();
        const settled = vi.fn();
        const promise = native.request(kind, payload).then(settled, settled);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(settled).not.toHaveBeenCalled();
        const parsed = parsePageToShellMessage(posted[0]);

        if (!parsed.ok || parsed.message.type !== "request")
          throw new Error("Expected a native request");

        run(
          buildBridgeEventScript({
            type: "response",
            id: parsed.message.id,
            response: { ok: true, result },
          }),
        );
        await promise;
        expect(settled).toHaveBeenCalledExactlyOnceWith(result);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("allows image copies longer than the default request timeout", async () => {
    vi.useFakeTimers();

    try {
      const { native } = installBridge();

      const promise = native.request("clipboard", {
        text: "hello",
        imageUrl: "https://example.com/image.png",
      });

      const rejected = vi.fn();
      void promise.catch(rejected);
      await vi.advanceTimersByTimeAsync(10_001);
      expect(rejected).not.toHaveBeenCalled();
      const assertion = expect(promise).rejects.toThrow("timed out");
      await vi.advanceTimersByTimeAsync(20_000);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it("updates the safe area and notifies subscribers on rotation", () => {
    const { native, run } = installBridge();
    const seen: unknown[] = [];
    const unsubscribe = native.subscribe((event: unknown) => seen.push(event));
    run(
      buildBridgeEventScript({
        type: "safe-area",
        safeArea: { top: 0, right: 59, bottom: 21, left: 59 },
      }),
    );
    expect(native.safeArea).toEqual({
      top: 0,
      right: 59,
      bottom: 21,
      left: 59,
    });
    expect(seen).toHaveLength(1);
    unsubscribe();
    run(buildBridgeEventScript({ type: "resume" }));
    expect(seen).toHaveLength(1);
  });

  it("re-applies the handshake instead of installing twice", () => {
    const { native, run, fakeWindow } = installBridge();
    const seen: unknown[] = [];
    native.subscribe((event: unknown) => seen.push(event));
    run(
      buildBridgeInjectionScript({
        ...handshake,
        appVersion: "0.40.0",
        safeArea: { top: 10, right: 0, bottom: 0, left: 0 },
      }),
    );
    expect(fakeWindow.omnyo?.native).toBe(native);
    expect(native.appVersion).toBe("0.40.0");
    run(buildBridgeEventScript({ type: "resume" }));
    expect(seen).toHaveLength(1);
  });

  it("escapes a handshake value that would close the script tag", () => {
    const script = buildBridgeInjectionScript({
      ...handshake,
      appVersion: "</script><script>alert(1)</script>",
    });

    expect(script).not.toContain("</script>");
  });

  it("survives a page with no ReactNativeWebView", () => {
    const fakeWindow: Record<string, unknown> = {};
    // eslint-disable-next-line no-new-func
    new Function("window", buildBridgeInjectionScript(handshake))(fakeWindow);
    const native = (fakeWindow.omnyo as { native: NativeShellApi }).native;
    expect(() => native.post({ type: "ready", path: "/" })).not.toThrow();
  });

  it("rejects immediately and clears the timer when postMessage throws", async () => {
    vi.useFakeTimers();

    try {
      const { native, fakeWindow } = installBridge();
      fakeWindow.ReactNativeWebView.postMessage = () => {
        throw new Error("bridge torn down");
      };

      const promise = native.request("share", { text: "hello" });
      await expect(promise).rejects.toThrow("native bridge unavailable");
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects immediately and clears the timer when ReactNativeWebView is missing", async () => {
    vi.useFakeTimers();

    try {
      const fakeWindow: Record<string, unknown> = {};
      // eslint-disable-next-line no-new-func
      new Function("window", buildBridgeInjectionScript(handshake))(fakeWindow);
      const native = (fakeWindow.omnyo as { native: NativeShellApi }).native;
      const promise = native.request("clipboard", { text: "hello" });
      await expect(promise).rejects.toThrow("native bridge unavailable");
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

interface ImagePasteApi extends NativeShellApi {
  __beginImagePaste(id: string, url: string): boolean;
  __finishImagePaste(
    id: string,
    image: { name: string; type: string } | null,
  ): void;
}

const image = { name: "screenshot.png", type: "image/png" };

const imageBytes = new Uint8Array([0, 1, 2, 3, 255]);

const imageUrl = "https://test/__omnyo_keyboard_image/image";

function installImageBridge(
  fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockImplementation(async () => new Response(imageBytes)),
) {
  const dispatchEvent = vi.fn();

  const target = {
    isContentEditable: true,
    isConnected: true,
    closest: vi.fn<() => object | null>(() => ({})),
    dispatchEvent,
  };

  const document = { activeElement: target };

  class Transfer {
    files: File[] = [];
    items = { add: (file: File) => this.files.push(file) };
  }

  class Paste {
    constructor(
      public type: string,
      public options: { clipboardData: Transfer },
    ) {}
  }

  const { native, fakeWindow } = installBridge(
    { platform: "android" },
    { document, DataTransfer: Transfer, ClipboardEvent: Paste, fetch },
  );

  return {
    native: native as ImagePasteApi,
    document,
    target,
    dispatchEvent,
    fakeWindow,
    fetch,
  };
}

function pendingImageResponse() {
  let finish!: () => void;

  const response = new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        finish = () => {
          controller.enqueue(imageBytes);
          controller.close();
        };
      },
    }),
  );

  const blob = vi.spyOn(response, "blob");

  return { response, finish, blob };
}

describe("native keyboard image paste", () => {
  it.each(["before", "after"])(
    "delivers bytes and metadata to the original editor when native completion arrives %s the body",
    async (order) => {
      const body = pendingImageResponse();

      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValue(body.response);

      const { native, document, dispatchEvent } = installImageBridge(fetch);
      expect(native.__beginImagePaste("image", imageUrl)).toBe(true);
      document.activeElement = {
        ...document.activeElement,
        dispatchEvent: vi.fn(),
      };

      if (order === "before") native.__finishImagePaste("image", image);
      body.finish();
      await vi.waitFor(() => expect(body.blob).toHaveBeenCalled());
      await body.blob.mock.results[0]?.value;

      if (order === "after") {
        expect(dispatchEvent).not.toHaveBeenCalled();
        native.__finishImagePaste("image", image);
      }

      await vi.waitFor(() => expect(dispatchEvent).toHaveBeenCalledTimes(1));
      const event = dispatchEvent.mock.calls[0]?.[0];
      expect(event.type).toBe("paste");
      const file: File = event.options.clipboardData.files[0];
      expect(file.name).toBe("screenshot.png");
      expect(file.type).toBe("image/png");
      expect(new Uint8Array(await file.arrayBuffer())).toEqual(imageBytes);
      expect(fetch).toHaveBeenCalledWith(imageUrl, {
        signal: expect.any(AbortSignal),
        credentials: "omit",
        cache: "no-store",
      });
      native.__finishImagePaste("image", image);
      expect(dispatchEvent).toHaveBeenCalledTimes(1);
    },
  );

  it("rejects editors outside the composer without reading the image", () => {
    const { native, target, fetch } = installImageBridge();
    target.closest.mockReturnValueOnce(null);
    expect(native.__beginImagePaste("outside", imageUrl)).toBe(false);
    target.isContentEditable = false;
    expect(native.__beginImagePaste("text", imageUrl)).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(["removed", "navigation"])(
    "discards a pending body after %s",
    async (change) => {
      const body = pendingImageResponse();

      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValue(body.response);

      const { native, target, fakeWindow, dispatchEvent } =
        installImageBridge(fetch);

      native.__beginImagePaste("image", imageUrl);
      native.__finishImagePaste("image", image);

      if (change === "removed") target.isConnected = false;
      else fakeWindow.location.href = "https://test/threads/two";
      body.finish();
      await vi.waitFor(() =>
        expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true),
      );
      expect(dispatchEvent).not.toHaveBeenCalled();
    },
  );

  it.each(["native", "http", "read", "empty", "oversized"])(
    "discards a %s failure and allows the next image",
    async (failure) => {
      const fetch = vi.fn<typeof globalThis.fetch>();

      if (failure === "read")
        fetch.mockRejectedValueOnce(new Error("Stream failed"));
      else if (failure === "http")
        fetch.mockResolvedValueOnce(new Response(null, { status: 410 }));
      else if (failure === "empty")
        fetch.mockResolvedValueOnce(new Response(new Blob([])));
      else if (failure === "oversized") {
        fetch.mockResolvedValueOnce(
          new Response(new Blob([new Uint8Array(35 * 1024 * 1024 + 1)])),
        );
      } else fetch.mockResolvedValueOnce(new Response(imageBytes));
      fetch.mockResolvedValueOnce(new Response(imageBytes));
      const { native, dispatchEvent } = installImageBridge(fetch);
      native.__beginImagePaste("failed", imageUrl);
      native.__finishImagePaste("failed", failure === "native" ? null : image);
      await vi.waitFor(() =>
        expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true),
      );
      expect(dispatchEvent).not.toHaveBeenCalled();
      native.__beginImagePaste("next", imageUrl);
      native.__finishImagePaste("next", image);
      await vi.waitFor(() => expect(dispatchEvent).toHaveBeenCalledTimes(1));
    },
  );

  it("aborts an expired body and ignores its late completion", async () => {
    vi.useFakeTimers();

    try {
      const body = pendingImageResponse();

      const fetch = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValue(body.response);

      const { native, dispatchEvent } = installImageBridge(fetch);
      native.__beginImagePaste("expired", imageUrl);
      await vi.advanceTimersByTimeAsync(30000);
      expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
      native.__finishImagePaste("expired", image);
      body.finish();
      await vi.waitFor(() => expect(body.blob).toHaveBeenCalled());
      await body.blob.mock.results[0]?.value;
      expect(dispatchEvent).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

it.skipIf(!process.env.OMNYO_MOBILE_BRIDGE_MEASUREMENT_OUTPUT)(
  "measures fixed bridge injection generation",
  async () => {
    const output = process.env.OMNYO_MOBILE_BRIDGE_MEASUREMENT_OUTPUT;

    if (!output) throw new Error("Measurement output required");
    const samplesMs: number[] = [];
    let script = "";

    for (let sample = -5; sample < 20; sample++) {
      const start = performance.now();

      for (let i = 0; i < 2000; i++)
        script = buildBridgeInjectionScript(handshake);
      const elapsed = performance.now() - start;

      if (sample >= 0) samplesMs.push(elapsed);
    }

    const { native, run } = installBridge();
    run(
      buildBridgeInjectionScript({
        ...handshake,
        appVersion: "<updated>\u2028\u2029",
        safeArea: { top: 1, right: 2, bottom: 3, left: 4 },
      }),
    );
    expect(native.appVersion).toBe("<updated>\u2028\u2029");
    expect(native.safeArea).toEqual({ top: 1, right: 2, bottom: 3, left: 4 });
    await writeFile(
      output,
      JSON.stringify(
        {
          fixture: handshake,
          iterationsPerSample: 2000,
          warmups: 5,
          samplesMs,
          scriptBytes: Buffer.byteLength(script),
          scriptHash: createHash("sha256").update(script).digest("hex"),
        },
        null,
        2,
      ),
    );
  },
);

it("installs only the Omnyo native bridge global", () => {
  const { fakeWindow } = installBridge();

  expect(Reflect.get(fakeWindow, "omnyo")).toBeDefined();
  expect(Reflect.get(fakeWindow, "bb")).toBeUndefined();
});

describe("read replica native request trust", () => {
  it("returns null without posting from a foreign mounted path", async () => {
    const { native, posted } = installBridge({}, {}, "https://test/paired");
    expect(await native.getReadReplicaScope?.()).toBeNull();
    expect(posted).toEqual([]);
  });
  it("rejects an in-flight grant after the document leaves the paired origin", async () => {
    const { native, posted, run, fakeWindow } = installBridge(
      {},
      {},
      "https://test/paired",
    );

    fakeWindow.location.href = "https://test/paired/threads/one";
    const request = native.getReadReplicaScope?.();
    const message = parsePageToShellMessage(posted[0]);

    if (!message.ok || message.message.type !== "request")
      throw new Error("Missing scope request");
    expect(message.message.request.kind).toBe("read-replica-scope");
    fakeWindow.location.href = "https://foreign.example/";
    run(
      buildBridgeEventScript({
        type: "response",
        id: message.message.id,
        response: {
          ok: true,
          result: { serverOrigin: "https://test", serverIdentity: "paired" },
        },
      }),
    );
    expect(await request).toBeNull();
    const listener = vi.fn();
    native.subscribe(listener);
    run(
      buildBridgeEventScript({
        type: "read-replica-scope-changed",
        scope: { serverOrigin: "https://test", serverIdentity: "paired" },
      }),
    );
    expect(listener).toHaveBeenCalledWith({
      type: "read-replica-scope-changed",
      scope: null,
    });
  });
});

it("does not restore a pending replica scope after native revocation", async () => {
  const { native, posted, run, fakeWindow } = installBridge(
    {},
    {},
    "https://test/paired",
  );

  fakeWindow.location.href = "https://test/paired/threads/one";
  const pending = native.getReadReplicaScope?.();
  const message = parsePageToShellMessage(posted[0]);

  if (!message.ok || message.message.type !== "request")
    throw new Error("Missing request");
  run(
    buildBridgeEventScript({ type: "read-replica-scope-changed", scope: null }),
  );
  run(
    buildBridgeEventScript({
      type: "response",
      id: message.message.id,
      response: {
        ok: true,
        result: { serverOrigin: "https://test", serverIdentity: "old-profile" },
      },
    }),
  );
  expect(await pending).toBeNull();
});
