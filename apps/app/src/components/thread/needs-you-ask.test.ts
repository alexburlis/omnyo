import { describe, expect, it } from "vitest";
import { classifyNeedsYouAsk, cleanNeedsYouText } from "./needs-you-ask";

describe("cleanNeedsYouText", () => {
  it("strips markdown links, inline code, emphasis, and Needs you prefix", () => {
    expect(
      cleanNeedsYouText(
        "Needs you:\n  Check **the [guide](/Users/alex/.omnyo/SKILL.md)** and `config`.",
      ),
    ).toBe("Check the guide and config.");
  });
});

describe("classifyNeedsYouAsk", () => {
  it("extracts an exact approval reply from the Img1 ask without extra text", () => {
    expect(
      classifyNeedsYouAsk(
        "Approve deleting the verified base-model download and old Claude telemetry.",
      ),
    ).toEqual({
      kind: "approve",
      label: "Approve",
      exactReply:
        "Approved: deleting the verified base-model download and old Claude telemetry.",
    });
  });

  it("handles Confirm and Approve verb variants", () => {
    expect(
      classifyNeedsYouAsk("Confirm deploying build 212 to TestFlight."),
    ).toEqual({
      kind: "approve",
      label: "Confirm",
      exactReply: "Confirmed: deploying build 212 to TestFlight.",
    });
    expect(
      classifyNeedsYouAsk("Confirm that you want to reset staging DB"),
    ).toEqual({
      kind: "approve",
      label: "Confirm",
      exactReply: "Confirmed: reset staging DB.",
    });
    expect(
      classifyNeedsYouAsk("Authorize rotating the production key."),
    ).toEqual({
      kind: "approve",
      label: "Approve",
      exactReply: "Approved: rotating the production key.",
    });
    expect(
      classifyNeedsYouAsk("Allow migrating the leftover records."),
    ).toEqual({
      kind: "approve",
      label: "Approve",
      exactReply: "Approved: migrating the leftover records.",
    });
    expect(
      classifyNeedsYouAsk("Grant permission to update the DNS zone."),
    ).toEqual({
      kind: "approve",
      label: "Approve",
      exactReply: "Approved: update the DNS zone.",
    });
    expect(classifyNeedsYouAsk("OK to delete the stale branch?")).toEqual({
      kind: "approve",
      label: "Approve",
      exactReply: "Approved: delete the stale branch.",
    });
    expect(classifyNeedsYouAsk("Go ahead with the release cut.")).toEqual({
      kind: "approve",
      label: "Approve",
      exactReply: "Approved: the release cut.",
    });
    expect(classifyNeedsYouAsk("Go ahead and publish the package.")).toEqual({
      kind: "approve",
      label: "Approve",
      exactReply: "Approved: publish the package.",
    });
  });

  it("allows quoted choice words inside an unambiguous approval target", () => {
    expect(
      classifyNeedsYouAsk('Approve renaming "foo or bar" in config.'),
    ).toEqual({
      kind: "approve",
      label: "Approve",
      exactReply: 'Approved: renaming "foo or bar" in config.',
    });
  });

  it("falls back to Reply for choices, ambiguity, contractions with choices, vague asks, and info requests", () => {
    for (const ask of [
      "Approve deleting X or keep it?",
      "Confirm whether to deploy",
      "Approve option A or option B.",
      "Choose S1 or S2",
      "Confirm deleting the user's cache or don't.",
      "Approve.",
      "Provide the API key",
      "Paste the signed token",
      "",
    ]) {
      expect(classifyNeedsYouAsk(ask)).toEqual({
        kind: "reply",
        label: "Reply",
      });
    }
  });

  it("recognizes manual physical or external steps without offering Done on questions", () => {
    expect(
      classifyNeedsYouAsk(
        "Connect your AirPods Max for the live recording and playback check.",
      ),
    ).toEqual({
      kind: "manual",
      label: "Done",
      exactReply:
        "Done: Connect your AirPods Max for the live recording and playback check.",
    });
    expect(classifyNeedsYouAsk("Sign in to Apple Developer in Dia.")).toEqual({
      kind: "manual",
      label: "Done",
      exactReply: "Done: Sign in to Apple Developer in Dia.",
    });
    expect(classifyNeedsYouAsk("Connect your AirPods Max?")).toEqual({
      kind: "reply",
      label: "Reply",
    });
  });
});
