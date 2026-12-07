// @vitest-environment jsdom

import { useLayoutEffect, useRef, useState } from "react";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { ExperimentalSidebarFooterCardProps } from "@omnyo/plugin-sdk";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it } from "vitest";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";
import { MobileBottomRail } from "./MobileBottomRail";

afterEach(() => {
  cleanup();
  resetPluginSlotStoreForTest();
});

describe("MobileBottomRail", () => {
  it("renders only the settings and actions row, with no server row above it", () => {
    render(
      <MemoryRouter>
        <MobileBottomRail settings={<button type="button">Settings</button>}>
          <button type="button">Action</button>
        </MobileBottomRail>
      </MemoryRouter>,
    );

    const rail = screen.getByTestId("sidebar-bottom-rail");

    expect(rail.children).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Settings" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Action" })).toBeDefined();
    expect(screen.queryByTestId("sidebar-native-server")).toBeNull();
  });

  it("mounts usage, live status, and sidebar-region cards inside the single bottom rail", () => {
    function PlacementCard({
      label,
      experimental_placement,
    }: ExperimentalSidebarFooterCardProps & { label: string }) {
      return <span>{`${label}:${experimental_placement ?? "none"}`}</span>;
    }

    function SidebarRegionProbe({
      experimental_placement,
    }: ExperimentalSidebarFooterCardProps) {
      const probeRef = useRef<HTMLSpanElement>(null);
      const [inSidebarRegion, setInSidebarRegion] = useState(false);

      useLayoutEffect(() => {
        setInSidebarRegion(
          (probeRef.current?.closest('[data-footer-region="sidebar"]') ??
            null) !== null,
        );
      }, []);

      return (
        <span ref={probeRef}>
          {`task-manager:${experimental_placement ?? "none"}:${String(inSidebarRegion)}`}
        </span>
      );
    }

    setPluginSlotRegistrations(
      "omnyo--account-usage",
      makePluginRegistrationSet({
        sidebarFooterCards: [
          {
            id: "usage",
            component: (props) => <PlacementCard label="usage" {...props} />,
          },
        ],
      }),
    );
    setPluginSlotRegistrations(
      "chat-topics",
      makePluginRegistrationSet({
        sidebarFooterCards: [
          {
            id: "live",
            component: (props) => <PlacementCard label="live" {...props} />,
          },
          {
            id: "tag-filter",
            component: SidebarRegionProbe,
          },
        ],
      }),
    );

    render(
      <MemoryRouter>
        <MobileBottomRail settings={<button type="button">Settings</button>}>
          <button type="button">Action</button>
        </MobileBottomRail>
      </MemoryRouter>,
    );

    const rail = screen.getByTestId("sidebar-bottom-rail");
    const actions = rail.querySelector("[data-mobile-rail-actions]");

    expect(rail.children).toHaveLength(1);
    expect(actions).not.toBeNull();
    expect(within(rail).getByText("usage:footer")).toBeDefined();
    expect(within(rail).getByText("live:footer")).toBeDefined();
    expect(
      within(actions as HTMLElement).getByText("task-manager:footer:true"),
    ).toBeDefined();
    expect(
      within(actions as HTMLElement).getByRole("button", { name: "Action" }),
    ).toBeDefined();
  });
});
