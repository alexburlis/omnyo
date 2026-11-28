import { describe, expect, it } from "vitest";
import {
  assertTrustedApplicationIpcSender,
  assertTrustedDedicatedWindowIpcSender,
  isTrustedApplicationIpcSender,
  parseHttpOrigin,
  type DesktopIpcEventLike,
  type TrustedApplicationIpcSenderOptions,
} from "../src/desktop-ipc-sender.js";

function createEvent(args: {
  id?: number;
  url?: string;
  destroyed?: boolean;
  subframe?: boolean;
  nullFrame?: boolean;
}): DesktopIpcEventLike {
  const mainFrame = { url: args.url ?? "https://app.omnyo.test/threads/1" };

  const senderFrame = args.nullFrame
    ? null
    : args.subframe
      ? { url: mainFrame.url }
      : mainFrame;

  return {
    sender: {
      id: args.id ?? 7,
      mainFrame,
      isDestroyed: () => args.destroyed ?? false,
    },
    senderFrame,
  };
}

function createOptions(
  overrides: Partial<TrustedApplicationIpcSenderOptions> = {},
): TrustedApplicationIpcSenderOptions {
  return {
    applicationWindowWebContentsIds: new Set([7]),
    getAllowedAppOrigin: () => "https://app.omnyo.test",
    ...overrides,
  };
}

describe("desktop IPC sender verification", () => {
  it("parses only http and https origins", () => {
    expect(parseHttpOrigin("http://127.0.0.1:38886/threads/1")).toBe(
      "http://127.0.0.1:38886",
    );
    expect(parseHttpOrigin("https://app.omnyo.test/path?q=1")).toBe(
      "https://app.omnyo.test",
    );
    expect(parseHttpOrigin("data:text/html;charset=utf-8,hi")).toBeNull();
    expect(parseHttpOrigin("file:///etc/passwd")).toBeNull();
    expect(parseHttpOrigin("javascript:alert(1)")).toBeNull();
    expect(parseHttpOrigin("not a url")).toBeNull();
    expect(parseHttpOrigin(null)).toBeNull();
  });

  it("accepts the registered application main frame on the active app origin", () => {
    const event = createEvent({});
    const result = assertTrustedApplicationIpcSender(event, createOptions());

    expect(result).toEqual({
      frame: event.senderFrame,
      frameUrl: "https://app.omnyo.test/threads/1",
      origin: "https://app.omnyo.test",
    });
    expect(isTrustedApplicationIpcSender(event, createOptions())).toBe(true);
  });

  it("rejects unregistered senders, destroyed senders, null frames, and subframes", () => {
    const options = createOptions();

    for (const event of [
      createEvent({ id: 99 }),
      createEvent({ destroyed: true }),
      createEvent({ nullFrame: true }),
      createEvent({ subframe: true }),
    ]) {
      expect(() => assertTrustedApplicationIpcSender(event, options)).toThrow(
        /current Omnyo app frame/u,
      );
      expect(isTrustedApplicationIpcSender(event, options)).toBe(false);
    }
  });

  it("rejects cross-origin frames, non-http schemes, and unset active origins", () => {
    for (const [event, options] of [
      [createEvent({ url: "https://evil.example/app" }), createOptions()],
      [createEvent({ url: "http://app.omnyo.test/app" }), createOptions()],
      [
        createEvent({ url: "data:text/html;charset=utf-8,hello" }),
        createOptions(),
      ],
      [createEvent({ url: "file:///tmp/page.html" }), createOptions()],
      [
        createEvent({ url: "https://app.omnyo.test/app" }),
        createOptions({ getAllowedAppOrigin: () => null }),
      ],
    ] as const) {
      expect(() => assertTrustedApplicationIpcSender(event, options)).toThrow(
        /selected Omnyo app origin/u,
      );
      expect(isTrustedApplicationIpcSender(event, options)).toBe(false);
    }
  });

  it("permits explicitly matched local view URLs only when opted in", () => {
    const localUrl =
      "data:text/html;charset=utf-8,%3Cmain%3Eloading%3C%2Fmain%3E";

    const event = createEvent({ url: localUrl });

    expect(() =>
      assertTrustedApplicationIpcSender(
        event,
        createOptions({ getAllowedAppOrigin: () => null }),
      ),
    ).toThrow(/selected Omnyo app origin/u);

    expect(
      assertTrustedApplicationIpcSender(
        event,
        createOptions({
          getAllowedAppOrigin: () => null,
          allowLocalViewUrl: (url) => url === localUrl,
        }),
      ),
    ).toEqual({
      frame: event.senderFrame,
      frameUrl: localUrl,
      origin: null,
    });
  });

  it("verifies dedicated non-application windows by webContents ID, mainFrame, and exact URL", () => {
    const viewerUrl =
      "data:text/html;charset=utf-8,%3Ctitle%3ELogs%3C%2Ftitle%3E";

    const options = {
      getWindowWebContentsId: () => 55,
      getAllowedUrl: () => viewerUrl,
    };

    const valid = createEvent({ id: 55, url: viewerUrl });

    expect(assertTrustedDedicatedWindowIpcSender(valid, options)).toEqual({
      frame: valid.senderFrame,
      frameUrl: viewerUrl,
    });

    for (const invalid of [
      createEvent({ id: 7, url: viewerUrl }),
      createEvent({ id: 55, url: viewerUrl, destroyed: true }),
      createEvent({ id: 55, url: viewerUrl, subframe: true }),
      createEvent({ id: 55, url: viewerUrl, nullFrame: true }),
      createEvent({ id: 55, url: "https://app.omnyo.test/" }),
      createEvent({ id: 55, url: "data:text/html;charset=utf-8,other" }),
    ]) {
      expect(() =>
        assertTrustedDedicatedWindowIpcSender(invalid, options),
      ).toThrow(/dedicated Omnyo window/u);
    }

    expect(() =>
      assertTrustedDedicatedWindowIpcSender(valid, {
        getWindowWebContentsId: () => null,
        getAllowedUrl: () => viewerUrl,
      }),
    ).toThrow(/dedicated Omnyo window/u);
  });
});
