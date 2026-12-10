// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import {
  validateEnrolledReadGrant,
  ENROLLED_READ_GRANT_MAX_AGE_MS,
} from "./enrolled-read-grant";

const now = 100000000;

const origin = window.location.origin;

const scope = JSON.stringify([origin, "server"]);

const grant = {
  serverOrigin: origin,
  serverIdentity: "server",
  memberId: "member",
  runtimeId: "runtime",
  projectIds: ["project"],
  threadIds: ["thread"],
  issuedAt: now - 1000,
  expiresAt: now + 1000,
};

describe("native read grant validation", () => {
  it("accepts a current grant without renewing its timestamps", () => {
    expect(validateEnrolledReadGrant(grant, scope, now)).toEqual(grant);
  });
  it.each([
    { serverOrigin: "https://elsewhere.test" },
    { serverIdentity: "other" },
    { expiresAt: now },
    { issuedAt: now + 1 },
    { expiresAt: now + ENROLLED_READ_GRANT_MAX_AGE_MS },
  ])("rejects wrong or expired authority %j", (change) => {
    expect(
      validateEnrolledReadGrant({ ...grant, ...change }, scope, now),
    ).toBeNull();
  });
  it("fails closed without live native enrollment", () => {
    expect(validateEnrolledReadGrant(grant, null, now)).toBeNull();
  });
});
