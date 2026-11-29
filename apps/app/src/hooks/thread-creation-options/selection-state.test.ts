import { describe, expect, it } from "vitest";
import { formatModelLabel } from "./selection-state";

describe("formatModelLabel", () => {
  it("prettifies Gemini and Antigravity model slugs", () => {
    expect(formatModelLabel("antigravity-orchestrator")).toBe("Orchestrator");
    expect(formatModelLabel("gemini-pro-orchestrator")).toBe("Orchestrator");
    expect(formatModelLabel("gemini-pro-orchestrator-neon")).toBe(
      "Orchestrator (Neon)",
    );
    expect(formatModelLabel("gemini-pro-orchestrator-argon")).toBe(
      "Orchestrator (Argon)",
    );
    expect(formatModelLabel("auto-gemini-3")).toBe("Auto (Gemini 3)");
    expect(formatModelLabel("auto-gemini-2.5")).toBe("Auto (Gemini 2.5)");
    expect(formatModelLabel("gemini-4-neon")).toBe("Gemini 4 Neon");
    expect(formatModelLabel("gemini-3.8-flash")).toBe("Gemini 3.8 Flash");
    expect(formatModelLabel("gemini-2.5-pro")).toBe("Gemini 2.5 Pro");
    expect(formatModelLabel("gemini-2.5-flash-lite")).toBe(
      "Gemini 2.5 Flash Lite",
    );
    expect(formatModelLabel("gemini-3-pro-preview")).toBe(
      "Gemini 3 Pro (Preview)",
    );
    expect(formatModelLabel("gemini-2.5-flash-preview-05-20")).toBe(
      "Gemini 2.5 Flash (Preview 05-20)",
    );
    expect(formatModelLabel("gemini-2.5-pro-exp")).toBe("Gemini 2.5 Pro (Exp)");
    expect(formatModelLabel("gemini-2.5-pro-latest")).toBe(
      "Gemini 2.5 Pro (Latest)",
    );
  });

  it("keeps existing formatting for non-Gemini slugs and already-formatted labels", () => {
    expect(formatModelLabel("gpt-5.4")).toBe("GPT-5.4");
    expect(formatModelLabel("gpt-5.6-sol")).toBe("GPT-5.6-Sol");
    expect(formatModelLabel("o3")).toBe("o3");
    expect(formatModelLabel("Gemini 4 Neon")).toBe("Gemini 4 Neon");
    expect(formatModelLabel("GPT-OSS 120B")).toBe("GPT-OSS 120B");
  });
});
