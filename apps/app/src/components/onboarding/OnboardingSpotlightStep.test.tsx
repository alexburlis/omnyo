// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ONBOARDING_STEPS } from "./onboarding-model";
import { OnboardingSpotlightStep } from "./OnboardingSpotlightStep";

const { query, open, drag, dismiss, verify } = vi.hoisted(() => ({
  query: vi.fn(),
  open: vi.fn(),
  drag: vi.fn(),
  dismiss: vi.fn(),
  verify: vi.fn(),
}));

vi.mock("@/hooks/queries/macos-spotlight-queries", () => ({
  useHostMacosSpotlight: query,
  useMacosSpotlightActions: () => ({
    actionState: { status: "idle" },
    canOpenSpotlightSettings: true,
    canDragSpotlightFolders: true,
    openSpotlightSettings: open,
    dismissHelper: dismiss,
    verifySpotlight: verify,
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
  click("Skip");
  expect(props.onSkip).toHaveBeenCalledOnce();
  expect(open).not.toHaveBeenCalled();
  expect(drag).not.toHaveBeenCalled();
});

it("allows setup to continue when the local daemon rejects the onboarding query", () => {
  query.mockReturnValue({ ...status(), isError: true, isFetching: false });
  render(<OnboardingSpotlightStep {...props} />);
  expect(screen.getByText(/Couldn’t check folders/)).toBeTruthy();
  click("Continue");
  expect(props.onContinue).toHaveBeenCalledOnce();
  expect(open).not.toHaveBeenCalled();
  expect(verify).not.toHaveBeenCalled();
  expect(refetch).not.toHaveBeenCalled();
});

it("shows grouped folders immediately, supports expanding, and stops refreshing on verification", () => {
  vi.useFakeTimers();
  query.mockReturnValue(status());
  const view = render(<OnboardingSpotlightStep {...props} />);
  expect(query).toHaveBeenCalledWith("this-mac", { onboarding: true });
  expect(screen.getByText("Keep Spotlight fast")).toBeTruthy();
  expect(screen.getAllByRole("checkbox")).toHaveLength(2);
  const omnyoGroup = screen.getByRole("checkbox", { name: "Omnyo" });
  expect(omnyoGroup.getAttribute("aria-checked")).toBe("true");

  const cacheGroup = screen.getByRole("checkbox", {
    name: "Package & build caches",
  });

  expect(cacheGroup.getAttribute("aria-checked")).toBe("false");

  fireEvent.click(
    screen.getByRole("button", { name: "Show Package & build caches folders" }),
  );
  const optional = screen.getByRole("checkbox", { name: "~/.npm" });
  expect(optional.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(optional);
  expect(cacheGroup.getAttribute("aria-checked")).toBe("true");

  click("Exclude 2 folders");
  expect(open).toHaveBeenCalledExactlyOnceWith([
    "/Users/test/.omnyo",
    "/Users/test/.npm",
  ]);
  expect(screen.queryByTestId("macos-spotlight-drag-tile")).toBeNull();
  click("Show drag tile");
  expect(open).toHaveBeenCalledTimes(2);
  expect(open).toHaveBeenLastCalledWith([
    "/Users/test/.omnyo",
    "/Users/test/.npm",
  ]);
  vi.advanceTimersByTime(3100);
  expect(refetch).toHaveBeenCalledOnce();
  query.mockReturnValue(status(true, true));
  view.rerender(<OnboardingSpotlightStep {...props} />);
  expect(
    screen.getByText(/Spotlight now excludes your selected folders/),
  ).toBeTruthy();
  expect(dismiss).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(6000);
  expect(refetch).toHaveBeenCalledOnce();
  click("Continue");
  expect(props.onContinue).toHaveBeenCalledOnce();
});

it("never treats a saved list as live verification", () => {
  query.mockReturnValue(status(false, true));
  render(<OnboardingSpotlightStep {...props} />);
  click("Exclude 1 folder");
  expect(open).toHaveBeenCalledWith(["/Users/test/.omnyo"]);
  expect(screen.getByRole("button", { name: "Check list" })).toBeTruthy();
  expect(verify).not.toHaveBeenCalled();
  click("Continue");
  expect(props.onContinue).toHaveBeenCalledOnce();
});

it("recovers from an initially unreadable list after returning from Settings", () => {
  vi.useFakeTimers();
  query.mockReturnValue(status(false));
  const view = render(<OnboardingSpotlightStep {...props} />);
  click("Exclude 1 folder");
  window.dispatchEvent(new Event("focus"));
  expect(dismiss).toHaveBeenCalledOnce();
  expect(refetch).toHaveBeenCalledOnce();
  query.mockReturnValue(status(true, true));
  view.rerender(<OnboardingSpotlightStep {...props} />);
  expect(
    screen.getByText(/Spotlight now excludes your selected folders/),
  ).toBeTruthy();
  vi.advanceTimersByTime(6000);
  expect(refetch).toHaveBeenCalledOnce();
});

it("requests a single check only on explicit approval and never verifies partial results", async () => {
  verify
    .mockResolvedValueOnce("cancelled")
    .mockResolvedValueOnce("missing")
    .mockResolvedValueOnce("verified");
  query.mockReturnValue(status(false));
  render(<OnboardingSpotlightStep {...props} />);
  click("Exclude 1 folder");
  window.dispatchEvent(new Event("focus"));
  expect(verify).not.toHaveBeenCalled();
  const button = "Check list";
  click(button);
  expect(await screen.findByText(/Check cancelled/)).toBeTruthy();
  click(button);
  expect(await screen.findByText(/Some folders are missing/)).toBeTruthy();
  click(button);
  expect(
    await screen.findByText(/Spotlight now excludes your selected folders/),
  ).toBeTruthy();
  expect(verify).toHaveBeenCalledWith(["/Users/test/.omnyo"]);
  expect(verify).toHaveBeenCalledTimes(3);
});

it("leaves disabled indexing alone", () => {
  const snapshot = status();
  snapshot.data.indexingState = "disabled";
  query.mockReturnValue(snapshot);
  render(<OnboardingSpotlightStep {...props} />);
  click("Continue");
  expect(open).not.toHaveBeenCalled();
});
