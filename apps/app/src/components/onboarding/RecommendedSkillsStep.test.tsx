// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { sdk } from "@/lib/sdk";
import { RecommendedSkillsStep } from "./RecommendedSkillsStep";
import { onboardingSteps } from "./onboarding-model";

vi.mock("@/lib/sdk", () => ({
  sdk: {
    hosts: { rtkStatus: vi.fn(), installRtk: vi.fn() },
    skills: { list: vi.fn() },
    plugins: { callRpc: vi.fn() },
  },
}));

vi.mock("@/lib/url-open-routing", () => ({
  openUrlInExternalBrowser: vi.fn(),
}));

vi.mock("@/lib/web-error-reporting", () => ({
  captureOnboardingError: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const POTETO_DIGEST = "a".repeat(64);

const EXTRA_DIGEST = "b".repeat(64);

function mockMarketplace() {
  vi.mocked(sdk.plugins.callRpc).mockImplementation(async ({ method }) => {
    if (method === "marketplaceGet") {
      return {
        catalog: {
          items: [
            {
              kind: "skill",
              slug: "poteto-mode",
              title: "Poteto Mode",
              publisher: "omnyo",
              category: "workflow",
              sha256: POTETO_DIGEST,
              setupUrl:
                "https://github.com/cursor/plugins/blob/main/pstack/README.md#install",
            },
            {
              kind: "skill",
              slug: "commit-helper",
              title: "Commit Helper",
              publisher: "community",
              category: "git",
              sha256: EXTRA_DIGEST,
            },
          ],
        },
        reviewedSkills: {},
      };
    }

    if (method === "packReview") {
      return { reviewId: "rev_1", digest: POTETO_DIGEST };
    }

    if (method === "packConfirm") {
      return { digest: POTETO_DIGEST };
    }

    throw new Error(`Unexpected RPC ${method}`);
  });
}

function showStep() {
  const onContinue = vi.fn();
  const onSkip = vi.fn();

  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <RecommendedSkillsStep
        chrome={{
          compact: false,
          reserveMacosTrafficLights: false,
          previousStep: null,
          steps: onboardingSteps({
            browserLogins: false,
            chatImporterEnabled: false,
            automationsEnabled: false,
          }),
          onSelectStep: vi.fn(),
          onSkipAll: vi.fn(),
        }}
        hostId="host_primary"
        onBack={vi.fn()}
        onContinue={onContinue}
        onSkip={onSkip}
      />
    </QueryClientProvider>,
  );

  return { onContinue, onSkip };
}

it("installs Poteto Mode and RTK in one click and switches Skip to Continue", async () => {
  vi.mocked(sdk.skills.list).mockResolvedValue({ skills: [] });
  vi.mocked(sdk.hosts.rtkStatus).mockResolvedValue({ installed: false });
  vi.mocked(sdk.hosts.installRtk).mockResolvedValue({
    installed: true,
    version: "1.2.3",
    binaryPath: "/opt/homebrew/bin/rtk",
    hooksConfigured: true,
    method: "homebrew",
    output: "",
  });
  mockMarketplace();
  const { onContinue } = showStep();

  const installButtons = await screen.findAllByRole("button", {
    name: "Install",
  });

  expect(installButtons.length).toBeGreaterThanOrEqual(2);
  await waitFor(() =>
    expect((installButtons[0] as HTMLButtonElement).disabled).toBe(false),
  );

  fireEvent.click(installButtons[0]!);
  await waitFor(() =>
    expect(sdk.plugins.callRpc).toHaveBeenCalledWith(
      expect.objectContaining({
        pluginId: "skill-discovery",
        method: "packReview",
        input: expect.objectContaining({
          scope: "global",
          source: {
            kind: "marketplace",
            slug: "poteto-mode",
            digest: POTETO_DIGEST,
          },
        }),
      }),
    ),
  );
  await waitFor(() =>
    expect(sdk.plugins.callRpc).toHaveBeenCalledWith(
      expect.objectContaining({
        pluginId: "skill-discovery",
        method: "packConfirm",
        input: { reviewId: "rev_1", digest: POTETO_DIGEST },
      }),
    ),
  );

  fireEvent.click(installButtons[1]!);
  await waitFor(() =>
    expect(sdk.hosts.installRtk).toHaveBeenCalledWith({
      hostId: "host_primary",
      configureHooks: true,
    }),
  );

  expect(await screen.findByText("Ready · 1.2.3")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect(onContinue).toHaveBeenCalledOnce();
});

it("filters the bounded marketplace list and keeps the step skippable", async () => {
  vi.mocked(sdk.skills.list).mockResolvedValue({ skills: [] });
  vi.mocked(sdk.hosts.rtkStatus).mockResolvedValue({ installed: false });
  mockMarketplace();
  const { onSkip } = showStep();

  expect(await screen.findByText("Commit Helper")).toBeTruthy();
  fireEvent.change(
    screen.getByRole("searchbox", { name: "Search Skills Marketplace" }),
    {
      target: { value: "nonexistent" },
    },
  );
  expect(screen.getByText("No matching skills found.")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Skip" }));
  expect(onSkip).toHaveBeenCalledOnce();
});

it("shows installed status when poteto-mode and RTK are already installed", async () => {
  vi.mocked(sdk.skills.list).mockResolvedValue({
    skills: [
      {
        id: `skill_${"a".repeat(64)}`,
        name: "pstack:poteto-mode",
        scope: "plugin",
        provider: "codex",
        description: null,
        pluginId: "pstack",
        filePath: "/skills/poteto-mode/SKILL.md",
        manageable: false,
        registrySkillId: null,
      },
    ],
  });
  vi.mocked(sdk.hosts.rtkStatus).mockResolvedValue({
    installed: true,
    version: "0.9.0",
    binaryPath: "/usr/local/bin/rtk",
  });
  mockMarketplace();
  showStep();

  expect(await screen.findByText("Installed")).toBeTruthy();
  expect(await screen.findByText("Ready · 0.9.0")).toBeTruthy();
});
