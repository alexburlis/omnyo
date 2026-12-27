import { describe, expect, it } from "vitest";
import { CONTEXT_ROUTE_POLICIES } from "../../src/services/threads/context-routes.js";

describe("CONTEXT_ROUTE_POLICIES", () => {
  it("enforces explicit discriminated-union invariants across every route", () => {
    for (const [providerId, policy] of Object.entries(CONTEXT_ROUTE_POLICIES)) {
      switch (policy.status) {
        case "promoted":
          expect(policy.deterministicBudgetPassed, providerId).toBe(true);
          expect(policy.liveTrialPassed, providerId).toBe(true);
          expect(policy.discoveryStrategy, providerId).not.toBe("static-full");
          break;
        case "unproven":
          expect(policy.liveTrialPassed, providerId).toBe(false);
          expect(policy.blocker.trim().length, providerId).toBeGreaterThan(0);
          break;
        case "compat-only":
          expect(policy.liveTrialPassed, providerId).toBe(false);
          expect(policy.discoveryStrategy, providerId).toBe("static-full");
          expect(policy.blocker.trim().length, providerId).toBeGreaterThan(0);
          break;
        default: {
          const exhaustive: never = policy;
          throw new Error(`Unhandled policy status: ${String(exhaustive)}`);
        }
      }
    }
  });

  it("keeps acp-antigravity promoted with lazy-mcp and keeps pi/acp-opencode explicitly blocked", () => {
    expect(CONTEXT_ROUTE_POLICIES["acp-antigravity"]).toMatchObject({
      status: "promoted",
      discoveryStrategy: "lazy-mcp",
      deterministicBudgetPassed: true,
      liveTrialPassed: true,
    });

    expect(CONTEXT_ROUTE_POLICIES.pi).toMatchObject({
      status: "unproven",
      discoveryStrategy: "lookup-activation",
      liveTrialPassed: false,
    });

    expect(CONTEXT_ROUTE_POLICIES["acp-opencode"]).toMatchObject({
      status: "unproven",
      discoveryStrategy: "lookup-activation",
      liveTrialPassed: false,
    });
  });
});
