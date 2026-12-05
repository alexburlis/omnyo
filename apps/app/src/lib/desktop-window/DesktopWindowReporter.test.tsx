// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DesktopWindowReporter } from "./DesktopWindowReporter";
import { useWindowVibrancyAttribute } from "@/components/layout/useWindowVibrancyAttribute";

const state = vi.hoisted(() => ({
  platform: "macos",
  focused: true as boolean | undefined,
  accent: null as { accent: string; selection: string } | null,
  vibrant: true,
}));

vi.mock("@/hooks/useDesktopWindowState", () => ({
  useDesktopWindowState: () => ({
    isFullScreen: false,
    isFocused: state.focused,
    systemAccent: state.accent,
  }),
}));

vi.mock("@/lib/omnyo-desktop", () => ({
  getOmnyoDesktopInfo: () => ({
    platform: state.platform,
    windowVibrancy: state.vibrant,
  }),
}));

function Probe({ framed }: { framed: boolean }) {
  useWindowVibrancyAttribute(framed);

  return null;
}

afterEach(() => {
  cleanup();
  state.platform = "macos";
  state.focused = true;
  state.accent = null;
  state.vibrant = true;
});

describe("desktop page state", () => {
  it("clears vibrancy when the shell turns compact and on unmount", () => {
    const view = render(<Probe framed />);
    expect(document.documentElement.dataset.windowVibrancy).toBe("sidebar");
    view.rerender(<Probe framed={false} />);
    expect(document.documentElement.dataset.windowVibrancy).toBeUndefined();
    view.rerender(<Probe framed />);
    view.unmount();
    expect(document.documentElement.dataset.windowVibrancy).toBeUndefined();
  });
  it("publishes user variables separately from inactive-state tokens", () => {
    state.focused = false;
    state.accent = { accent: "#123456", selection: "#234567" };
    const view = render(<DesktopWindowReporter />);
    const root = document.documentElement;
    expect(root.dataset.windowFocused).toBe("false");
    expect(root.style.getPropertyValue("--system-accent-user")).toBe("#123456");
    expect(root.style.getPropertyValue("--system-accent")).toBe("");
    view.unmount();
    expect(root.dataset.windowFocused).toBeUndefined();
    expect(root.style.getPropertyValue("--system-accent-user")).toBe("");
  });
  it("ignores an older desktop without focus state", () => {
    state.focused = undefined;
    render(<DesktopWindowReporter />);
    expect(document.documentElement.dataset.windowFocused).toBeUndefined();
  });
  it("keeps other platforms out of the accent bridge", () => {
    state.platform = "windows";
    render(<DesktopWindowReporter />);
    expect(document.documentElement.dataset.windowFocused).toBeUndefined();
  });
});
