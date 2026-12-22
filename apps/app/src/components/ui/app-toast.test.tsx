// @vitest-environment jsdom

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppToastContent } from "./app-toast";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AppToastContent", () => {
  it("switches a visible toast between desktop and safe-area widths", () => {
    const viewport = Object.assign(new EventTarget(), { matches: false });
    const matchMedia = vi.fn(() => viewport);
    vi.stubGlobal("matchMedia", matchMedia);

    const { container } = render(
      <AppToastContent title="Saved" tone="success" />,
    );

    const surface = container.querySelector("[data-app-toast-surface]");
    expect(surface?.matches(".lg-toast-root[data-lg-refraction='soft']")).toBe(
      true,
    );

    const desktop = "w-[var(--width,320px)]";

    const narrow =
      "w-[calc(100vw-32px-env(safe-area-inset-left)-env(safe-area-inset-right))]";

    expect(matchMedia).toHaveBeenCalledWith("(width < 600px)");
    expect(surface?.classList.contains(desktop)).toBe(true);
    act(() => {
      viewport.matches = true;
      viewport.dispatchEvent(new Event("change"));
    });
    expect(surface?.classList.contains(narrow)).toBe(true);
    expect(surface?.classList.contains(desktop)).toBe(false);
    act(() => {
      viewport.matches = false;
      viewport.dispatchEvent(new Event("change"));
    });
    expect(surface?.classList.contains(desktop)).toBe(true);
    expect(surface?.classList.contains(narrow)).toBe(false);
  });

  it("wraps titles and descriptions while keeping actions available", () => {
    render(
      <AppToastContent
        action={{ label: "View log", onClick: vi.fn() }}
        cancel={{ label: "Dismiss", onClick: vi.fn() }}
        description="A deliberately long detail that can wrap"
        title="A deliberately long visual bell title that can wrap"
        tone="error"
      />,
    );

    expect(
      screen
        .getByText("A deliberately long visual bell title that can wrap")
        .closest(".overflow-y-auto"),
    ).not.toBeNull();
    expect(
      screen
        .getByText("A deliberately long detail that can wrap")
        .closest(".overflow-y-auto"),
    ).not.toBeNull();
    expect(
      screen
        .getByRole("button", { name: "View log" })
        .parentElement?.classList.contains("flex-wrap"),
    ).toBe(true);
    expect(
      screen.getByRole("button", { name: "View log" }).className,
    ).toContain("bg-state-hover");
    expect(
      screen.getByRole("button", { name: "Dismiss" }).className,
    ).not.toContain("underline");
    expect(
      screen.getByRole("button", { name: "Dismiss notification" }),
    ).toBeDefined();
  });

  it("uses the working-status loading glyph", () => {
    const { container } = render(
      <AppToastContent title="Creating commit" tone="loading" />,
    );

    expect(container.querySelector('[data-icon="Loading"]')).not.toBeNull();
  });

  it("neutralizes Sonner margins on custom toast icons", () => {
    const { container } = render(
      <AppToastContent title="Thread archived" tone="success" />,
    );

    expect(
      container.querySelector<SVGElement>('[data-icon="CircleCheck"]')?.style
        .margin,
    ).toBe("0px");
    expect(
      container.querySelector<SVGElement>('[data-icon="X"]')?.style.margin,
    ).toBe("0px");
  });

  it("dismisses from the visible close control", () => {
    const onDismiss = vi.fn();
    render(
      <AppToastContent
        onDismiss={onDismiss}
        title="Plugin settings saved"
        tone="success"
      />,
    );

    screen.getByRole("button", { name: "Dismiss notification" }).click();

    expect(onDismiss).toHaveBeenCalledOnce();
  });
});
