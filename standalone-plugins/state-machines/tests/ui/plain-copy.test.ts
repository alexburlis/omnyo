import { describe, expect, it } from "vitest";

import {
  decisionHint,
  delegatedExternalWriteOwner,
  explainFailureText,
  formatConfigValue,
  formatPlainValue,
  isMeaningfulRuntimeValue,
  parseDisplayJson,
  summarizeAgentModels,
  summarizeConfigValues,
} from "../../src/ui/attention/plain-copy.js";
import { lifecyclePresentation } from "../../src/ui/data/projection.js";
import { createSentryAutoSolveDraft } from "../../templates/index.js";

describe("plain-copy helpers", () => {
  it("translates known provider and preflight failures into plain English", () => {
    const modelErr = explainFailureText(
      "CAPABILITY_UNAVAILABLE: selected model or reasoning level unavailable",
      { kind: "uncertain" },
    );

    expect(modelErr.headline).toBe("Couldn't confirm whether this step ran");
    expect(modelErr.nextStep).toBeNull();
    expect(modelErr.technicalDetail).toContain("CAPABILITY_UNAVAILABLE");

    const capErr = explainFailureText("CAPABILITY_UNAVAILABLE: missing provider binary");
    expect(capErr.headline).toBe("Required capability isn't available");
    expect(capErr.nextStep).toContain("Edit draft");

    const keyErr = explainFailureText("Session is not authenticated with hardware keys");
    expect(keyErr.headline).toBe("Provider needs hardware-key sign-in");

    const cyberErr = explainFailureText("Request flagged for possible cybersecurity risk");
    expect(cyberErr.headline).toBe("Blocked by provider safety filter");

    const quotaWithReset = explainFailureText("You hit your usage limit. Try again at 18:30 UTC.");
    expect(quotaWithReset.headline).toBe("Provider usage limit reached");
    expect(quotaWithReset.summary).toContain("18:30 UTC");

    const quotaNoReset = explainFailureText("Usage limit reached");
    expect(quotaNoReset.headline).toBe("Provider usage limit reached");

    const timeoutErr = explainFailureText("Request timed out waiting for tool", {
      outcome: "timed-out",
    });

    expect(timeoutErr.headline).toBe("Step timed out");

    const emptyUncertain = explainFailureText("", { kind: "uncertain" });
    expect(emptyUncertain.headline).toBe("Couldn't confirm whether this step ran");

    const detailUncertain = explainFailureText("Lost spawn reply", { kind: "uncertain" });
    expect(detailUncertain.summary).toContain("checking the worker automatically");
    expect(detailUncertain.technicalDetail).toBe("Lost spawn reply");
    expect(detailUncertain.nextStep).toBeNull();

    const emptyGeneric = explainFailureText("", { stateTitle: "Replicate bug" });
    expect(emptyGeneric.headline).toBe("Replicate bug stopped");
  });

  it("formats decision hints, config values, runtime filtering, and delegated write owners", () => {
    expect(decisionHint({ name: "reconcile", targetTitle: null }, "uncertain")).toBeNull();
    expect(decisionHint({ name: "retry", targetTitle: "Replicate bug" })).toBe(
      "Moves to Replicate bug",
    );
    expect(decisionHint({ name: "skip", targetTitle: null })).toBeNull();

    expect(parseDisplayJson('"draft-pr"')).toBe("draft-pr");
    expect(parseDisplayJson("not json")).toBeUndefined();

    expect(formatConfigValue("requireReproduction", true)).toBe("Enabled");
    expect(formatConfigValue("requireReproduction", false)).toBe("Disabled");
    expect(formatConfigValue("targetBranch", "")).toBe("Default");
    expect(formatConfigValue("dailyLimit", 5)).toBe("5");
    expect(formatConfigValue("unknown", null)).toBe("Not set");

    expect(formatPlainValue("OMNYO-23", '"OMNYO-23"')).toBe("OMNYO-23");
    expect(formatPlainValue(undefined, '"raw"')).toBe('"raw"');

    expect(isMeaningfulRuntimeValue("", '""')).toBe(false);
    expect(isMeaningfulRuntimeValue(0, "0")).toBe(false);
    expect(isMeaningfulRuntimeValue(false, "false")).toBe(false);
    expect(isMeaningfulRuntimeValue("OMNYO-23", '"OMNYO-23"')).toBe(true);
    expect(isMeaningfulRuntimeValue(true, "true")).toBe(true);
    expect(isMeaningfulRuntimeValue(42, "42")).toBe(true);

    const draft = createSentryAutoSolveDraft({
      machineId: "mch_test",
      environmentId: "env_test",
      defaultExecution: { providerId: "codex", model: "gpt-6.3-astra", reasoningLevel: "high" },
    });

    const configRows = summarizeConfigValues(draft);
    expect(
      configRows.some((row) => row.key === "deliveryMode" && row.label === "Delivery mode"),
    ).toBe(true);

    const modelRows = summarizeAgentModels(draft.states);
    expect(modelRows).toHaveLength(3);
    expect(modelRows[0]).toMatchObject({ providerId: "codex", model: "gpt-6.3-astra" });

    const createPr = draft.states.find((state) => state.id === "create-pr");
    expect(createPr ? delegatedExternalWriteOwner(createPr) : null).toBe("sentry");
    const repro = draft.states.find((state) => state.id === "reproduce");
    expect(repro ? delegatedExternalWriteOwner(repro) : null).toBeNull();
  });

  it("maps running lifecycle phases into truthful labels", () => {
    expect(lifecyclePresentation("running", false, "uncertain")).toEqual({
      label: "Blocked · outcome unknown",
      tone: "attention",
    });
    expect(lifecyclePresentation("running", false, "needs-person")).toEqual({
      label: "Waiting for you",
      tone: "attention",
    });
    expect(lifecyclePresentation("running", false, "waiting")).toEqual({
      label: "Watching",
      tone: "success",
    });
    expect(lifecyclePresentation("running", false, "executing")).toEqual({
      label: "Running",
      tone: "success",
    });
  });
});
