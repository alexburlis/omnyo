import { describe, expect, it } from "vitest";
import { experimental_providerUsageSourceV1 } from "../provider-usage.js";
import { experimental_workflowModelV1 } from "../workflow-model.js";

describe("Omnyo 1.0.421 plugin services (1f1b790e1)", () => {
  it("accepts v1 inventory and measurement calls from released plugins", () => {
    const source = experimental_providerUsageSourceV1.usageSourceRpcContract;
    const list = source["provider-usage.v1.listResources"];
    const fetch = source["provider-usage.v1.getResource"];

    const resource = {
      id: "r",
      label: "Local",
      providerId: "codex",
      scope: { kind: "host", hostId: "h", hostName: "Local" },
    };

    expect(list.input.parse({})).toEqual({});
    expect(
      list.output.parse({ resources: [resource] }).resources,
    ).toMatchObject([{ ...resource, accountKey: null }]);

    for (const refresh of [true, false]) {
      const request = { resourceId: "r", refresh };
      expect(fetch.input.parse(request)).toMatchObject(request);
    }

    const measurement = {
      observedAt: null,
      usage: { status: "unauthenticated", accountEmail: null, planLabel: null },
    };

    expect(fetch.output.parse(measurement)).toMatchObject(measurement);
    expect(fetch.input.safeParse({ resourceId: "r" }).success).toBe(false);
  });

  it("accepts released workflow requests and both result variants", () => {
    const complete =
      experimental_workflowModelV1.contract.workflowModelComplete;

    const request = {
      hostId: "h",
      attemptId: "a",
      model: "m",
      prompt: "p",
      timeoutMs: 60000,
      maxOutputBytes: 65536,
    };

    expect(complete.input.parse(request)).toMatchObject(request);

    for (const result of [
      { ok: true, attemptId: "a", text: "finished" },
      { ok: false, attemptId: "a", message: "elapsed", code: "timeout" },
    ])
      expect(complete.output.parse(result)).toEqual(result);
    expect(
      complete.output.safeParse({ ok: true, attemptId: "a" }).success,
    ).toBe(false);
  });
});
