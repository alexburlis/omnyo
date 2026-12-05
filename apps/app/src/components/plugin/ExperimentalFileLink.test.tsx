// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ContextType } from "react";
import { NativeMenuBridgeContext } from "@omnyo/shared-ui/context-menu";
import { MemoryRouter } from "react-router-dom";
import { RouteNavigationProvider } from "@/components/ui/app-route-anchor";
import { AppNavigationHostProvider } from "@/lib/app-navigation-host";
import { ExperimentalFileLink } from "./ExperimentalFileLink";

vi.mock("@/hooks/useResolvedLiveFileTarget", () => ({
  useResolvedLiveFileTarget: () => ({ status: "unavailable" }),
}));

vi.mock("@/hooks/useLocalOpenTargets", () => ({
  useLocalOpenTargets: () => ({
    isLoading: false,
    canOpenPreferredFileTarget: false,
    fileOpenTargets: [],
  }),
}));

vi.mock("@/lib/plugin-frontend-lazy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/plugin-frontend-lazy")>()),
  activatePluginDeferredSurface: vi.fn(),
}));

vi.mock("@/lib/plugin-slots", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/plugin-slots")>()),
  usePluginSlots: () => ({ fileOpeners: [] }),
}));

afterEach(cleanup);

const target = {
  kind: "workspace" as const,
  environmentId: "env_1",
  path: "src/example.ts",
};

describe("ExperimentalFileLink", () => {
  it("sends ordinary activation to the shared preview host", () => {
    const openFilePreview = vi.fn(() => true);
    render(
      <MemoryRouter>
        <RouteNavigationProvider>
          <AppNavigationHostProvider capabilities={{ openFilePreview }}>
            <ExperimentalFileLink
              target={target}
              location={{ kind: "line", line: 12, column: 4 }}
            >
              example.ts:12
            </ExperimentalFileLink>
          </AppNavigationHostProvider>
        </RouteNavigationProvider>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("link", { name: "example.ts:12" }));
    expect(openFilePreview).toHaveBeenCalledWith({
      target,
      location: { kind: "line", line: 12, column: 4 },
    });
  });

  it("leaves modifier clicks native", () => {
    const openFilePreview = vi.fn(() => true);
    render(
      <MemoryRouter>
        <AppNavigationHostProvider capabilities={{ openFilePreview }}>
          <ExperimentalFileLink target={target}>
            example.ts
          </ExperimentalFileLink>
        </AppNavigationHostProvider>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole("link", { name: "example.ts" }), {
      metaKey: true,
    });
    expect(openFilePreview).not.toHaveBeenCalled();
  });

  it("uses a scheme-safe href for a valid scheme-like file name", () => {
    const openFilePreview = vi.fn(() => true);
    render(
      <MemoryRouter>
        <AppNavigationHostProvider capabilities={{ openFilePreview }}>
          <ExperimentalFileLink target={{ ...target, path: "vscode:foo" }}>
            vscode:foo
          </ExperimentalFileLink>
        </AppNavigationHostProvider>
      </MemoryRouter>,
    );
    const link = screen.getByRole("link", { name: "vscode:foo" });
    expect(link.getAttribute("href")).toBe("./vscode%3Afoo");

    fireEvent.click(link);
    expect(openFilePreview).toHaveBeenCalledWith({
      target: { ...target, path: "vscode:foo" },
      location: null,
    });
  });

  it("renders a malformed target supplied across a JavaScript boundary as inert", () => {
    const openFilePreview = vi.fn(() => true);
    render(
      <MemoryRouter>
        <AppNavigationHostProvider capabilities={{ openFilePreview }}>
          <ExperimentalFileLink target={{ ...target, path: "../secret" }}>
            invalid
          </ExperimentalFileLink>
        </AppNavigationHostProvider>
      </MemoryRouter>,
    );
    const invalid = screen.getByText("invalid");
    expect(screen.queryByRole("link", { name: "invalid" })).toBeNull();
    expect(invalid.getAttribute("href")).toBeNull();
    fireEvent.click(invalid);
    expect(openFilePreview).not.toHaveBeenCalled();
  });

  it("renders a path with an unpaired UTF-16 surrogate as inert", () => {
    const openFilePreview = vi.fn(() => true);
    render(
      <MemoryRouter>
        <AppNavigationHostProvider capabilities={{ openFilePreview }}>
          <ExperimentalFileLink
            target={{ ...target, path: String.fromCharCode(0xd800) }}
          >
            invalid Unicode
          </ExperimentalFileLink>
        </AppNavigationHostProvider>
      </MemoryRouter>,
    );
    const invalid = screen.getByText("invalid Unicode");
    expect(screen.queryByRole("link", { name: "invalid Unicode" })).toBeNull();
    expect(invalid.getAttribute("href")).toBeNull();
    fireEvent.click(invalid);
    expect(openFilePreview).not.toHaveBeenCalled();
  });
});

it("collects the complete file menu on its first open without a loading placeholder", async () => {
  type Bridge = NonNullable<ContextType<typeof NativeMenuBridgeContext>>;

  const openFilePreview = vi.fn(() => true);
  const reportError = vi.fn();

  const show = vi.fn<Bridge["show"]>(async ({ items }) => {
    expect(items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "item", label: "Copy file path" }),
        expect.objectContaining({
          type: "item",
          label: "Open externally",
          enabled: false,
        }),
      ]),
    );
    expect(
      items.some(
        (item) => item.type !== "separator" && item.label.includes("Loading"),
      ),
    ).toBe(false);

    return (
      items.find(
        (item) => item.type === "item" && item.label === "Open preview",
      )?.id ?? null
    );
  });

  render(
    <MemoryRouter>
      <AppNavigationHostProvider capabilities={{ openFilePreview }}>
        <NativeMenuBridgeContext.Provider
          value={{ show, reportError, navigate: vi.fn() }}
        >
          <ExperimentalFileLink target={target}>
            First file menu
          </ExperimentalFileLink>
        </NativeMenuBridgeContext.Provider>
      </AppNavigationHostProvider>
    </MemoryRouter>,
  );
  fireEvent.contextMenu(screen.getByRole("link", { name: "First file menu" }));
  await waitFor(() =>
    expect(openFilePreview).toHaveBeenCalledWith({ target, location: null }),
  );
  expect(show).toHaveBeenCalledOnce();
  expect(reportError).not.toHaveBeenCalled();
  expect(screen.queryByRole("menu")).toBeNull();
});
