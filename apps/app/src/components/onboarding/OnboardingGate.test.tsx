// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import {
  Tooltip,
  TooltipProvider,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import { defaultAppSettings, type AppSettings } from "@omnyo/domain";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Provider } from "jotai";
import { InterfaceDetailSetting } from "../settings/InterfaceDetailSetting";
import { OnboardingGate } from "./OnboardingGate";

const mocks = vi.hoisted(() => ({
  mutate: vi.fn(),
  memberMutate: vi.fn(),
  teamMeData: undefined as
    | {
        role: "owner" | "member";
        onboardingCompletedAt: number | null;
      }
    | undefined,
  teamMeFetching: false,
  useSystemConfig: vi.fn(),
}));

vi.mock("@/hooks/queries/system-queries", () => ({
  useSystemConfig: mocks.useSystemConfig,
}));

vi.mock("@/hooks/mutations/settings-mutations", () => ({
  useUpdateGeneralSettings: () => ({ mutate: mocks.mutate }),
}));

vi.mock("@/lib/team", () => ({
  TEAM_CHAT_PLUGIN_ID: "team-chat",
  TEAM_CHAT_ROUTE_PATH: "/plugins/team-chat/chat",
  useTeamMe: () => ({
    data: mocks.teamMeData,
    isFetching: mocks.teamMeFetching,
  }),
  useUpdateTeamMe: () => ({ mutate: mocks.memberMutate }),
}));

vi.mock("./OnboardingFlow", () => ({
  OnboardingFlow: ({
    initialStep,
    onClose,
  }: {
    initialStep: string;
    onClose: () => void;
  }) => (
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" onClick={onClose}>
          Setup guide at {initialStep}
        </button>
      </TooltipTrigger>
    </Tooltip>
  ),
}));

const COMPLETED_AT = "2026-10-01T00:00:00.000Z";

function configWith(settings: Partial<AppSettings>) {
  mocks.useSystemConfig.mockReturnValue({
    data: { generalSettings: { ...defaultAppSettings, ...settings } },
    isError: false,
  });
}

function renderGate() {
  const view = render(
    <OnboardingGate>
      <div>App shell</div>
    </OnboardingGate>,
    { wrapper: TooltipProvider },
  );

  return { view };
}

beforeEach(() => {
  window.localStorage.clear();
  mocks.teamMeData = undefined;
  mocks.teamMeFetching = false;
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("OnboardingGate", () => {
  it("shows progress while the setup guide module loads", async () => {
    configWith({ onboardingCompletedAt: null });
    renderGate();

    expect(screen.getByRole("status").textContent).toBe("Opening Omnyo…");
    expect(await screen.findByText("Setup guide at account")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it.each([
    [null, null, "Minimalist"],
    [null, "detailed", "Detailed"],
    [COMPLETED_AT, null, "Detailed"],
    [COMPLETED_AT, "minimalist", "Minimalist"],
  ] as const)(
    "initializes detail for completion %s and preference %s",
    async (onboardingCompletedAt, saved, choice) => {
      if (saved) localStorage.setItem("omnyo.interfaceDetail", saved);
      configWith({ onboardingCompletedAt });
      render(
        <Provider>
          <TooltipProvider>
            <InterfaceDetailSetting />
            <OnboardingGate>App shell</OnboardingGate>
          </TooltipProvider>
        </Provider>,
      );
      expect(
        await screen.findByText(
          onboardingCompletedAt ? "App shell" : "Setup guide at account",
        ),
      ).toBeTruthy();
      expect(
        screen.getByRole<HTMLInputElement>("radio", { name: choice }).checked,
      ).toBe(true);
    },
  );

  it("shows the setup guide instead of the app on a server that has never been set up", async () => {
    configWith({ onboardingCompletedAt: null });

    renderGate();

    expect(await screen.findByText("Setup guide at account")).toBeTruthy();
    expect(screen.queryByText("App shell")).toBeNull();
  });

  it("renders the app untouched once setup has been finished", () => {
    configWith({ onboardingCompletedAt: COMPLETED_AT });

    renderGate();

    expect(screen.getByText("App shell")).toBeTruthy();
    expect(screen.queryByText(/Setup guide/u)).toBeNull();
  });

  it("records completion and reveals the app when first-run setup closes", async () => {
    configWith({ onboardingCompletedAt: null, streamerMode: true });
    renderGate();

    fireEvent.click(await screen.findByText("Setup guide at account"));

    expect(screen.getByText("App shell")).toBeTruthy();
    expect(mocks.mutate).toHaveBeenCalledTimes(1);
    const written = mocks.mutate.mock.calls[0]?.[0] as AppSettings;
    expect(written).toMatchObject({
      streamerMode: true,
      onboardingProgress: null,
    });
    expect(Number.isNaN(Date.parse(written.onboardingCompletedAt ?? ""))).toBe(
      false,
    );
  });

  it("rolls back to the setup guide if persisting completion fails", async () => {
    configWith({ onboardingCompletedAt: null });
    renderGate();

    fireEvent.click(await screen.findByText("Setup guide at account"));
    expect(screen.getByText("App shell")).toBeTruthy();

    const options = mocks.mutate.mock.calls[0]?.[1] as
      | { onError?: () => void }
      | undefined;

    act(() => {
      options?.onError?.();
    });

    expect(await screen.findByText("Setup guide at account")).toBeTruthy();
  });

  it("shows the guide again when the completion time is cleared after a close in the same session", async () => {
    configWith({ onboardingCompletedAt: null });
    const { view } = renderGate();
    fireEvent.click(await screen.findByText("Setup guide at account"));

    configWith({ onboardingCompletedAt: COMPLETED_AT });
    view.rerender(
      <OnboardingGate>
        <div>App shell</div>
      </OnboardingGate>,
    );
    expect(screen.getByText("App shell")).toBeTruthy();

    configWith({ onboardingCompletedAt: null });
    view.rerender(
      <OnboardingGate>
        <div>App shell</div>
      </OnboardingGate>,
    );

    expect(await screen.findByText("Setup guide at account")).toBeTruthy();
  });

  it("shows progress until first-time settings load, but boots a returning browser straight into the app", () => {
    mocks.useSystemConfig.mockReturnValue({ data: undefined, isError: false });
    const first = renderGate();
    expect(screen.getByRole("status").textContent).toBe("Opening Omnyo…");
    expect(screen.queryByText("App shell")).toBeNull();
    first.view.unmount();

    configWith({ onboardingCompletedAt: COMPLETED_AT });
    const loaded = renderGate();
    loaded.view.unmount();

    mocks.useSystemConfig.mockReturnValue({ data: undefined, isError: false });
    renderGate();
    expect(screen.getByText("App shell")).toBeTruthy();
  });

  it("stops holding the screen blank once a settings request has failed", () => {
    mocks.useSystemConfig.mockReturnValue({
      data: undefined,
      isError: false,
      failureCount: 1,
    });

    renderGate();

    expect(screen.getByText("App shell")).toBeTruthy();
  });

  it("falls back to the app when settings cannot be loaded", () => {
    mocks.useSystemConfig.mockReturnValue({ data: undefined, isError: true });

    renderGate();

    expect(screen.getByText("App shell")).toBeTruthy();
  });

  it("skips owner setup wizard for invited members, marks member onboarding complete, and lands in Team Chat", () => {
    mocks.teamMeData = {
      role: "member",
      onboardingCompletedAt: null,
    };
    configWith({ onboardingCompletedAt: null });

    function LocationSpy() {
      return <div data-testid="path">{useLocation().pathname}</div>;
    }

    render(
      <MemoryRouter initialEntries={["/"]}>
        <OnboardingGate>
          <div>App shell</div>
          <LocationSpy />
        </OnboardingGate>
      </MemoryRouter>,
    );

    expect(screen.getByText("App shell")).toBeTruthy();
    expect(screen.queryByText(/Setup guide/u)).toBeNull();
    expect(mocks.memberMutate).toHaveBeenCalledWith({
      onboardingCompleted: true,
    });
    expect(screen.getByTestId("path").textContent).toBe(
      "/plugins/team-chat/chat",
    );
  });

  it("restores saved onboarding progress and shows Retry instead of falling through on startup error", async () => {
    window.localStorage.setItem(
      "omnyo.onboarding.progress.v1",
      JSON.stringify({
        step: "projects",
        completedSteps: ["account"],
        startedAt: "2026-12-19T12:00:00.000Z",
      }),
    );

    const refetch = vi.fn();
    mocks.useSystemConfig.mockReturnValue({
      data: undefined,
      isError: true,
      failureCount: 1,
      refetch,
    });

    const { view } = renderGate();
    expect(screen.queryByText("App shell")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(refetch).toHaveBeenCalledOnce();

    configWith({ onboardingCompletedAt: null });
    view.rerender(
      <OnboardingGate>
        <div>App shell</div>
      </OnboardingGate>,
    );

    expect(await screen.findByText("Setup guide at projects")).toBeTruthy();
  });

  it("does not block a returning or already-onboarded browser while teamMe is still fetching", () => {
    mocks.teamMeData = undefined;
    mocks.teamMeFetching = true;
    configWith({ onboardingCompletedAt: COMPLETED_AT });

    renderGate();

    expect(screen.getByText("App shell")).toBeTruthy();
    expect(screen.queryByRole("status")).toBeNull();
  });
});
