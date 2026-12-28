import { describe, expect, it } from "vitest";
import {
  antigravityLoginRequestSchema,
  antigravityLoginResultSchema,
} from "../src/antigravity-login.js";

const attemptId = "829a6edd-38d1-401a-8c3d-ecbd1c28437f";

describe("Antigravity login", () => {
  it("only accepts a single bounded code on submit", () => {
    for (const action of ["start", "cancel"]) {
      const request = { action, attemptId };
      expect(antigravityLoginRequestSchema.parse(request)).toEqual(request);
    }

    const submit = { action: "submit", attemptId };
    expect(
      antigravityLoginRequestSchema.parse({ ...submit, code: " 4/test-code " }),
    ).toEqual({ ...submit, code: "4/test-code" });

    for (const request of [
      { action: "start", attemptId: "bad-id" },
      { action: "start", attemptId, code: "fixture" },
      { action: "cancel", attemptId, code: "fixture" },
      { ...submit, code: "" },
      { ...submit, code: "fixture\nother" },
      { ...submit, code: "fixture\u0000" },
      { ...submit, code: "fixture" + "x".repeat(4096) },
    ]) {
      const result = antigravityLoginRequestSchema.safeParse(request);
      expect(result.success).toBe(false);
      expect(result.error?.message).not.toContain("fixture");
    }
  });

  it("only accepts Google authorization challenges and closed status responses", () => {
    const url = "https://accounts.google.com/o/oauth2/v2/auth?state=fixture";
    const challenge = { status: "challenge", url };
    expect(antigravityLoginResultSchema.parse(challenge)).toEqual(challenge);
    expect(
      antigravityLoginResultSchema.parse({
        ...challenge,
        url: url.replace("v2/", ""),
      }),
    ).toEqual({ ...challenge, url: url.replace("v2/", "") });

    for (const result of [
      { status: "ready", url },
      { status: "failed", error: "fixture" },
      { status: "challenge" },
      { ...challenge, url: url.replace("https:", "http:") },
      { ...challenge, url: url.replace(".com", ".com.evil.test") },
      { ...challenge, url: url.replace(".com", ".com:1234") },
      { ...challenge, url: url.replace("//", "//user@") },
      { ...challenge, url: url.replace("v2/auth", "redirect") },
      { ...challenge, url: url.split("?")[0] },
      { ...challenge, url: url + "#fragment" },
    ]) {
      expect(antigravityLoginResultSchema.safeParse(result).success).toBe(
        false,
      );
    }
  });
});
