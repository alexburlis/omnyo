import { describe, expect, it } from "vitest";
import {
  formatAcpModelDisplayName,
  formatGeminiModelSlug,
} from "../src/gemini-model-names.js";

describe("formatGeminiModelSlug", () => {
  it("formats Antigravity orchestrator slugs", () => {
    expect(formatGeminiModelSlug("antigravity-orchestrator")).toBe(
      "Orchestrator",
    );
    expect(formatGeminiModelSlug("gemini-pro-orchestrator")).toBe(
      "Orchestrator",
    );
    expect(formatGeminiModelSlug("gemini-pro-orchestrator-neon")).toBe(
      "Orchestrator (Neon)",
    );
    expect(formatGeminiModelSlug("gemini-pro-orchestrator-argon")).toBe(
      "Orchestrator (Argon)",
    );
  });

  it("formats Gemini and Auto Gemini slugs", () => {
    expect(formatGeminiModelSlug("gemini-4-neon")).toBe("Gemini 4 Neon");
    expect(formatGeminiModelSlug("gemini-3.8-flash")).toBe("Gemini 3.8 Flash");
    expect(formatGeminiModelSlug("gemini-2.5-pro")).toBe("Gemini 2.5 Pro");
    expect(formatGeminiModelSlug("gemini-2.5-flash-lite")).toBe(
      "Gemini 2.5 Flash Lite",
    );
    expect(formatGeminiModelSlug("auto-gemini-3")).toBe("Auto (Gemini 3)");
    expect(formatGeminiModelSlug("auto-gemini-2.5")).toBe("Auto (Gemini 2.5)");
  });

  it("formats preview, experimental, and latest qualifier tags", () => {
    expect(formatGeminiModelSlug("gemini-3-pro-preview")).toBe(
      "Gemini 3 Pro (Preview)",
    );
    expect(formatGeminiModelSlug("gemini-2.5-flash-preview-05-20")).toBe(
      "Gemini 2.5 Flash (Preview 05-20)",
    );
    expect(formatGeminiModelSlug("gemini-2.5-pro-exp")).toBe(
      "Gemini 2.5 Pro (Exp)",
    );
    expect(formatGeminiModelSlug("gemini-2.5-pro-latest")).toBe(
      "Gemini 2.5 Pro (Latest)",
    );
  });

  it("returns null for non-Gemini models, empty strings, or paths", () => {
    expect(formatGeminiModelSlug("")).toBeNull();
    expect(formatGeminiModelSlug("gpt-5.4")).toBeNull();
    expect(formatGeminiModelSlug("claude-opus-5-5")).toBeNull();
    expect(formatGeminiModelSlug("google/gemini-2.5-pro")).toBeNull();
    expect(formatGeminiModelSlug("Gemini 4 Neon")).toBeNull();
  });
});

describe("formatAcpModelDisplayName", () => {
  it("prettifies missing or slug-identical raw names for Gemini models", () => {
    expect(formatAcpModelDisplayName("gemini-2.5-pro", undefined)).toBe(
      "Gemini 2.5 Pro",
    );
    expect(formatAcpModelDisplayName("gemini-2.5-pro", "gemini-2.5-pro")).toBe(
      "Gemini 2.5 Pro",
    );
    expect(
      formatAcpModelDisplayName(
        "gemini-pro-orchestrator-neon",
        "gemini-pro-orchestrator-neon",
      ),
    ).toBe("Orchestrator (Neon)");
  });

  it("preserves non-Gemini slugs and existing human-readable names", () => {
    expect(formatAcpModelDisplayName("gpt-5.4", undefined)).toBe("gpt-5.4");
    expect(
      formatAcpModelDisplayName("claude-opus-5-5", "claude-opus-5-5"),
    ).toBe("claude-opus-5-5");
    expect(
      formatAcpModelDisplayName(
        "gemini-pro-orchestrator",
        "Orchestrator (Carbon)",
      ),
    ).toBe("Orchestrator (Carbon)");
    expect(formatAcpModelDisplayName("gemini-4-neon", "Gemini 4 Neon")).toBe(
      "Gemini 4 Neon",
    );
  });
});
