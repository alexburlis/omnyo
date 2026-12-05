// @vitest-environment jsdom

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  nonblockingPluginInteraction,
  pendingInteraction,
} from "@/test/fixtures/pending-interactions";
import { ThreadWaitingLine } from "./ThreadWaitingLine";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("blocking chat status", () => {
  it("uses the provider display name and the interaction creation time, updating its age", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-04T12:00:00Z"));
    const interaction = pendingInteraction();
    render(
      <ThreadWaitingLine providerName="Codex" interactions={[interaction]} />,
    );
    const status = screen.getByRole("status");
    expect(status.textContent).toBe("Codex is waiting for you·2m ago");
    expect(status.querySelector("time")?.dateTime).toBe(
      new Date(interaction.createdAt).toISOString(),
    );
    expect(status.querySelector("[aria-hidden='true']")?.className).toContain(
      "size-1.5",
    );
    act(() => vi.advanceTimersByTime(60_000));
    expect(status.textContent).toContain("3m ago");
  });

  it("shows a required native question without inventing a timestamp", () => {
    render(
      <ThreadWaitingLine
        providerName="Claude Code"
        hasRequiredNativeQuestion
      />,
    );
    const status = screen.getByRole("status");
    expect(status.textContent).toBe("Claude Code is waiting for you");
    expect(status.querySelector("time")).toBeNull();
  });

  it("does not announce optional, answered or absent interactions", () => {
    render(
      <ThreadWaitingLine
        providerName="Codex"
        interactions={[
          nonblockingPluginInteraction(),
          pendingInteraction({ status: "resolved" }),
        ]}
      />,
    );
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("keeps the first blocking request's time while its answer is delivering", () => {
    const interaction = pendingInteraction({
      status: "resolving",
      createdAt: 1_000,
    });

    render(
      <ThreadWaitingLine
        providerName="Codex"
        interactions={[
          nonblockingPluginInteraction(),
          interaction,
          pendingInteraction({ createdAt: 2_000 }),
        ]}
      />,
    );
    expect(screen.getByRole("status").querySelector("time")?.dateTime).toBe(
      new Date(1_000).toISOString(),
    );
  });
});
