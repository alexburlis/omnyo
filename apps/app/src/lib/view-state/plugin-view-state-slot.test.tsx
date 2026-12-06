// @vitest-environment jsdom

import type { ReactNode } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { JsonValue } from "@omnyo/plugin-sdk";
import { PluginContext } from "@/components/plugin/plugin-context";
import { usePluginViewStateSlot } from "./plugin-view-state-slot";
import {
  resetViewStateStoreForTest,
  useViewStateSlot,
} from "./use-view-state-slot";

function isZoom(value: JsonValue): value is { zoom: number } {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    typeof value.zoom === "number"
  );
}

function isAnything(value: unknown): value is unknown {
  return value !== undefined;
}

function wrapperFor(pluginId: string) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <MemoryRouter initialEntries={["/plugins/canvas/p/proj_1"]}>
        <PluginContext.Provider value={pluginId}>
          {children}
        </PluginContext.Provider>
      </MemoryRouter>
    );
  };
}

beforeEach(() => {
  sessionStorage.clear();
  resetViewStateStoreForTest();
});

afterEach(cleanup);

it("keeps each plugin's slots apart from other plugins and from Omnyo", () => {
  const canvas = renderHook(() => usePluginViewStateSlot("camera", isZoom), {
    wrapper: wrapperFor("canvas"),
  });

  act(() => canvas.result.current.write({ zoom: 2 }));
  expect(canvas.result.current.read()).toEqual({ zoom: 2 });

  const other = renderHook(() => usePluginViewStateSlot("camera", isZoom), {
    wrapper: wrapperFor("tasks"),
  });

  expect(other.result.current.read()).toBeNull();

  const host = renderHook(() => useViewStateSlot("camera", isAnything), {
    wrapper: wrapperFor("canvas"),
  });

  expect(host.result.current.read()).toBeNull();
});

it("reads a snapshot the plugin's guard rejects as null", () => {
  const canvas = renderHook(() => usePluginViewStateSlot("camera", isZoom), {
    wrapper: wrapperFor("canvas"),
  });

  const loose = renderHook(
    () =>
      usePluginViewStateSlot(
        "camera",
        (value: JsonValue): value is JsonValue => value !== null,
      ),
    { wrapper: wrapperFor("canvas") },
  );

  act(() => loose.result.current.write({ scale: 2 }));
  expect(canvas.result.current.read()).toBeNull();
});
