// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Provider, createStore } from "jotai";
import type { OmnyoDesktopBrowserApi } from "@omnyo/desktop-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrowserSettingsSectionContent } from "./BrowserSettingsSection";
import { LinkOpenBehaviorSetting } from "./LinkOpenBehaviorSetting";

vi.mock("@/components/ui/app-toast", () => ({
  appToast: { success: vi.fn(), error: vi.fn() },
}));

function makeDesktopBrowser(): OmnyoDesktopBrowserApi {
  const noop = () => undefined;

  return {
    attach: noop,
    detach: noop,
    navigate: noop,
    goBack: noop,
    goForward: noop,
    reload: noop,
    stop: noop,
    setBounds: noop,
    setVisible: noop,
    onState: () => noop,
    onOpenTab: () => noop,
  };
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe("LinkOpenBehaviorSetting", () => {
  it("toggles between in-app browser and external browser", () => {
    const onChange = vi.fn();

    render(
      <LinkOpenBehaviorSetting
        openLinksInAppBrowser={true}
        onOpenLinksInAppBrowserChange={onChange}
      />,
    );

    const group = screen.getByRole("radiogroup", {
      name: "Open web links in",
    });

    expect(group).toBeTruthy();

    const inAppRadio = screen.getByRole("radio", { name: "In-app browser" });

    const externalRadio = screen.getByRole("radio", {
      name: "External browser",
    });

    expect(inAppRadio.getAttribute("aria-checked")).toBe("true");
    expect(externalRadio.getAttribute("aria-checked")).toBe("false");

    fireEvent.click(externalRadio);
    expect(onChange).toHaveBeenCalledWith(false);
  });

  it("persists changes in BrowserSettingsSection when desktop browser is available", () => {
    const store = createStore();

    render(
      <Provider store={store}>
        <BrowserSettingsSectionContent desktopBrowser={makeDesktopBrowser()} />
      </Provider>,
    );

    expect(screen.getByText("Browser links")).toBeTruthy();

    fireEvent.click(screen.getByRole("radio", { name: "External browser" }));
    expect(window.localStorage.getItem("omnyo.openLinksInAppBrowser")).toBe(
      "false",
    );

    fireEvent.click(screen.getByRole("radio", { name: "In-app browser" }));
    expect(window.localStorage.getItem("omnyo.openLinksInAppBrowser")).toBe(
      "true",
    );
  });

  it("omits Links setting in BrowserSettingsSection when desktop browser is unavailable", () => {
    render(<BrowserSettingsSectionContent desktopBrowser={null} />);

    expect(
      screen.queryByRole("radiogroup", { name: "Open web links in" }),
    ).toBeNull();
  });
});
