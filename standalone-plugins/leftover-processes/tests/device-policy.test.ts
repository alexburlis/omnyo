import { expect, it } from "vitest";
import { CRITICAL_DEVICE_MIN_GRACE_MS, decideDevice, type DeviceFacts } from "../device-policy";

const minute = 60000;

const clean: DeviceFacts = { idleSince: 0, lastCheck: 25 * minute, hold: null, grace: 30 * minute };

it("needs continuous observations and an entire grace period", () => {
  expect(decideDevice(clean, 30 * minute - 1).eligible).toBe(false);
  expect(decideDevice(clean, 30 * minute).eligible).toBe(true);

  for (const lastCheck of [null, 31 * minute, 20 * minute])
    expect(decideDevice({ ...clean, lastCheck }, 30 * minute).idleSince).toBe(30 * minute);
});

it.each([
  "pair",
  "unknown",
  "viewer",
  "keep",
  "client",
  "open-work",
  "active",
  "boot-change",
  "incomplete",
])("resets on %s", (hold) => {
  expect(decideDevice({ ...clean, hold }, 30 * minute)).toMatchObject({
    idleSince: null,
    eligible: false,
    reason: hold,
  });
});

it("enforces a 5-minute default floor and allows a 3-minute floor under critical pressure", () => {
  const shortGrace: DeviceFacts = {
    idleSince: 0,
    lastCheck: 4 * minute,
    hold: null,
    grace: 2 * minute,
  };

  expect(decideDevice(shortGrace, 5 * minute - 1).eligible).toBe(false);
  expect(decideDevice(shortGrace, 5 * minute).eligible).toBe(true);
  expect(
    decideDevice(
      { ...shortGrace, lastCheck: 2 * minute, minGraceMs: CRITICAL_DEVICE_MIN_GRACE_MS },
      3 * minute,
    ).eligible,
  ).toBe(true);
});
