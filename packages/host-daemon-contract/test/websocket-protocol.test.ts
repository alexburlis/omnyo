import { describe, expect, it } from "vitest";
import {
  buildHostDaemonWebSocketProtocols,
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
