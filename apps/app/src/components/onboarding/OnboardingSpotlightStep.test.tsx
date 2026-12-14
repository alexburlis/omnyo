// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ONBOARDING_STEPS } from "./onboarding-model";
import { OnboardingSpotlightStep } from "./OnboardingSpotlightStep";

const { query, open, drag } = vi.hoisted(() => ({
  query: vi.fn(),
  open: vi.fn(),
  drag: vi.fn(),
}));

vi.mock("@/hooks/queries/macos-spotlight-queries", () => ({
  useHostMacosSpotlight: query,
  useMacosSpotlightActions: () => ({
    actionState: { status: "idle" },
    canOpenSpotlightSettings: true,
    canDragSpotlightFolders: true,
    openSpotlightSettings: open,
    startSpotlightFoldersDrag: drag,
  }),
}));

const props = {
  hostId: "this-mac",
  chrome: {
    compact: false,
    reserveMacosTrafficLights: false,
    steps: ONBOARDING_STEPS,
    previousStep: "permissions" as const,
    onSelectStep: vi.fn(),
    onSkipAll: vi.fn(),
  },
  onBack: vi.fn(),
  onSkip: vi.fn(),
  onContinue: vi.fn(),
};

const refetch = vi.fn();

function status(readable = true, excluded = false) {
  return {
    refetch,
    data: {
      indexingState: "enabled",
      exclusionsReadable: readable,
      recommendedFolders: [
        { label: "~/projects", category: "code" },
        { label: "~/Documents", category: "omnyo" },
        { label: "~/worktrees", category: "worktrees" },
        { label: "~/.omnyo", category: "omnyo" },
        { label: "~/.npm", category: "caches" },
      ].map((folder) => ({
        ...folder,
        path: folder.label.replace("~", "/Users/test"),
        excluded,
      })),
    },
  };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}

it("skips without opening Settings or dragging", () => {
  query.mockReturnValue(status());
  render(<OnboardingSpotlightStep {...props} />);
  click("Skip for now");
  expect(props.onSkip).toHaveBeenCalledOnce();
  expect(open).not.toHaveBeenCalled();
  expect(drag).not.toHaveBeenCalled();
});

it("drags only chosen local folders and stops refreshing on verification", () => {
  vi.useFakeTimers();
  query.mockReturnValue(status());
  const view = render(<OnboardingSpotlightStep {...props} />);
  expect(query).toHaveBeenCalledWith("this-mac");
  click("Review folders");
  expect(screen.getAllByRole("checkbox")).toHaveLength(2);
  const optional = screen.getByRole("checkbox", { name: "~/.npm" });
  expect(optional.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(optional);
  click("Open System Settings");
  expect(open).toHaveBeenCalledOnce();
  fireEvent.dragStart(screen.getByTestId("macos-spotlight-drag-tile"));
  expect(drag).toHaveBeenCalledWith(["/Users/test/.omnyo", "/Users/test/.npm"]);
  vi.advanceTimersByTime(3100);
  expect(refetch).toHaveBeenCalledOnce();
  query.mockReturnValue(status(true, true));
  view.rerender(<OnboardingSpotlightStep {...props} />);
  expect(screen.getByText(/excludes all selected/)).toBeTruthy();
  vi.advanceTimersByTime(6000);
  expect(refetch).toHaveBeenCalledOnce();
  click("Continue");
  expect(props.onContinue).toHaveBeenCalledOnce();
});

it("never treats a saved list as live verification", () => {
  query.mockReturnValue(status(false, true));
  render(<OnboardingSpotlightStep {...props} />);
  click("Review folders");
  click("Open System Settings");
  fireEvent.dragStart(screen.getByTestId("macos-spotlight-drag-tile"));
  expect(drag).toHaveBeenCalledWith(["/Users/test/.omnyo"]);
  expect(screen.getByText(/can’t read the privacy list/)).toBeTruthy();
  click("Continue");
  expect(props.onContinue).toHaveBeenCalledOnce();
});

it("leaves disabled indexing alone", () => {
  const snapshot = status();
  snapshot.data.indexingState = "disabled";
  query.mockReturnValue(snapshot);
  render(<OnboardingSpotlightStep {...props} />);
  click("Continue");
  expect(open).not.toHaveBeenCalled();
});
