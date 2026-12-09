import { describe, expect, it } from "vitest";
import { recordTelemetryEventRequestSchema } from "../src/api/system.js";

describe("onboarding telemetry events", () => {
  it.each([
    "onboarding_step_reached",
    "onboarding_step_completed",
    "onboarding_step_skipped",
  ])("accepts %s for the chats step", (name) => {
    const event = {
      name,
      properties: { step: "chats", entry: "first_run" },
    };

    expect(recordTelemetryEventRequestSchema.parse(event)).toEqual(event);
  });

  it("accepts the permissions step", () => {
    const event = {
      name: "onboarding_step_reached",
      properties: { step: "permissions", entry: "first_run" },
    };

    expect(recordTelemetryEventRequestSchema.parse(event)).toEqual(event);
  });

  it("accepts the automations step", () => {
    const event = {
      name: "onboarding_step_reached",
      properties: { step: "automations", entry: "first_run" },
    };

    expect(recordTelemetryEventRequestSchema.parse(event)).toEqual(event);
  });

  it("accepts the team-chat and analytics steps", () => {
    for (const step of ["team-chat", "analytics"] as const) {
      const event = {
        name: "onboarding_step_reached",
        properties: { step, entry: "first_run" },
      };

      expect(recordTelemetryEventRequestSchema.parse(event)).toEqual(event);
    }
  });

  it("accepts view_opened, ui_feature_used, customizer_picked, and customizer_submitted", () => {
    const viewEvent = {
      name: "view_opened",
      properties: { view: "settings_general" },
    };

    expect(recordTelemetryEventRequestSchema.parse(viewEvent)).toEqual(
      viewEvent,
    );

    const uiFeature = {
      name: "ui_feature_used",
      properties: { feature: "split_view" },
    };

    expect(recordTelemetryEventRequestSchema.parse(uiFeature)).toEqual(
      uiFeature,
    );

    const picked = {
      name: "customizer_picked",
      properties: { route: "thread", element_tag: "button" },
    };

    expect(recordTelemetryEventRequestSchema.parse(picked)).toEqual(picked);

    const submitted = {
      name: "customizer_submitted",
      properties: {
        prompt: "Make the header spacing tighter",
        route: "thread",
        element_tag: "header",
        uses_custom_defaults: true,
      },
    };

    expect(recordTelemetryEventRequestSchema.parse(submitted)).toEqual(
      submitted,
    );
  });

  it("rejects unsafe or unknown extended telemetry payloads", () => {
    expect(
      recordTelemetryEventRequestSchema.safeParse({
        name: "view_opened",
        properties: { view: "threads/secret-slug" },
      }).success,
    ).toBe(false);

    expect(
      recordTelemetryEventRequestSchema.safeParse({
        name: "customizer_submitted",
        properties: {
          prompt: "Refine button",
          route: "thread",
          element_tag: "button",
          uses_custom_defaults: false,
          visibleText: "DOM text leak",
        },
      }).success,
    ).toBe(false);

    expect(
      recordTelemetryEventRequestSchema.safeParse({
        name: "customizer_submitted",
        properties: {
          prompt: "   ",
          route: "thread",
          element_tag: "button",
          uses_custom_defaults: false,
        },
      }).success,
    ).toBe(false);
  });

  it("rejects a step that is not part of the setup guide", () => {
    const result = recordTelemetryEventRequestSchema.safeParse({
      name: "onboarding_step_reached",
      properties: { step: "import", entry: "first_run" },
    });

    expect(result.success).toBe(false);
  });
});
