import { describe, expect, it } from "vitest";
import {
  buildHostDaemonWebSocketProtocols,
  hostDaemonDaemonWsMessageSchema,
  hasHostDaemonWebSocketProtocol,
} from "../src/index.js";

describe("host daemon websocket subprotocol negotiation", () => {
  it("offers the canonical subprotocol", () => {
    expect(buildHostDaemonWebSocketProtocols()).toEqual([
      "omnyo-host-daemon.v1",
    ]);
  });

  it.each([
    ["a canonical-only daemon", "omnyo-host-daemon.v1"],
    [
      "a multi-protocol header containing canonical",
      "other, omnyo-host-daemon.v1",
    ],
  ])("accepts %s", (_label, header) => {
    expect(hasHostDaemonWebSocketProtocol(header)).toBe(true);
  });

  it.each([
    undefined,
    "",
    "other-protocol",
    "bb-host-daemon.v1",
    "bb-host-daemon.v2",
  ])("refuses %s", (header) => {
    expect(hasHostDaemonWebSocketProtocol(header)).toBe(false);
  });
});

it("accepts legacy display-only exits and rejects incomplete terminal receipts", () => {
  const message = {
    type: "terminal.exited",
    terminalId: "term",
    closeReason: "process-exit",
    exitCode: 0,
  };

  expect(hostDaemonDaemonWsMessageSchema.parse(message)).toEqual(message);
  expect(
    hostDaemonDaemonWsMessageSchema.safeParse({
      ...message,
      observedExit: { generation: 1 },
    }).success,
  ).toBe(false);
});
