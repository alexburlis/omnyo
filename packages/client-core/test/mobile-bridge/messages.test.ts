import { describe, expect, it } from "vitest";
import {
  parsePageToShellMessage,
  parseNativeShellHandshake,
  parseShellToPageEvent,
  parseAppPath,
  type NativeShellHandshake,
} from "../../src/mobile-bridge/index.js";

function json(value: unknown): string {
  return JSON.stringify(value);
}

const handshake: NativeShellHandshake = {
  bridgeVersion: 2,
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

describe("parsePageToShellMessage", () => {
  it("accepts every message kind the contract defines", () => {
    const cases: unknown[] = [
      { type: "ready", path: "/threads/thr_1" },
      { type: "capabilities", capabilities: ["navigate"] },
      { type: "title", title: "Omnyo", path: "/" },
      { type: "haptic", kind: "impact-medium" },
      { type: "badge", count: 0 },
      { type: "open-external", url: "https://example.com/docs" },
      { type: "open-native", screen: "device-settings" },
      { type: "keep-awake", active: true },
      { type: "open-settings" },
      {
        type: "request",
        id: "r1-2",
        request: {
          kind: "share",
          payload: { url: "https://bee.example.test/threads/thr_1" },
        },
      },
      {
        type: "request",
        id: "r1-3",
        request: { kind: "refresh-auth", payload: {} },
      },
      {
        type: "request",
        id: "r1-3b",
        request: { kind: "connect-sign-in", payload: {} },
      },
      {
        type: "request",
        id: "r1-4",
        request: {
          kind: "share-file",
          payload: {
            name: "recording.m4a",
            mimeType: "audio/mp4",
            base64: "AAAA",
          },
        },
      },
    ];

    for (const value of cases) {
      const parsed = parsePageToShellMessage(json(value));
      expect(parsed.ok, JSON.stringify(value)).toBe(true);
    }
  });

  it("limits the bot check to a session ID and never takes an action or destination", () => {
    const check = (payload: unknown) =>
      parsePageToShellMessage(
        json({
          type: "request",
          id: "status",
          request: { kind: "bot-access", payload },
        }),
      ).ok;

    expect(check({ id: "session" })).toBe(true);
    expect(check({ id: "" })).toBe(false);
    expect(check({ id: "session", action: "confirm" })).toBe(false);
    expect(check({ id: "session", serverUrl: "https://other.example" })).toBe(
      false,
    );
  });

  it("accepts bounded UIKit confirmation and prompt requests", () => {
    const confirm = {
      kind: "confirm",
      payload: {
        title: "Delete project?",
        message: "This also deletes its chats.",
        actions: [
          { id: "cancel", label: "Cancel", style: "cancel" },
          { id: "delete", label: "Delete", style: "destructive" },
        ],
      },
    };

    const prompt = {
      kind: "prompt",
      payload: {
        title: "Rename project",
        defaultValue: "Current",
        actionLabel: "Rename",
      },
    };

    const request = (value: unknown) =>
      parsePageToShellMessage(
        json({ type: "request", id: "confirm-1", request: value }),
      );

    expect(request(confirm).ok).toBe(true);
    expect(
      request({
        ...confirm,
        payload: {
          ...confirm.payload,
          actions: [{ ...confirm.payload.actions[0], label: "a".repeat(65) }],
        },
      }).ok,
    ).toBe(false);
    expect(request(prompt).ok).toBe(true);
    expect(
      request({
        ...confirm,
        payload: { ...confirm.payload, actions: [] },
      }).ok,
    ).toBe(false);
    expect(
      request({
        ...confirm,
        payload: { ...confirm.payload, title: "a".repeat(201) },
      }).ok,
    ).toBe(false);
    expect(
      request({
        ...prompt,
        payload: { ...prompt.payload, defaultValue: "a".repeat(501) },
      }).ok,
    ).toBe(false);
  });

  it("accepts a resolved appearance with a normalized canvas color", () => {
    const appearance = {
      type: "appearance",
      preference: "system",
      scheme: "dark",
      canvas: "#abcdef",
    };

    expect(parsePageToShellMessage(json(appearance))).toEqual({
      ok: true,
      message: appearance,
    });
    expect(
      parsePageToShellMessage(json({ ...appearance, canvas: "black" })).ok,
    ).toBe(false);
    expect(
      parsePageToShellMessage(json({ ...appearance, preference: "auto" })).ok,
    ).toBe(false);
  });

  it("rejects a payload that is not a JSON string", () => {
    expect(parsePageToShellMessage({ type: "ready", path: "/" })).toEqual({
      ok: false,
      reason: "message was not a string",
    });
    expect(parsePageToShellMessage("not json").ok).toBe(false);
  });

  it("keeps known page capabilities and drops newer ones", () => {
    expect(
      parsePageToShellMessage(
        json({
          type: "capabilities",
          capabilities: ["navigate", "picture-in-picture"],
        }),
      ),
    ).toEqual({
      ok: true,
      message: { type: "capabilities", capabilities: ["navigate"] },
    });
  });

  it("drops a message type an older shell does not know", () => {
    const parsed = parsePageToShellMessage(
      json({ type: "open-camera", lens: "front" }),
    );

    expect(parsed.ok).toBe(false);
  });

  it("refuses a native screen the shell does not own", () => {
    expect(
      parsePageToShellMessage(
        json({ type: "open-native", screen: "/settings/servers" }),
      ).ok,
    ).toBe(false);
    expect(
      parsePageToShellMessage(json({ type: "open-native", screen: "" })).ok,
    ).toBe(false);
  });

  it("rejects extra fields so a typo never travels silently", () => {
    const parsed = parsePageToShellMessage(
      json({ type: "badge", count: 3, colour: "red" }),
    );

    expect(parsed.ok).toBe(false);
  });

  it("rejects a badge count that is negative or fractional", () => {
    expect(parsePageToShellMessage(json({ type: "badge", count: -1 })).ok).toBe(
      false,
    );
    expect(
      parsePageToShellMessage(json({ type: "badge", count: 1.5 })).ok,
    ).toBe(false);
  });

  it("refuses any external link that is not http or https", () => {
    for (const url of [
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "file:///etc/passwd",
      "omnyo://settings",
      "not a url",
    ]) {
      expect(
        parsePageToShellMessage(json({ type: "open-external", url })).ok,
        url,
      ).toBe(false);
    }

    expect(
      parsePageToShellMessage(
        json({ type: "open-external", url: "https://example.com/docs" }),
      ).ok,
    ).toBe(true);
  });

  it("applies the same rule to a share url", () => {
    expect(
      parsePageToShellMessage(
        json({
          type: "request",
          id: "r1",
          request: { kind: "share", payload: { url: "javascript:alert(1)" } },
        }),
      ).ok,
    ).toBe(false);
  });

  it("requires a share to carry text or a url", () => {
    expect(
      parsePageToShellMessage(
        json({
          type: "request",
          id: "r1",
          request: { kind: "share", payload: { title: "Omnyo" } },
        }),
      ).ok,
    ).toBe(false);
  });
});

describe("parseShellToPageEvent", () => {
  it("accepts in-app navigation paths including queries", () => {
    for (const path of [
      "/",
      "/projects/p1/threads/thr_1",
      "/?initialPrompt=hello",
    ]) {
      expect(parseShellToPageEvent({ type: "navigate", path })).toEqual({
        type: "navigate",
        path,
      });
      expect(parseAppPath(path)).toBe(path);
    }

    expect(parseShellToPageEvent({ type: "background" })).toEqual({
      type: "background",
    });
  });

  it("validates native keyboard lifecycle events", () => {
    for (const phase of [
      "will-show",
      "did-show",
      "will-hide",
      "did-hide",
    ] as const) {
      expect(
        parseShellToPageEvent({
          type: "keyboard",
          phase,
          height: 300,
          durationMs: 250,
        }),
      ).toEqual({
        type: "keyboard",
        phase,
        height: 300,
        durationMs: 250,
      });
    }

    expect(
      parseNativeShellHandshake({
        ...handshake,
        capabilities: [...handshake.capabilities, "keyboard"],
      })?.capabilities,
    ).toContain("keyboard");

    for (const invalid of [
      { type: "keyboard", phase: "moving", height: 300, durationMs: 250 },
      { type: "keyboard", phase: "will-show", height: -1, durationMs: 250 },
      { type: "keyboard", phase: "will-show", height: 4001, durationMs: 250 },
      { type: "keyboard", phase: "will-show", height: 300, durationMs: 5001 },
      {
        type: "keyboard",
        phase: "will-show",
        height: 300,
        durationMs: 250,
        extra: true,
      },
    ]) {
      expect(parseShellToPageEvent(invalid)).toBeNull();
    }
  });

  it("rejects external and malformed navigation requests", () => {
    for (const path of [
      "",
      "threads/thr_1",
      "//evil.example/",
      "https://evil.example/",
      "/\\evil.example/",
      "/\t/evil.example/",
      "/\n/evil.example/",
      "/\u0000evil.example/",
      "/".repeat(4097),
    ]) {
      expect(parseShellToPageEvent({ type: "navigate", path })).toBeNull();
      expect(parseAppPath(path)).toBeNull();
    }
  });
});

describe("parseNativeShellHandshake", () => {
  it("keeps optional iOS font-scale fields and rejects invalid sizes", () => {
    const updated = { ...handshake, fontScale: 1.941 };
    expect(parseNativeShellHandshake(updated)).toEqual(updated);
    expect(
      parseNativeShellHandshake({ ...updated, fontScale: 4.1 }),
    ).toBeNull();
    expect(parseShellToPageEvent({ type: "font-scale", scale: 1.941 })).toEqual(
      {
        type: "font-scale",
        scale: 1.941,
      },
    );
    expect(
      parseShellToPageEvent({ type: "font-scale", scale: 0.1 }),
    ).toBeNull();
  });

  it("accepts the handshake the shell injects", () => {
    expect(parseNativeShellHandshake(handshake)).toEqual(handshake);

    const android = {
      ...handshake,
      platform: "android",
      androidVersionCode: 4,
    };

    expect(parseNativeShellHandshake(android)).toEqual(android);

    for (const androidVersionCode of [0, -1, 1.5, "4"]) {
      expect(
        parseNativeShellHandshake({ ...android, androidVersionCode }),
      ).toBeNull();
    }
  });

  it("reads a malformed or absent bridge as no bridge", () => {
    expect(parseNativeShellHandshake(undefined)).toBeNull();
    expect(parseNativeShellHandshake({})).toBeNull();
    expect(
      parseNativeShellHandshake({ ...handshake, safeArea: { top: 1 } }),
    ).toBeNull();
    expect(
      parseNativeShellHandshake({ ...handshake, capabilities: ["teleport"] }),
    ).toBeNull();
  });
});
