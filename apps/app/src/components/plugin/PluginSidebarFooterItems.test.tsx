// @vitest-environment jsdom
import { NativeMenuBridgeContext } from "@omnyo/shared-ui/context-menu";
import type { ContextType, ReactNode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Provider, createStore } from "jotai";
import {
  sidebarFooterOrderAtom,
  sidebarFooterHiddenAtom,
} from "@/components/sidebar/sidebarFooterPreferences";
import { SidebarFooterCustomize } from "@/components/sidebar/SidebarFooterCustomize";
import { SidebarFooterSettings } from "@/components/settings/SidebarFooterSettings";
import type {
  ExperimentalSidebarFooterActionContext,
  ExperimentalSidebarFooterDisclosureController,
} from "@omnyo/plugin-sdk";
import { MemoryRouter, useLocation } from "react-router-dom";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SidebarMenu, SidebarProvider } from "@/components/ui/sidebar.js";
import {
  resetPluginSlotStoreForTest,
  removePluginSlotRegistrations,
  setPluginSlotRegistrations,
  type PluginRegistrationSet,
} from "@/lib/plugin-slots";
import {
  resetPluginLogoStoreForTest,
  setPluginLogoUrls,
} from "@/lib/plugin-logos";
import {
  PluginSidebarFooterDisclosure,
  PluginSidebarFooterItems,
  usePluginSidebarFooterDisclosure,
} from "./PluginSidebarFooterItems";
import {
  collectPluginAppRegistrations,
  definePluginApp,
} from "@/lib/plugin-app-definition";

function registrationSet(
  overrides: Partial<PluginRegistrationSet>,
): PluginRegistrationSet {
  return {
    homepageSections: [],
    settingsSections: [],
    navPanels: [],
    threadPanelActions: [],
    sidebarFooterActions: [],
    fileOpeners: [],
    messageDirectives: [],
    ...overrides,
  };
}

function LocationProbe() {
  const location = useLocation();

  return (
    <output aria-label="Current path">
      {location.pathname}
      {location.hash}
    </output>
  );
}

function renderWithProviders(
  ui: ReactNode,
  store = createStore(),
  nativeBridge: ContextType<typeof NativeMenuBridgeContext> = null,
) {
  return render(
    <NativeMenuBridgeContext.Provider value={nativeBridge}>
      <Provider store={store}>
        <MemoryRouter>
          <TooltipProvider delayDuration={0}>
            <SidebarProvider>
              {ui}
              <LocationProbe />
            </SidebarProvider>
          </TooltipProvider>
        </MemoryRouter>
      </Provider>
    </NativeMenuBridgeContext.Provider>,
  );
}

function FooterHarness({
  onCustomize = () => {},
  builtInActions,
}: {
  onCustomize?: () => void;
  builtInActions?: Parameters<
    typeof PluginSidebarFooterItems
  >[0]["builtInActions"];
}) {
  const disclosure = usePluginSidebarFooterDisclosure();

  return (
    <>
      <PluginSidebarFooterDisclosure
        item={disclosure.activeItem}
        onDismiss={disclosure.dismiss}
      />
      <SidebarMenu>
        <PluginSidebarFooterItems
          onCustomize={onCustomize}
          activeDisclosureKey={disclosure.activeKey}
          onDisclosureCommand={disclosure.handleCommand}
          builtInActions={builtInActions}
        />
      </SidebarMenu>
    </>
  );
}

function openMore() {
  fireEvent.pointerDown(
    screen.getByRole("button", { name: "More footer actions" }),
    { button: 0, ctrlKey: false, pointerType: "mouse" },
  );
}

function UsageDisclosure({ dismiss }: { dismiss(): void }) {
  return (
    <div>
      <p>Provider usage content</p>
      <button type="button" onClick={dismiss}>
        Dismiss usage
      </button>
    </div>
  );
}

afterEach(() => {
  cleanup();
  resetPluginSlotStoreForTest();
  resetPluginLogoStoreForTest();
  vi.restoreAllMocks();
});

describe("PluginSidebarFooterItems", () => {
  it("cancels a keyboard reorder before Escape closes footer customization", async () => {
    const onDone = vi.fn();
    renderWithProviders(<SidebarFooterCustomize onDone={onDone} />);
    const handle = screen.getByRole("button", { name: "Reorder Mobile apps" });
    handle.focus();
    fireEvent.keyDown(handle, { key: " ", code: "Space" });
    await waitFor(() =>
      expect(handle.getAttribute("aria-pressed")).toBe("true"),
    );
    fireEvent.keyDown(handle, { key: "Escape", code: "Escape" });
    expect(onDone).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(handle.getAttribute("aria-pressed")).not.toBe("true"),
    );
    fireEvent.keyDown(handle, { key: "Escape", code: "Escape" });
    expect(onDone).toHaveBeenCalledOnce();
  });

  it("shares footer visibility controls across customize and settings", () => {
    setPluginSlotRegistrations(
      "example",
      collectPluginAppRegistrations(
        definePluginApp((app) => {
          for (const id of ["one", "two", "three"])
            app.experimental_sidebarFooter.register({
              kind: "action",
              id,
              label: `Action ${id}`,
              icon: "Zap",
              onActivate: vi.fn(),
            });
        }),
      ),
    );
    const store = createStore();
    store.set(sidebarFooterHiddenAtom, ["plugin:unloaded/action"]);
    renderWithProviders(<SidebarFooterCustomize onDone={() => {}} />, store);

    const toggle = (name: string) =>
      screen.getByRole("switch", { name: `Show ${name} in footer` });

    expect(toggle("Mobile apps").getAttribute("aria-checked")).toBe("true");
    fireEvent.click(toggle("Action two"));
    expect(store.get(sidebarFooterHiddenAtom)).toEqual([
      "plugin:unloaded/action",
      "plugin:example/two",
    ]);
    expect(toggle("Action two").getAttribute("aria-checked")).toBe("false");
    fireEvent.click(toggle("Action two"));
    expect(toggle("Action two").getAttribute("aria-checked")).toBe("true");
    expect(store.get(sidebarFooterHiddenAtom)).toEqual([
      "plugin:unloaded/action",
    ]);
  });

  it("hides the whole footer from More and shows it again", async () => {
    setPluginSlotRegistrations(
      "example",
      collectPluginAppRegistrations(
        definePluginApp((app) => {
          app.experimental_sidebarFooter.register({
            kind: "action",
            id: "action",
            label: "Run action",
            icon: "Zap",
            onActivate: vi.fn(),
          });
        }),
      ),
    );
    const store = createStore();
    store.set(sidebarFooterHiddenAtom, ["plugin:unloaded/action"]);
    renderWithProviders(<FooterHarness />, store);

    openMore();
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Hide footer" }),
    );
    expect(store.get(sidebarFooterHiddenAtom)).toEqual([
      "plugin:unloaded/action",
      "builtin:mobile",
      "plugin:example/action",
    ]);
    openMore();
    expect(
      await screen.findByRole("menuitem", { name: "Run action" }),
    ).toBeDefined();
    fireEvent.click(screen.getByRole("menuitem", { name: "Show footer" }));
    expect(store.get(sidebarFooterHiddenAtom)).toEqual([
      "plugin:unloaded/action",
    ]);
  });

  it("prefers the footer action icon over plugin branding", async () => {
    setPluginLogoUrls(
      new Map([
        [
          "remote",
          {
            displayName: "Remote",
            icon: "FileText",
            compactIconUrl: null,
            logoUrl: "/api/v1/plugins/remote/assets/logo?h=abc",
            logoDarkUrl: null,
            icons: new Map(),
          },
        ],
      ]),
    );
    setPluginSlotRegistrations(
      "remote",
      registrationSet({
        sidebarFooterActions: [
          {
            id: "open",
            title: "Remote",
            icon: "Smartphone",
            run: () => {},
          },
        ],
      }),
    );

    renderWithProviders(<FooterHarness />);
    openMore();
    expect(
      await screen.findByRole("menuitem", { name: "Remote" }),
    ).toBeDefined();
    expect(document.querySelector('[data-icon="FileText"]')).toBeNull();
    expect(document.querySelector('[data-icon="Smartphone"]')).not.toBeNull();
    expect(document.querySelector("img")).toBeNull();
  });

  it("contains a throwing run without breaking the sidebar", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    setPluginSlotRegistrations(
      "broken",
      registrationSet({
        sidebarFooterActions: [
          {
            id: "boom",
            title: "Boom",
            icon: "Zap",
            run: () => {
              throw new Error("nope");
            },
          },
        ],
      }),
    );

    renderWithProviders(<FooterHarness />);
    openMore();
    fireEvent.click(await screen.findByRole("menuitem", { name: "Boom" }));
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('sidebarFooterAction "boom" failed: nope'),
    );
  });

  it("opens plugin Settings", async () => {
    setPluginSlotRegistrations(
      "remote",
      registrationSet({
        sidebarFooterActions: [
          {
            id: "settings",
            title: "Remote settings",
            icon: "Settings",
            run: ({ openSettings }) => openSettings(),
          },
        ],
      }),
    );

    renderWithProviders(<FooterHarness />);
    openMore();
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Remote settings" }),
    );

    expect(screen.getByLabelText("Current path").textContent).toBe(
      "/settings/plugins/remote",
    );
  });

  it("runs a unified footer action with plugin-detail navigation", async () => {
    const onActivate = vi.fn(
      ({ openPluginDetails }: ExperimentalSidebarFooterActionContext) =>
        openPluginDetails(),
    );

    const definition = definePluginApp((app) => {
      app.experimental_sidebarFooter.register({
        kind: "action",
        id: "remote",
        label: "Remote access",
        icon: "Smartphone",
        onActivate,
      });
    });

    setPluginSlotRegistrations(
      "connect",
      collectPluginAppRegistrations(definition),
    );

    renderWithProviders(<FooterHarness />);
    openMore();
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Remote access" }),
    );

    expect(onActivate).toHaveBeenCalledOnce();
    expect(screen.getByLabelText("Current path").textContent).toBe(
      "/settings/plugins/connect",
    );
  });

  it("toggles and dismisses a disclosure accessibly", async () => {
    const definition = definePluginApp((app) => {
      app.experimental_sidebarFooter.register({
        kind: "disclosure",
        id: "usage",
        label: "Provider usage",
        icon: "ChartColumn",
        component: UsageDisclosure,
      });
    });

    setPluginLogoUrls(
      new Map([
        [
          "usage-plugin",
          {
            displayName: "Usage plugin",
            icon: "Beaker",
            compactIconUrl: null,
            logoUrl: null,
            logoDarkUrl: null,
            icons: new Map(),
          },
        ],
      ]),
    );
    setPluginSlotRegistrations(
      "usage-plugin",
      collectPluginAppRegistrations(definition),
    );

    renderWithProviders(<FooterHarness />);

    const more = screen.getByRole("button", { name: "More footer actions" });
    openMore();

    const item = await screen.findByRole("menuitem", {
      name: "Provider usage",
    });

    expect(document.querySelector('[data-icon="ChartColumn"]')).not.toBeNull();
    expect(document.querySelector('[data-icon="Beaker"]')).toBeNull();

    fireEvent.click(item);
    expect(screen.getByText("Provider usage content")).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Dismiss usage" }));
    expect(
      screen.getByText("Provider usage content").closest("[inert]"),
    ).not.toBeNull();
    await waitFor(() =>
      expect(screen.queryByText("Provider usage content")).toBeNull(),
    );
    expect(document.activeElement).toBe(more);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("keeps the tooltip closed when the More drawer returns focus after a touch dismissal", async () => {
    const definition = definePluginApp((app) => {
      app.experimental_sidebarFooter.register({
        kind: "disclosure",
        id: "usage",
        label: "Provider usage",
        icon: "ChartColumn",
        component: UsageDisclosure,
      });
    });

    setPluginSlotRegistrations(
      "usage-plugin",
      collectPluginAppRegistrations(definition),
    );

    renderWithProviders(<FooterHarness />);
    const more = screen.getByRole("button", { name: "More footer actions" });
    openMore();
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Provider usage" }),
    );
    expect(screen.getByText("Provider usage content")).toBeDefined();

    const dismissButton = screen.getByRole("button", { name: "Dismiss usage" });
    fireEvent.pointerDown(dismissButton, { pointerType: "touch" });
    fireEvent.pointerUp(dismissButton, { pointerType: "touch" });
    fireEvent.click(dismissButton);
    expect(document.activeElement).toBe(more);
    expect(screen.queryByRole("tooltip")).toBeNull();

    fireEvent.pointerDown(document.body, { pointerType: "touch" });
    fireEvent.pointerUp(document.body, { pointerType: "touch" });
    fireEvent.blur(more);
    more.focus();
    fireEvent.focus(more);

    expect(document.activeElement).toBe(more);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("lets the host coordinate disclosures from multiple plugins", async () => {
    let first: ExperimentalSidebarFooterDisclosureController | null = null;
    let second: ExperimentalSidebarFooterDisclosureController | null = null;

    const firstDefinition = definePluginApp((app) => {
      first = app.experimental_sidebarFooter.register({
        kind: "disclosure",
        id: "status",
        label: "First status",
        icon: "ChartColumn",
        component: () => <p>First content</p>,
      });
    });

    const secondDefinition = definePluginApp((app) => {
      second = app.experimental_sidebarFooter.register({
        kind: "disclosure",
        id: "status",
        label: "Second status",
        icon: "ChartColumn",
        component: () => <p>Second content</p>,
      });
    });

    setPluginSlotRegistrations(
      "first-plugin",
      collectPluginAppRegistrations(firstDefinition),
    );
    setPluginSlotRegistrations(
      "second-plugin",
      collectPluginAppRegistrations(secondDefinition),
    );
    renderWithProviders(<FooterHarness />);

    openMore();
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "First status" }),
    );
    expect(screen.getByText("First content")).toBeDefined();

    openMore();
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Second status" }),
    );
    expect(screen.queryByText("First content")).toBeNull();
    expect(screen.getByText("Second content")).toBeDefined();

    act(() => first!.close());
    expect(screen.getByText("Second content")).toBeDefined();

    act(() => {
      second!.open();
      first!.open();
    });
    expect(screen.getByText("First content")).toBeDefined();
    expect(screen.queryByText("Second content")).toBeNull();

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByText("First content")).toBeNull());
  });

  it("closes an open disclosure when hidden in appearance settings and keeps it openable from More", async () => {
    const definition = definePluginApp((app) => {
      app.experimental_sidebarFooter.register({
        kind: "disclosure",
        id: "usage",
        label: "Provider usage",
        icon: "ChartColumn",
        component: () => <p>Usage detail</p>,
      });
    });

    setPluginSlotRegistrations(
      "usage-plugin",
      collectPluginAppRegistrations(definition),
    );
    const store = createStore();
    const onCustomize = vi.fn();
    renderWithProviders(
      <>
        <FooterHarness onCustomize={onCustomize} />
        <SidebarFooterSettings />
      </>,
      store,
    );
    openMore();
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Customize footer" }),
    );
    await waitFor(() => expect(onCustomize).toHaveBeenCalledTimes(1));
    expect(screen.getByLabelText("Current path").textContent).toBe("/");

    openMore();
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Provider usage" }),
    );
    expect(screen.getByText("Usage detail")).toBeDefined();

    fireEvent.click(
      screen.getByRole("switch", { name: "Show Provider usage in footer" }),
    );
    await waitFor(() => expect(screen.queryByText("Usage detail")).toBeNull());
    expect(store.get(sidebarFooterHiddenAtom)).toEqual([
      "plugin:usage-plugin/usage",
    ]);

    openMore();
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Provider usage" }),
    );
    await screen.findByText("Usage detail");
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() =>
      expect(document.activeElement?.id).toBe("sidebar-footer-more"),
    );
    fireEvent.click(
      screen.getByRole("switch", { name: "Show Provider usage in footer" }),
    );
    expect(store.get(sidebarFooterHiddenAtom)).toEqual([]);
  });

  it("keeps hidden actions callable and preserves preferences across plugin reloads", async () => {
    const run = vi.fn();

    const registration = collectPluginAppRegistrations(
      definePluginApp((app) => {
        app.experimental_sidebarFooter.register({
          kind: "action",
          id: "action",
          label: "Run action",
          icon: "Zap",
          onActivate: run,
        });
      }),
    );

    setPluginSlotRegistrations("example", registration);
    const store = createStore();
    store.set(sidebarFooterHiddenAtom, ["plugin:example/action"]);
    store.set(sidebarFooterOrderAtom, [
      "plugin:missing/item",
      "plugin:example/action",
    ]);
    renderWithProviders(<FooterHarness />, store);
    openMore();
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Run action" }),
    );
    expect(run).toHaveBeenCalledTimes(1);
    act(() => removePluginSlotRegistrations("example"));
    expect(
      screen.getByRole("button", { name: "More footer actions" }),
    ).toBeDefined();
    act(() =>
      setPluginSlotRegistrations(
        "new-plugin",
        collectPluginAppRegistrations(
          definePluginApp((app) => {
            app.experimental_sidebarFooter.register({
              kind: "action",
              id: "new",
              label: "New action",
              icon: "Zap",
              onActivate: run,
            });
          }),
        ),
      ),
    );
    expect(screen.queryByRole("button", { name: "New action" })).toBeNull();
    act(() => setPluginSlotRegistrations("example", registration));
    expect(store.get(sidebarFooterHiddenAtom)).toEqual([
      "plugin:example/action",
    ]);
    expect(store.get(sidebarFooterOrderAtom)).toEqual([
      "plugin:missing/item",
      "plugin:example/action",
    ]);
  });

  it("keeps every action in More ordered for the phone bottom rail", async () => {
    const run = vi.fn();
    setPluginSlotRegistrations(
      "example",
      collectPluginAppRegistrations(
        definePluginApp((app) => {
          app.experimental_sidebarFooter.register({
            kind: "action",
            id: "action",
            label: "Run action",
            icon: "Zap",
            onActivate: run,
          });
        }),
      ),
    );
    const store = createStore();
    store.set(sidebarFooterOrderAtom, [
      "plugin:example/action",
      "builtin:settings",
      "builtin:mobile",
    ]);

    const view = renderWithProviders(
      <FooterHarness
        builtInActions={[
          { id: "mobile", href: "/settings/mobile", onActivate: run },
        ]}
      />,
      store,
    );

    expect(view.container.querySelectorAll("[data-footer-item]")).toHaveLength(
      0,
    );
    openMore();
    const items = await screen.findAllByRole("menuitem");
    expect(items.slice(0, 2).map((item) => item.textContent)).toEqual([
      "Run action",
      "Mobile apps",
    ]);
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Mobile apps" }),
    );
    expect(run).toHaveBeenCalledTimes(1);
  });
});

it("collects the real footer context menu and invokes Customize footer natively", async () => {
  setPluginSlotRegistrations(
    "native-proof",
    collectPluginAppRegistrations(
      definePluginApp((app) => {
        app.experimental_sidebarFooter.register({
          kind: "action",
          id: "proof",
          label: "Native footer",
          icon: "Zap",
          onActivate: vi.fn(),
        });
      }),
    ),
  );

  type Bridge = NonNullable<ContextType<typeof NativeMenuBridgeContext>>;

  const reportError = vi.fn();
  const onCustomize = vi.fn();

  const show = vi.fn<Bridge["show"]>(async ({ items }) => {
    expect(
      items.filter((item) => item.type === "item").map((item) => item.label),
    ).toEqual(["Customize footer"]);

    return (
      items.find(
        (item) => item.type === "item" && item.label === "Customize footer",
      )?.id ?? null
    );
  });

  renderWithProviders(
    <FooterHarness onCustomize={onCustomize} />,
    createStore(),
    { show, navigate: vi.fn(), reportError },
  );
  fireEvent.contextMenu(
    screen.getByRole("button", { name: "More footer actions" }),
  );
  await waitFor(() => expect(onCustomize).toHaveBeenCalledOnce());
  expect(show).toHaveBeenCalledOnce();
  expect(reportError).not.toHaveBeenCalled();
  expect(screen.queryByRole("menu")).toBeNull();
});
