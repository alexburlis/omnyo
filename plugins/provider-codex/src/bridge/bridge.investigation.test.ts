import { expect, it, vi } from "vitest";
import { runConfinedAsk } from "./protected-ask.js";

const digest = "a".repeat(64);

const request = {
  model: "model",
  role: "Review the selected failure",
  question: "review selected log",
  sources: [],
  control: { kind: "sandbox" as const, workspaceNetworkAccess: false },
  executionConfinement: {
    kind: "private-ask" as const,
    operationId: "ed34de03-5536-466a-adc1-ab3a5db71c6a",
    manifestDigest: digest,
    hostId: "mac",
    identity: "directory",
    investigation: {
      kind: "approved-edit" as const,
      operationId: "one",
      intentDigest: digest,
      head: "b".repeat(40),
      wallMs: 120000,
    },
  },
};

it("keeps the model read-only even when the host may apply an approved edit", async () => {
  const start = vi.fn(async () => ({ threadId: "fresh" }));
  const turn = vi.fn(async () => "result");
  const transport = { verify: () => true as const, start, turn };
  expect(await runConfinedAsk(transport, request)).toBe("result");
  expect(start).toHaveBeenCalledWith(
    expect.objectContaining({
      sandbox: "read-only",
      approvalPolicy: "never",
      ephemeral: true,
      dynamicTools: [],
      config: expect.objectContaining({
        "features.shell_tool": false,
        "agents.enabled": false,
      }),
    }),
  );
  expect(turn).toHaveBeenCalledWith(
    expect.objectContaining({
      threadId: "fresh",
      sandboxPolicy: { type: "readOnly", networkAccess: false },
      approvalPolicy: "never",
    }),
  );

  for (const control of [
    {
      kind: "profile" as const,
      workspaceAllowed: true,
      fullAccessAllowed: true,
      workspaceProfile: "broad",
    },
    { ...request.control, workspaceNetworkAccess: true },
  ])
    await expect(
      runConfinedAsk(transport, { ...request, control }),
    ).rejects.toThrow("read-only");
  await expect(
    runConfinedAsk(transport, {
      ...request,
      executionConfinement: {
        ...request.executionConfinement,
        manifestDigest: "c".repeat(64),
      },
    }),
  ).rejects.toThrow();
  const verify = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
  await expect(
    runConfinedAsk({ ...transport, verify }, request),
  ).rejects.toThrow("isolated");
  expect(start).toHaveBeenCalledTimes(2);
  expect(turn).toHaveBeenCalledTimes(1);
});
