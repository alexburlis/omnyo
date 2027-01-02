// @vitest-environment jsdom

import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { createStore } from "jotai";
import {
  defaultUiPreferences,
  MODEL_PICKER_FAVORITES_MAX,
  reasoningLevelValues,
  UI_PREFERENCE_KEYS,
  type AvailableModel,
  type ModelPickerFavorite,
  type ProviderInfo,
  type ProviderOptionDescriptor,
  type ReasoningLevel,
  type ServiceTier,
} from "@omnyo/domain";
import {
  makeEnvironment,
  makeHost,
  makeProviderInfo,
} from "@omnyo/test-helpers/domain-fixtures";
import type {
  SystemExecutionOptionsModelLoadError,
  SystemExecutionOptionsModelNotice,
  SystemExecutionOptionsResponse,
  SystemProvidersQuery,
} from "@omnyo/server-contract";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  environmentQueryKey,
  hostProviderCliStatusQueryKey,
  hostsQueryKey,
  systemConfigQueryKey,
  systemExecutionOptionsQueryKey,
  systemProviderCatalogQueryKey,
  uiPreferencesQueryKey,
} from "@/hooks/queries/query-keys";
import { sdk } from "@/lib/sdk";
import {
  registerProviderCliInstallQueryClient,
  resetProviderCliInstallStoreForTests,
} from "@/components/provider-cli/provider-cli-install-store";
import type { ProviderCliStatus } from "@omnyo/host-daemon-contract";
import { renderWithProviders } from "@/test/renderWithProviders";
import { expectNonmodalPicker } from "@/test/nonmodal-picker";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import {
  PaneContext,
  type PaneContextValue,
} from "@/views/thread-detail/PaneContext";
import type {
  ModelPickerPresentation,
  ModelPickerSelects,
} from "./ModelFavoritesBar";
import {
  ModelReasoningPicker,
  type ModelReasoningPickerHandoff,
} from "./ModelReasoningPicker";
import { ModelReasoningMenu } from "./ModelReasoningMenuSplit";
import type { PickerOption } from "./OptionPicker";
import type { ProviderPickerOption } from "./model-brand-prefix";
import type { ModelPickerOption } from "./model-picker-option";
import type { ModelPickerSelection } from "./model-picker-selection";
import {
  modelPickerFavoritesAtom,
  modelPickerFooterFavoritesAtom,
  modelPickerHiddenModelsAtom,
} from "./modelPickerPreferences";
import {
  buildSessionOptionMenuSections,
  type SessionOptionChoice,
  type SessionOptionMenuSection,
} from "./SessionOptionsMenu";

type CapturedCommandHandler = (invocation: {
  target: EventTarget | null;
}) => boolean;

const commandHandlers = vi.hoisted(
  () => new Map<string, CapturedCommandHandler>(),
);

const dispatchCommand = vi.hoisted(() =>
  vi.fn((_command: string, _target: EventTarget | null) => true),
);

vi.mock("@/lib/sdk", async () => {
  const { createPendingMethod, MockOmnyoHttpError } =
    await import("@/test/mocks/sdk");

  return {
    sdk: {
      system: {
        executionOptions: createPendingMethod(),
        uiPreferences: { list: createPendingMethod() },
        config: createPendingMethod(),
      },
      providers: { catalog: createPendingMethod() },
      environments: { get: createPendingMethod() },
      hosts: {
        list: createPendingMethod(),
        providerCliStatus: createPendingMethod(),
        installProviderCli: createPendingMethod(),
        antigravityLogin: createPendingMethod(),
      },
    },
    OmnyoHttpError: MockOmnyoHttpError,
  };
});

vi.mock("@/components/commands/AppCommandProvider", async () => {
  const { createAppCommandMock } = await import("@/test/mocks/app-commands");

  return createAppCommandMock({
    handlers: commandHandlers,
    dispatch: dispatchCommand,
  });
});

const providerOptions: readonly ProviderPickerOption[] = [
  { value: "codex", label: "Codex", brandPrefix: "GPT-" },
  { value: "claude-code", label: "Claude Code", brandPrefix: "Claude " },
];

function ProviderMaskIcon({ className }: { className?: string }) {
  return <span className={className} data-testid="provider-mask-icon" />;
}

const reasoningOptions: readonly PickerOption<ReasoningLevel>[] = [
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
];

const codexLadder: readonly PickerOption<ReasoningLevel>[] = [
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium" },
  { value: "high", label: "High" },
  { value: "xhigh", label: "Extra High" },
];

function modelRow(
  value: string,
  label: string,
  overrides: Partial<ModelPickerOption> = {},
): ModelPickerOption {
  return {
    value,
    label,
    reasoningOptions,
    defaultReasoningLevel: "medium",
    serviceTierOptions: [],
    ...overrides,
  };
}

const codexModels: readonly ModelPickerOption[] = [
  modelRow("gpt-5.5", "GPT-5.5"),
];

const manyCodexModels: readonly ModelPickerOption[] = [
  modelRow("gpt-5.5", "GPT-5.5"),
  modelRow("gpt-5.2", "GPT-5.2"),
  modelRow("gpt-4.1", "GPT-4.1"),
  modelRow("o3", "o3"),
  modelRow("o4-mini", "o4-mini"),
  modelRow("sonnet-in-codex", "Sonnet"),
];

const splitPaneContext: PaneContextValue = {
  paneId: "test-pane",
  isFocused: true,
  isSplitPane: true,
  onRequestClose: null,
  isMaximized: false,
  onToggleMaximize: null,
  isBoundedPane: true,
  isTopRow: true,
  ownsWindowTopLeft: true,
  navigateInPane: () => undefined,
};

function availableModel({
  value,
  label,
  isDefault = false,
  efforts = ["medium"],
}: {
  value: string;
  label: string;
  isDefault?: boolean;
  efforts?: readonly ReasoningLevel[];
}): AvailableModel {
  return {
    id: value,
    model: value,
    displayName: label,
    description: "",
    supportedReasoningEfforts: efforts.map((reasoningEffort) => ({
      reasoningEffort,
      description: reasoningEffort,
    })),
    defaultReasoningEffort: efforts.includes("medium")
      ? "medium"
      : (efforts[0] ?? "medium"),
    isDefault,
  };
}

function executionOptions({
  models,
  selectedOnlyModels = [],
  providers = [],
  modelNotice = null,
}: {
  models: AvailableModel[];
  selectedOnlyModels?: AvailableModel[];
  providers?: ProviderInfo[];
  modelNotice?: SystemExecutionOptionsModelNotice | null;
}): SystemExecutionOptionsResponse {
  return {
    providers,
    models,
    selectedOnlyModels,
    permissionCeiling: "full",
    modelLoadError: null,
    modelNotice,
  };
}

function readyPreferences() {
  return {
    preferences: Object.fromEntries(
      UI_PREFERENCE_KEYS.map((key) => [
        key,
        { revision: 0, value: defaultUiPreferences[key] },
      ]),
    ),
  };
}

function getTrigger(): HTMLElement {
  return screen.getByRole("button", { name: /^Provider, model and reasoning/ });
}

function openFavorites(): void {
  fireEvent.click(getTrigger());
}

function showAllModels(): void {
  const allModels = document.querySelector<HTMLButtonElement>(
    '[data-model-matrix-row="all-models"] button',
  );

  if (allModels !== null) fireEvent.click(allModels);
}

function openPicker(): void {
  openFavorites();
  showAllModels();
}

function favoriteOf(
  model: string,
  reasoningLevel: string,
  serviceTier = "default",
  providerId = "codex",
): ModelPickerFavorite {
  return { providerId, model, reasoningLevel, serviceTier };
}

const codexWithTiers = makeProviderInfo({
  id: "codex",
  displayName: "Codex",
  capabilities: { supportsServiceTier: true },
});

function stubAnimationFrames() {
  const frames: FrameRequestCallback[] = [];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    frames.push(callback);

    return frames.length;
  });

  return () => {
    act(() => frames.splice(0).forEach((callback) => callback(0)));
    act(() => frames.splice(0).forEach((callback) => callback(16)));
  };
}

function renderPicker({
  onSelectedProviderChange = vi.fn(),
  onModelChange = vi.fn(),
  onReasoningChange = vi.fn(),
  onSelectionChange = vi.fn(() => true),
  onServiceTierChange = vi.fn(),
  serviceTierValue,
  serviceTierOptions = [],
  alternateProvider = makeProviderInfo({
    id: "claude-code",
    displayName: "Claude Code",
  }),
  modelOptions = codexModels,
  modelValue = modelOptions[0]?.value ?? "",
  pickerReasoningOptions = reasoningOptions,
  reasoningValue = "medium",
  moreModelOptions = [],
  pickerProviderOptions = providerOptions,
  alternateProviderModels,
  providerRouting,
  selectedProviderId = "codex",
  modelIsLoading = false,
  reasoningIsLoading = false,
  modelLoadError = null,
  modelNotice = null,
  alternateModelNotice = null,
  modelCatalogIsVerified = true,
  requireVerifiedCatalog = false,
  compact = false,
  splitPane = false,
  muted = false,
  handoff,
  agentSections,
  onAgentOptionChange = vi.fn(),
  favorites = [],
  hiddenModels = {},
  footerFavorites = true,
  preferencesReady = true,
  showFavoriteChips = false,
  insideComposer = true,
  presentation,
  selects,
  disabled = false,
  streamerMode = false,
  allowFastServiceTier = true,
}: {
  onSelectedProviderChange?: ((value: string) => void) | null;
  onModelChange?: (value: string) => void;
  onReasoningChange?: (value: ReasoningLevel) => void;
  onSelectionChange?: (selection: ModelPickerSelection) => boolean;
  onServiceTierChange?: (value: ServiceTier) => void;
  serviceTierValue?: ServiceTier;
  serviceTierOptions?: readonly ProviderOptionDescriptor[];
  alternateProvider?: ProviderInfo;
  modelOptions?: readonly ModelPickerOption[];
  modelValue?: string;
  pickerReasoningOptions?: readonly PickerOption<ReasoningLevel>[];
  reasoningValue?: ReasoningLevel;
  moreModelOptions?: readonly ModelPickerOption[];
  pickerProviderOptions?: readonly ProviderPickerOption[];
  alternateProviderModels?: AvailableModel[];
  providerRouting?: SystemProvidersQuery;
  selectedProviderId?: string;
  modelIsLoading?: boolean;
  reasoningIsLoading?: boolean;
  modelLoadError?: SystemExecutionOptionsModelLoadError | null;
  modelNotice?: SystemExecutionOptionsModelNotice | null;
  alternateModelNotice?: SystemExecutionOptionsModelNotice | null;
  modelCatalogIsVerified?: boolean;
  requireVerifiedCatalog?: boolean;
  compact?: boolean;
  splitPane?: boolean;
  muted?: boolean;
  handoff?: ModelReasoningPickerHandoff;
  agentSections?: readonly SessionOptionMenuSection[];
  onAgentOptionChange?: (optionId: string, value: SessionOptionChoice) => void;
  favorites?: ModelPickerFavorite[];
  hiddenModels?: Record<string, string[]>;
  footerFavorites?: boolean;
  preferencesReady?: boolean;
  showFavoriteChips?: boolean;
  insideComposer?: boolean;
  presentation?: ModelPickerPresentation;
  selects?: ModelPickerSelects;
  disabled?: boolean;
  streamerMode?: boolean;
  allowFastServiceTier?: boolean;
} = {}) {
  const harnessQueryClient = createQueryClientTestHarness().queryClient;
  harnessQueryClient.setQueryData(systemConfigQueryKey(), {
    generalSettings: { streamerMode, allowFastServiceTier },
  });

  const routing = {
    environmentId: providerRouting?.environmentId ?? null,
    hostId: providerRouting?.hostId ?? null,
  };

  harnessQueryClient.setQueryData(
    systemExecutionOptionsQueryKey({ ...routing, providerId: "claude-code" }),
    executionOptions({
      models: alternateProviderModels ?? [
        availableModel({
          value: "claude-opus-4-7",
          label: "Claude Opus 4.7",
          isDefault: true,
        }),
      ],
      providers: [alternateProvider],
      modelNotice: alternateModelNotice,
    }),
  );

  const providers = pickerProviderOptions.map((option) =>
    option.value === alternateProvider.id
      ? alternateProvider
      : makeProviderInfo({ id: option.value, displayName: option.label }),
  );

  const hiddenForSelected = new Set(hiddenModels[selectedProviderId] ?? []);

  const catalogModelOptions = [
    ...modelOptions,
    ...moreModelOptions.filter((option) => hiddenForSelected.has(option.value)),
  ];

  if (preferencesReady) {
    harnessQueryClient.setQueryData(
      uiPreferencesQueryKey(),
      readyPreferences(),
    );
  }

  const harnessStore = createStore();
  harnessStore.set(modelPickerFavoritesAtom, favorites);
  harnessStore.set(modelPickerHiddenModelsAtom, hiddenModels);
  harnessStore.set(modelPickerFooterFavoritesAtom, footerFavorites);

  const pickerElement = (
    <>
      <ModelReasoningPicker
        providers={providers}
        providerOptions={pickerProviderOptions}
        providerRouting={providerRouting}
        selectedProviderId={selectedProviderId}
        onSelectedProviderChange={onSelectedProviderChange ?? undefined}
        hasMultipleProviders
        modelValue={modelValue}
        modelOptions={modelOptions}
        moreModelOptions={moreModelOptions}
        catalogModelOptions={catalogModelOptions}
        modelCatalogIsVerified={modelCatalogIsVerified}
        requireVerifiedCatalog={requireVerifiedCatalog}
        modelIsLoading={modelIsLoading}
        modelLoadError={modelLoadError}
        modelNotice={modelNotice}
        onModelChange={onModelChange}
        reasoningValue={reasoningValue}
        reasoningOptions={pickerReasoningOptions}
        reasoningIsLoading={reasoningIsLoading}
        onReasoningChange={onReasoningChange}
        onSelectionChange={onSelectionChange}
        serviceTierValue={serviceTierValue}
        serviceTierOptions={serviceTierOptions}
        onServiceTierChange={onServiceTierChange}
        muted={muted}
        handoff={handoff}
        agentSections={agentSections}
        onAgentOptionChange={onAgentOptionChange}
        showFavoriteChips={showFavoriteChips}
        presentation={presentation}
        selects={selects}
        disabled={disabled}
      />
      <button type="button">Composer action</button>
    </>
  );

  const { store } = renderWithProviders(
    <PaneContext.Provider value={splitPane ? splitPaneContext : null}>
      <div {...(insideComposer ? { "data-app-composer": "" } : {})}>
        {pickerElement}
      </div>
    </PaneContext.Provider>,
    {
      queryClient: harnessQueryClient,
      store: harnessStore,
      tooltip: true,
      ...(compact ? { compactViewport: true } : {}),
    },
  );

  return {
    store,
    queryClient: harnessQueryClient,
    onSelectedProviderChange,
    onModelChange,
    onReasoningChange,
    onSelectionChange,
    onServiceTierChange,
    onAgentOptionChange,
  };
}

afterEach(() => {
  cleanup();
  resetProviderCliInstallStoreForTests();
  commandHandlers.clear();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("hides an unlisted selected model label in streamer mode without changing the selection", () => {
  const { onModelChange } = renderPicker({
    modelValue: "private-preview-model",
    modelOptions: [],
    streamerMode: true,
  });

  expect(screen.getByText("Selected model")).toBeTruthy();
  expect(screen.queryByText("private-preview-model")).toBeNull();
  expect(onModelChange).not.toHaveBeenCalled();
});

function missingCli(
  displayName: string,
  executableName: string,
): ProviderCliStatus {
  return {
    displayName,
    executableName,
    installed: false,
    executablePath: null,
    currentVersion: null,
    latestVersion: null,
    installSource: "notInstalled",
    minimumSupportedVersion: null,
    npmPackageName: null,
    npmGlobalPackageVersion: null,
    needsUpdate: false,
    versionUnsupported: false,
    installAction: {
      kind: "install",
      label: "Install",
      command: `${executableName} install`,
    },
  };
}

describe("ModelReasoningPicker", () => {
  beforeAll(() => ModelReasoningMenu.preload());

  it.each([
    ["ArrowRight", "medium", "high"],
    ["ArrowLeft", "high", "medium"],
  ] as const)(
    "adjusts reasoning with %s on the focused trigger",
    (key, value, next) => {
      const { onReasoningChange } = renderPicker({ reasoningValue: value });
      const trigger = getTrigger();

      trigger.focus();
      fireEvent.keyDown(trigger, { key });
      expect(onReasoningChange).toHaveBeenCalledExactlyOnceWith(next);
      expect(document.activeElement).toBe(trigger);
    },
  );

  it.each([
    ["ArrowRight", "xhigh", "max"],
    ["ArrowRight", "max", "ultracode"],
    ["ArrowLeft", "ultracode", "max"],
  ] as const)(
    "steps %s from %s to %s in grid order, with Ultracode last",
    (key, value, next) => {
      const { onReasoningChange } = renderPicker({
        pickerReasoningOptions: [
          { value: "high", label: "High" },
          { value: "xhigh", label: "xHigh" },
          { value: "ultracode", label: "Ultracode" },
          { value: "max", label: "Max" },
        ],
        reasoningValue: value,
      });

      fireEvent.keyDown(getTrigger(), { key });
      expect(onReasoningChange).toHaveBeenCalledExactlyOnceWith(next);
    },
  );

  it.each([
    ["ArrowLeft", "medium"],
    ["ArrowRight", "high"],
  ] as const)("stops at the reasoning limit for %s", (key, value) => {
    const { onReasoningChange } = renderPicker({ reasoningValue: value });
    fireEvent.keyDown(getTrigger(), { key });
    expect(onReasoningChange).not.toHaveBeenCalled();
  });

  it("keeps the page interactive and closes when focus leaves", async () => {
    renderPicker();
    const trigger = getTrigger();
    await expectNonmodalPicker({
      trigger,
      open: () => fireEvent.click(trigger),
      content: () => screen.queryByRole("dialog"),
    });
  });

  it("adjusts reasoning in an empty search but preserves text navigation", () => {
    const { onReasoningChange, onModelChange, onSelectionChange } =
      renderPicker({ modelOptions: manyCodexModels });

    openPicker();
    const search = screen.getByPlaceholderText("Search models");
    fireEvent.keyDown(search, { key: "ArrowRight" });
    expect(onReasoningChange).toHaveBeenCalledExactlyOnceWith("high");
    fireEvent.change(search, { target: { value: "o4" } });
    fireEvent.keyDown(search, { key: "ArrowRight" });
    expect(onReasoningChange).toHaveBeenCalledTimes(1);
    expect(onModelChange).not.toHaveBeenCalled();
    expect(onSelectionChange).not.toHaveBeenCalled();
  });

  it("adjusts reasoning from the selected model row without changing the model", () => {
    const { onReasoningChange, onModelChange } = renderPicker();
    openPicker();
    const model = screen.getByRole("button", { name: "5.5" });
    model.focus();
    fireEvent.keyDown(model, { key: "ArrowRight" });
    expect(onReasoningChange).toHaveBeenCalledExactlyOnceWith("high");
    expect(onModelChange).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(model);
    expect(screen.getByRole("dialog")).not.toBeNull();
  });

  it("moves another row's landing ring with arrows and commits there", () => {
    const { onReasoningChange, onSelectionChange } = renderPicker({
      modelOptions: [
        modelRow("gpt-5.5", "GPT-5.5"),
        modelRow("gpt-5.2", "GPT-5.2"),
      ],
    });

    openPicker();
    const model = screen.getByRole("button", { name: "5.2" });
    model.focus();
    fireEvent.keyDown(model, { key: "ArrowRight" });

    expect(onReasoningChange).not.toHaveBeenCalled();
    expect(
      screen
        .getByRole("button", { name: "5.2, High reasoning" })
        .hasAttribute("data-landing"),
    ).toBe(true);

    fireEvent.click(model);

    expect(onSelectionChange).toHaveBeenCalledExactlyOnceWith({
      providerId: "codex",
      model: "gpt-5.2",
      reasoningLevel: "high",
    });
  });

  it("leaves modified arrows and models without reasoning alone", () => {
    const { onReasoningChange } = renderPicker();
    const trigger = getTrigger();

    for (const modifier of ["altKey", "ctrlKey", "metaKey", "shiftKey"]) {
      fireEvent.keyDown(trigger, { key: "ArrowRight", [modifier]: true });
    }

    expect(onReasoningChange).not.toHaveBeenCalled();
    cleanup();
    renderPicker({ pickerReasoningOptions: [], onReasoningChange });
    fireEvent.keyDown(getTrigger(), { key: "ArrowRight" });
    expect(onReasoningChange).not.toHaveBeenCalled();
  });

  it("keeps the composer trigger free of a redundant caret", () => {
    renderPicker({ muted: true });
    const trigger = getTrigger();
    expect(trigger.querySelector('[data-icon="ChevronDown"]')).toBeNull();
    expect(trigger.classList).toContain("font-normal");
  });

  it("gives a non-SVG provider mark the same 16px trigger size as button SVGs", () => {
    renderPicker({
      pickerProviderOptions: [
        { ...providerOptions[0], icon: ProviderMaskIcon },
        providerOptions[1],
      ],
    });

    expect(screen.getByTestId("provider-mask-icon").classList).toContain(
      "size-4",
    );
  });

  it("installs once for multiple unavailable favorites on the environment host and refreshes the models without switching", async () => {
    const host = makeHost({ id: "worker", name: "Laptop" });
    const environment = makeEnvironment({ hostId: host.id });
    const cli = missingCli("Claude Code", "claude");

    const opus = favoriteOf(
      "claude-opus-5-5",
      "high",
      "default",
      "claude-code",
    );

    const { queryClient, onSelectionChange } = renderPicker({
      providerRouting: { environmentId: environment.id },
      alternateProviderModels: [],
      favorites: [opus, { ...opus, model: "claude-fable-5-2" }],
    });

    queryClient.setQueryData(hostsQueryKey(false), [makeHost(), host]);
    queryClient.setQueryData(environmentQueryKey(environment.id), environment);
    queryClient.setQueryData(hostProviderCliStatusQueryKey(host.id), {
      "claude-code": cli,
    });
    registerProviderCliInstallQueryClient(queryClient);
    vi.mocked(sdk.hosts.installProviderCli).mockResolvedValueOnce([
      {
        type: "completed",
        provider: "claude-code",
        success: true,
        exitCode: 0,
        signal: null,
      },
    ]);
    vi.mocked(sdk.hosts.providerCliStatus).mockResolvedValueOnce({
      "claude-code": {
        ...cli,
        installed: true,
        installAction: null,
        installSource: "external",
      },
    });
    vi.mocked(sdk.system.executionOptions).mockResolvedValueOnce(
      executionOptions({
        providers: [
          makeProviderInfo({ id: "claude-code", displayName: "Claude Code" }),
        ],
        models: [
          availableModel({
            value: opus.model,
            label: "Opus 5.5",
            efforts: ["high"],
          }),
        ],
      }),
    );

    openFavorites();
    expect(screen.getByText("Opus 5.5")).toBeTruthy();
    expect(screen.getByText("Fable 5.2")).toBeTruthy();

    const install = screen.getByRole("button", {
      name: "Install Claude Code on Laptop",
    });

    fireEvent.click(install);
    fireEvent.click(install);
    expect(install).toHaveProperty("disabled", true);
    expect(sdk.hosts.installProviderCli).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        hostId: host.id,
        provider: "claude-code",
        actionKind: "install",
        confirmInterruptingThreads: false,
      }),
    );

    const pick = () =>
      screen.getByRole("button", { name: "Switch to Opus 5.5, High" });

    await waitFor(() => {
      expect(
        screen.queryByRole("button", { name: /Install Claude Code/ }),
      ).toBeNull();
      expect(pick().hasAttribute("aria-disabled")).toBe(false);
    });
    expect(sdk.hosts.providerCliStatus).toHaveBeenCalledWith(
      expect.objectContaining({ hostId: host.id }),
    );
    expect(onSelectionChange).not.toHaveBeenCalled();
    fireEvent.click(pick());
    expect(onSelectionChange).toHaveBeenCalledExactlyOnceWith(opus);
  });

  it("offers a missing installed-only CLI in favorites, search and All models, with inline retry", async () => {
    const host = makeHost({ name: "Worker" });
    const provider = "acp-antigravity";

    const { queryClient, onSelectionChange } = renderPicker({
      providerRouting: { hostId: host.id },
      pickerProviderOptions: [providerOptions[0]],
      favorites: [favoriteOf("gemini-4-neon", "high", "default", provider)],
      compact: true,
    });

    queryClient.setQueryData(hostsQueryKey(false), [host]);
    queryClient.setQueryData(hostProviderCliStatusQueryKey(host.id), {
      [provider]: missingCli("Antigravity", "agy"),
    });
    vi.mocked(sdk.hosts.installProviderCli).mockResolvedValueOnce([
      {
        type: "completed",
        provider,
        success: false,
        exitCode: 1,
        signal: null,
      },
    ]);
    openFavorites();
    expect(await screen.findByText("Gemini 4 Neon")).toBeTruthy();

    const button = () =>
      screen.getByRole("button", { name: "Install Antigravity on Worker" });

    expect(button()).toBeTruthy();
    showAllModels();
    const search = await screen.findByPlaceholderText("Search models");
    expect(button()).toBeTruthy();
    fireEvent.change(search, { target: { value: "unrelated" } });
    expect(screen.queryByText("Install Antigravity")).toBeNull();
    fireEvent.change(search, { target: { value: "gemini" } });
    fireEvent.click(button());

    const retry = await screen.findByRole("button", {
      name: "Retry Antigravity install on Worker",
    });

    fireEvent.click(retry);
    expect(sdk.hosts.installProviderCli).toHaveBeenCalledTimes(2);
    expect(sdk.hosts.installProviderCli).toHaveBeenLastCalledWith(
      expect.objectContaining({
        provider,
        hostId: host.id,
        actionKind: "install",
        confirmInterruptingThreads: false,
      }),
    );
    expect(onSelectionChange).not.toHaveBeenCalled();
  });

  it("names the provider and machine when an installed favorite needs sign-in", async () => {
    const host = makeHost({ name: "Worker" });
    const providerId = "acp-antigravity";

    const { queryClient, onSelectionChange } = renderPicker({
      selectedProviderId: providerId,
      providerRouting: { hostId: host.id },
      pickerProviderOptions: [{ value: providerId, label: "Antigravity" }],
      favorites: [favoriteOf("gemini-4-neon", "high", "default", providerId)],
      modelOptions: [],
      modelLoadError: { providerId, code: "auth_required", detail: null },
      compact: true,
    });

    queryClient.setQueryData(hostsQueryKey(false), [host]);
    openFavorites();

    const pick = await screen.findByRole("button", {
      name: /Gemini 4 Neon, High/i,
    });

    expect(pick.getAttribute("aria-disabled")).toBe("true");
    act(() => pick.focus());
    fireEvent.click(pick);
    expect(screen.queryByText("Sign in to Antigravity on Worker.")).toBeNull();
    expect(pick.querySelector("[title]")).toBeNull();

    const description = document.getElementById(
      pick.getAttribute("aria-describedby")!,
    );

    expect(description?.textContent).toBe("Sign in to Antigravity on Worker");
    expect(onSelectionChange).not.toHaveBeenCalled();
    expect(screen.queryByText("Install Antigravity")).toBeNull();

    const button = screen.getByRole("button", {
      name: "Sign in to Antigravity on Worker",
    });

    expect(sdk.hosts.antigravityLogin).not.toHaveBeenCalled();
    vi.mocked(sdk.hosts.antigravityLogin).mockResolvedValueOnce({
      status: "ready",
    });
    fireEvent.click(button);
    expect(await screen.findByText("Signed in to Antigravity.")).toBeTruthy();
    expect(screen.queryByLabelText("Antigravity sign-in code")).toBeNull();
    expect(onSelectionChange).not.toHaveBeenCalled();
  });

  it("dismisses only the sign-in dialog and returns to the unchanged model picker", async () => {
    const host = makeHost({ name: "Worker" });
    const providerId = "acp-antigravity";

    const { queryClient, onSelectionChange } = renderPicker({
      selectedProviderId: providerId,
      providerRouting: { hostId: host.id },
      pickerProviderOptions: [{ value: providerId, label: "Antigravity" }],
      favorites: [favoriteOf("gemini-4-neon", "high", "default", providerId)],
      modelOptions: [],
      modelLoadError: { providerId, code: "auth_required", detail: null },
      compact: true,
    });

    queryClient.setQueryData(hostsQueryKey(false), [host]);
    const login = vi.mocked(sdk.hosts.antigravityLogin);
    login
      .mockResolvedValueOnce({
        status: "challenge",
        url: "https://accounts.google.com/o/oauth2/v2/auth?client_id=fixture",
      })
      .mockResolvedValueOnce({ status: "cancelled" });
    openFavorites();

    const trigger = await screen.findByRole("button", {
      name: "Sign in to Antigravity on Worker",
    });

    act(() => trigger.focus());
    fireEvent.click(trigger);
    const input = await screen.findByLabelText("Antigravity sign-in code");
    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByLabelText("Antigravity sign-in code")).toBeNull(),
    );
    expect(
      screen.getByRole("button", { name: "Sign in to Antigravity on Worker" }),
    ).toBe(trigger);
    expect(login.mock.calls.map(([args]) => args.request.action)).toEqual([
      "start",
      "cancel",
    ]);
    expect(onSelectionChange).not.toHaveBeenCalled();
  });

  it("recovers a signed-out sibling in place on the environment's host, preserving the current selection", async () => {
    const host = makeHost({ id: "worker", name: "Worker" });
    const environment = makeEnvironment({ hostId: host.id });
    const providerId = "acp-antigravity";

    const provider = makeProviderInfo({
      id: providerId,
      displayName: "Antigravity",
    });

    const { queryClient, onSelectionChange, onSelectedProviderChange } =
      renderPicker({
        providerRouting: { environmentId: environment.id },
        pickerProviderOptions: [
          providerOptions[0],
          { value: providerId, label: "Antigravity" },
        ],
        alternateProvider: provider,
      });

    queryClient.setQueryData(hostsQueryKey(false), [makeHost(), host]);
    queryClient.setQueryData(environmentQueryKey(environment.id), environment);
    queryClient.setQueryData(
      systemExecutionOptionsQueryKey({
        environmentId: environment.id,
        hostId: null,
        providerId,
      }),
      {
        ...executionOptions({ providers: [provider], models: [] }),
        modelLoadError: { providerId, code: "auth_required", detail: null },
      },
    );

    const otherHostKey = systemExecutionOptionsQueryKey({
      environmentId: null,
      hostId: "other",
      providerId,
    });

    queryClient.setQueryData(
      otherHostKey,
      executionOptions({ providers: [provider], models: [] }),
    );

    const login = vi.mocked(sdk.hosts.antigravityLogin);
    login
      .mockResolvedValueOnce({
        status: "challenge",
        url: "https://accounts.google.com/o/oauth2/v2/auth?client_id=fixture",
      })
      .mockResolvedValueOnce({ status: "ready" });
    vi.mocked(sdk.system.executionOptions).mockResolvedValueOnce(
      executionOptions({
        providers: [provider],
        models: [
          availableModel({ value: "gemini-4-neon", label: "Gemini 4 Neon" }),
        ],
      }),
    );

    openPicker();
    const search = screen.getByPlaceholderText("Search models");

    const action = () =>
      screen.queryByRole("button", {
        name: "Sign in to Antigravity on Worker",
      });

    expect(action()).toBeTruthy();
    fireEvent.change(search, { target: { value: "unrelated" } });
    expect(action()).toBeNull();
    fireEvent.change(search, { target: { value: "agy" } });
    expect(action()).toBeTruthy();
    fireEvent.change(search, { target: { value: "" } });
    fireEvent.click(action()!);
    const input = await screen.findByLabelText("Antigravity sign-in code");
    expect(
      screen
        .getByRole("dialog", { name: "Sign in to Antigravity" })
        .contains(input),
    ).toBe(true);
    const attemptId = login.mock.calls[0]![0].request.attemptId;
    expect(login).toHaveBeenCalledExactlyOnceWith({
      hostId: host.id,
      request: { action: "start", attemptId },
    });
    expect(input).toHaveProperty("type", "password");
    fireEvent.change(input, { target: { value: "  sample-code  " } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input).toHaveProperty("value", "");
    expect(login).toHaveBeenLastCalledWith({
      hostId: host.id,
      request: { action: "submit", attemptId, code: "sample-code" },
    });

    expect(await screen.findByText("Gemini 4 Neon")).toBeTruthy();
    expect(action()).toBeNull();
    expect(queryClient.getQueryState(otherHostKey)?.isInvalidated).toBe(false);
    expect(onSelectionChange).not.toHaveBeenCalled();
    expect(onSelectedProviderChange).not.toHaveBeenCalled();
  });

  it.each([
    { code: "timeout", executionEnabled: true, shared: false },
    { code: "auth_required", executionEnabled: false, shared: false },
    { code: "auth_required", executionEnabled: true, shared: true },
  ] as const)(
    "does not offer sign-in for $code with execution enabled $executionEnabled and shared $shared",
    ({ code, executionEnabled, shared }) => {
      const host = makeHost({
        name: "Worker",
        executionEnabled,
        ...(shared
          ? {
              sharing: {
                audience: "workspace" as const,
                sandboxed: true,
                allowedUserIds: [],
              },
            }
          : {}),
      });

      const providerId = "acp-antigravity";

      const { queryClient } = renderPicker({
        selectedProviderId: providerId,
        providerRouting: { hostId: host.id },
        pickerProviderOptions: [{ value: providerId, label: "Antigravity" }],
        modelOptions: [],
        modelLoadError: { providerId, code, detail: null },
      });

      queryClient.setQueryData(hostsQueryKey(false), [host]);
      openPicker();
      expect(
        screen.queryByRole("button", { name: /Sign in to Antigravity/ }),
      ).toBeNull();
      expect(sdk.hosts.antigravityLogin).not.toHaveBeenCalled();
    },
  );

  it("blocks an unpinned current pick while its CLI is missing", () => {
    const host = makeHost({ name: "Laptop" });

    const { queryClient, onSelectionChange } = renderPicker({
      providerRouting: { hostId: host.id },
      favorites: [
        favoriteOf("claude-opus-4-7", "medium", "default", "claude-code"),
      ],
    });

    queryClient.setQueryData(hostsQueryKey(false), [host]);
    queryClient.setQueryData(hostProviderCliStatusQueryKey(host.id), {
      codex: missingCli("Codex", "codex"),
    });

    openFavorites();

    const pick = screen
      .getByTitle("Codex CLI not installed")
      .closest("button")!;

    expect(pick.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(pick);
    expect(onSelectionChange).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: "Install Codex on Laptop" }),
    ).toBeTruthy();
  });

  it("shows an install action only for a connected, enabled, missing and installable CLI on the selected machine", async () => {
    const host = makeHost({ name: "Laptop" });
    const alternate = makeHost({ id: "other", name: "Desktop" });

    const { queryClient } = renderPicker({
      providerRouting: { hostId: host.id },
      modelOptions: [],
      modelLoadError: {
        providerId: "codex",
        code: "missing_executable",
        detail: null,
      },
    });

    const cli = missingCli("Codex", "codex");
    queryClient.setQueryData(hostsQueryKey(false), [host, alternate]);
    queryClient.setQueryData(hostProviderCliStatusQueryKey(host.id), {
      codex: cli,
      "claude-code": {
        ...missingCli("Claude Code", "claude"),
        installed: true,
      },
      disabled: missingCli("Disabled", "disabled"),
      manual: { ...missingCli("Manual", "manual"), installAction: null },
    });
    queryClient.setQueryData(systemProviderCatalogQueryKey(), [
      {
        id: "disabled",
        enabled: false,
        pluginEnabled: true,
        displayName: "Disabled",
      },
    ]);
    queryClient.setQueryData(hostProviderCliStatusQueryKey(alternate.id), {
      codex: cli,
    });
    openPicker();

    const actions = () =>
      screen.queryAllByRole("button", { name: /^Install / });

    expect(actions()).toHaveLength(1);
    expect(actions()[0].getAttribute("aria-label")).toBe(
      "Install Codex on Laptop",
    );
    act(() => {
      queryClient.setQueryData(hostsQueryKey(false), [
        { ...host, status: "disconnected", updatedAt: 1 },
        alternate,
      ]);
    });
    await waitFor(() => expect(actions()).toHaveLength(0));
    expect(sdk.hosts.installProviderCli).not.toHaveBeenCalled();
  });

  it("rechecks CLI status on reopening after an external install, without probing on hover", async () => {
    const host = makeHost();

    const { queryClient } = renderPicker({
      providerRouting: { hostId: host.id },
    });

    queryClient.setQueryData(hostsQueryKey(false), [host]);
    const key = hostProviderCliStatusQueryKey(host.id);
    const claude = missingCli("Claude Code", "claude");
    queryClient.setQueryData(key, { "claude-code": claude });
    fireEvent.focus(getTrigger());
    openPicker();
    expect(screen.getByText("Install Claude Code")).toBeTruthy();
    fireEvent.keyDown(screen.getByPlaceholderText("Search models"), {
      key: "Escape",
    });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await act(() => queryClient.invalidateQueries({ queryKey: key }));
    expect(sdk.hosts.providerCliStatus).not.toHaveBeenCalled();
    vi.mocked(sdk.hosts.providerCliStatus).mockResolvedValueOnce({
      "claude-code": {
        ...claude,
        installed: true,
        installAction: null,
        installSource: "external",
      },
    });
    openPicker();
    await waitFor(() =>
      expect(sdk.hosts.providerCliStatus).toHaveBeenCalledTimes(1),
    );
    await waitFor(() =>
      expect(screen.queryByText(/Install Claude Code|Checking…/)).toBeNull(),
    );
    expect(
      screen.getByRole("button", { name: "Opus 4.7, Medium reasoning" }),
    ).toHaveProperty("disabled", false);
  });

  it("shows a failed provider's error under its own group and keeps the other providers selectable", () => {
    renderPicker({
      modelOptions: [],
      modelValue: "",
      pickerReasoningOptions: [],
      modelLoadError: {
        providerId: "codex",
        code: "provider_unavailable",
        detail: null,
      },
    });

    openPicker();

    expect(screen.getByRole("rowheader", { name: "Codex" })).not.toBeNull();
    expect(screen.getByText("Could not load models for Codex.")).not.toBeNull();
    expect(screen.getByText("Provider plugin failed to load")).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "Opus 4.7, Medium reasoning" }),
    ).toHaveProperty("disabled", false);
  });

  it("names the missing CLI in one short line and links it to the install page", () => {
    renderPicker({
      modelOptions: [],
      modelValue: "",
      pickerReasoningOptions: [],
      pickerProviderOptions: [
        {
          value: "codex",
          label: "Codex",
          brandPrefix: "GPT-",
          installUrl: "https://developers.openai.com/codex/cli",
        },
        { value: "claude-code", label: "Claude Code", brandPrefix: "Claude " },
      ],
      modelLoadError: {
        providerId: "codex",
        code: "missing_executable",
        detail:
          "Omnyo could not find the Codex CLI on this machine. Install Codex (https://developers.openai.com/codex/cli) or put `codex` on PATH, then retry.",
      },
    });

    openPicker();

    expect(screen.getByText("Could not load models for Codex.")).not.toBeNull();
    const reason = screen.getByText("CLI not found");
    expect(reason.tagName).toBe("A");
    expect(reason.getAttribute("href")).toBe(
      "https://developers.openai.com/codex/cli",
    );
    expect(screen.queryByText(/put `codex` on PATH/)).toBeNull();
  });

  it("shows the provider's sign-in instructions beneath a signed-out model-load error", () => {
    renderPicker({
      modelOptions: [],
      modelValue: "",
      pickerReasoningOptions: [],
      modelLoadError: {
        providerId: "codex",
        code: "auth_required",
        detail:
          "Authentication required. To sign in, run this in a terminal on the machine that hosts the thread, then try again: agent login --device",
      },
    });

    openPicker();

    expect(screen.getByText("Not signed in")).not.toBeNull();
    expect(screen.getByText(/agent login --device$/)).not.toBeNull();
  });

  it("shows the underlying failure detail beneath a generic model-load error", () => {
    renderPicker({
      modelOptions: [],
      modelValue: "",
      pickerReasoningOptions: [],
      modelLoadError: {
        providerId: "codex",
        code: "failed",
        detail: "Omnyo could not find the Codex CLI on this machine.",
      },
    });

    openPicker();

    expect(screen.getByText("Could not load models for Codex.")).not.toBeNull();
    expect(
      screen.getByText("Omnyo could not find the Codex CLI on this machine."),
    ).not.toBeNull();
    expect(
      screen.getByTitle(
        "Could not load models for Codex. Omnyo could not find the Codex CLI on this machine.",
      ),
    ).not.toBeNull();
  });

  it("holds the trigger and model-list layout with skeletons while loading", () => {
    renderPicker({
      modelOptions: [],
      modelValue: "",
      pickerReasoningOptions: [],
      modelIsLoading: true,
    });

    const trigger = getTrigger();

    expect(
      trigger.querySelectorAll("[data-model-loading-placeholder]"),
    ).toHaveLength(2);
    expect(trigger.textContent).not.toContain("Loading models...");

    fireEvent.click(trigger);
    showAllModels();

    const loadingStatus = screen.getByRole("status", {
      name: "Loading models",
    });

    expect(
      loadingStatus.querySelectorAll("[data-model-loading-row]"),
    ).toHaveLength(4);
    expect(screen.queryByText("Loading models…")).toBeNull();
  });

  it("keeps the selected model visible while its reasoning levels load", () => {
    renderPicker({
      modelOptions: [
        modelRow("selected", "Selected agent model"),
        modelRow("other", "Other agent model"),
      ],
      pickerReasoningOptions: [],
      reasoningIsLoading: true,
    });

    expect(
      within(getTrigger()).getByRole("status", {
        name: "Loading reasoning levels",
      }),
    ).toBeTruthy();
    expect(getTrigger().textContent).toContain("Selected agent model");
    openPicker();
    const grid = screen.getByRole("grid", { name: "Models" });

    const pending = within(grid).getByRole("status", {
      name: "Loading reasoning levels",
    });

    expect(pending.closest("[role=row]")?.textContent).toContain(
      "Selected agent model",
    );
  });

  it("cycles models backward from a Tab-focused composer control", () => {
    const { onModelChange } = renderPicker({
      modelOptions: [
        modelRow("gpt-5.5", "GPT-5.5"),
        modelRow("gpt-5.2", "GPT-5.2"),
      ],
    });

    const target = screen.getByRole("button", { name: "Composer action" });

    expect(
      commandHandlers.get("modelPicker.cycleModelBackward")?.({ target }),
    ).toBe(true);
    expect(onModelChange).toHaveBeenCalledWith("gpt-5.2");
  });

  it("skips hidden models when cycling with the model chord", () => {
    const { onModelChange } = renderPicker({
      modelOptions: [
        modelRow("gpt-5.5", "GPT-5.5"),
        modelRow("gpt-5.2", "GPT-5.2"),
        modelRow("o3", "o3"),
      ],
      hiddenModels: { codex: ["gpt-5.2"] },
    });

    commandHandlers.get("modelPicker.cycleModel")?.({ target: getTrigger() });

    expect(onModelChange).toHaveBeenCalledExactlyOnceWith("o3");
  });

  it("cycles reasoning backward in canonical order and wraps", () => {
    const { onReasoningChange } = renderPicker({
      pickerReasoningOptions: [
        { value: "max", label: "Max" },
        { value: "low", label: "Low" },
        { value: "high", label: "High" },
      ],
      reasoningValue: "low",
    });

    expect(
      commandHandlers.get("modelPicker.cycleReasoningBackward")?.({
        target: getTrigger(),
      }),
    ).toBe(true);
    expect(onReasoningChange).toHaveBeenCalledWith("max");
  });

  it("swallows the provider cycle chord when provider switching is locked", () => {
    renderPicker({ onSelectedProviderChange: null });

    expect(
      commandHandlers.get("modelPicker.cycleProvider")?.({
        target: getTrigger(),
      }),
    ).toBe(true);
  });

  it("does not swallow the provider cycle chord outside its composer", () => {
    renderPicker({ onSelectedProviderChange: null, splitPane: true });
    const outsideTarget = document.createElement("textarea");
    document.body.append(outsideTarget);

    expect(
      commandHandlers.get("modelPicker.cycleProvider")?.({
        target: outsideTarget,
      }),
    ).toBe(false);
  });

  it("still opens the split pane's picker from an unrelated editable", () => {
    renderPicker({ splitPane: true });
    const outsideTarget = document.createElement("textarea");
    document.body.append(outsideTarget);

    act(() => {
      expect(
        commandHandlers.get("modelPicker.toggle")?.({ target: outsideTarget }),
      ).toBe(true);
    });
    expect(screen.getByRole("dialog")).not.toBeNull();
  });

  it("cycles the provider while the picker popover is open", () => {
    const { onSelectedProviderChange } = renderPicker();
    const trigger = getTrigger();

    fireEvent.click(trigger);

    expect(
      commandHandlers.get("modelPicker.cycleProvider")?.({ target: trigger }),
    ).toBe(true);
    expect(onSelectedProviderChange).toHaveBeenCalledWith("claude-code");
  });

  it("cycles the provider backward while the picker popover is open", () => {
    const { onSelectedProviderChange } = renderPicker({
      pickerProviderOptions: [
        ...providerOptions,
        { value: "cursor", label: "Cursor" },
      ],
    });

    const trigger = getTrigger();

    fireEvent.click(trigger);

    expect(
      commandHandlers.get("modelPicker.cycleProviderBackward")?.({
        target: trigger,
      }),
    ).toBe(true);
    expect(onSelectedProviderChange).toHaveBeenCalledWith("cursor");
  });

  it("marks the portaled picker as native no-drag content", () => {
    renderPicker();
    openPicker();

    expect(
      screen.getByRole("dialog").getAttribute("data-omnyo-portaled-overlay"),
    ).toBe("");
  });

  it("caps the desktop picker and scrolls only the model grid", () => {
    renderPicker({
      modelOptions: manyCodexModels,
      serviceTierOptions: [{ id: "fast", label: "Fast" }],
      serviceTierValue: "default",
    });

    openPicker();

    const menu = screen.getByRole("dialog");
    expect(menu.className).toContain(
      "max-h-[min(var(--radix-popover-content-available-height),calc(100dvh-0.5rem))]",
    );
    expect(menu.className).toContain("overflow-hidden");

    const scrollers = [
      ...(menu.className.includes("overflow-y-auto") ? [menu] : []),
      ...menu.querySelectorAll<HTMLElement>("[class*='overflow-y-auto']"),
    ];

    expect(scrollers).toHaveLength(1);

    const models = screen.getByRole("grid", { name: "Models" });
    expect(scrollers[0]).toBe(models);
    expect(models.className).toContain("overscroll-contain");
    expect(models.className).toContain("max-h-[20rem]");
    expect(
      menu.contains(
        screen.getByRole("button", { name: "Fast mode, faster responses" }),
      ),
    ).toBe(false);
  });

  it("fits the compact drawer to the favorites, then holds All models at a steady height", async () => {
    renderPicker({
      compact: true,
      modelOptions: manyCodexModels,
      favorites: [favoriteOf("gpt-5.5", "medium")],
    });

    openFavorites();
    await screen.findByRole("grid", { name: "Models" });

    const drawerClasses = () =>
      screen.getByRole("dialog").className.split(/\s+/);

    expect(drawerClasses()).not.toContain("h-[min(40rem,85dvh)]");
    expect(drawerClasses()).toContain(
      "max-h-[min(40rem,85dvh,calc(92dvh-var(--omnyo-drawer-keyboard-inset,0px)))]",
    );

    showAllModels();

    expect(drawerClasses()).toContain("h-[min(40rem,85dvh)]");
    expect(drawerClasses().join(" ")).not.toContain("100dvh");
    expect(
      (await screen.findByRole("grid", { name: "Models" })).className,
    ).not.toContain("max-h-");
  });

  it("compact: opens straight on All models at its steady height when there are no favorites", async () => {
    renderPicker({ compact: true, modelOptions: manyCodexModels });

    openFavorites();

    expect(await screen.findByPlaceholderText("Search models")).not.toBeNull();
    expect(screen.getByRole("dialog").className.split(/\s+/)).toContain(
      "h-[min(40rem,85dvh)]",
    );
  });

  it("commits a cell as one provider, model and reasoning tuple, then closes and refocuses the composer", async () => {
    const {
      onSelectionChange,
      onModelChange,
      onReasoningChange,
      onSelectedProviderChange,
    } = renderPicker();

    const trigger = getTrigger();

    fireEvent.click(trigger);
    showAllModels();
    fireEvent.click(
      screen.getByRole("button", { name: "Opus 4.7, Medium reasoning" }),
    );

    expect(onSelectionChange).toHaveBeenCalledExactlyOnceWith({
      providerId: "claude-code",
      model: "claude-opus-4-7",
      reasoningLevel: "medium",
    });
    expect(onModelChange).not.toHaveBeenCalled();
    expect(onReasoningChange).not.toHaveBeenCalled();
    expect(onSelectedProviderChange).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() =>
      expect(dispatchCommand).toHaveBeenCalledWith("composer.focus", trigger),
    );
  });

  it("commits a model name at the nearest reasoning level it offers", () => {
    const { onSelectionChange } = renderPicker({
      reasoningValue: "high",
      alternateProviderModels: [
        availableModel({
          value: "claude-haiku-4-5",
          label: "Claude Haiku 4.5",
          isDefault: true,
          efforts: ["low", "medium"],
        }),
      ],
    });

    openPicker();
    fireEvent.click(screen.getByRole("button", { name: "Haiku 4.5" }));

    expect(onSelectionChange).toHaveBeenCalledExactlyOnceWith({
      providerId: "claude-code",
      model: "claude-haiku-4-5",
      reasoningLevel: "medium",
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("marks other providers as a new chat in an existing chat and leaves the routing to the composer", () => {
    const onStart = vi.fn();

    const { onSelectionChange } = renderPicker({
      handoff: {
        sourceProviderId: "codex",
        active: false,
        onStart,
        onExit: vi.fn(),
      },
    });

    openPicker();

    const pills = screen.getAllByText("New chat");
    expect(pills).toHaveLength(1);
    expect(pills[0].closest('[role="rowheader"]')?.textContent).toContain(
      "Claude Code",
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Opus 4.7, Medium reasoning" }),
    );

    expect(onSelectionChange).toHaveBeenCalledExactlyOnceWith({
      providerId: "claude-code",
      model: "claude-opus-4-7",
      reasoningLevel: "medium",
    });
    expect(onStart).not.toHaveBeenCalled();
  });

  it("starts a same-provider handoff from its row and closes", () => {
    const onStart = vi.fn();

    const { onSelectionChange } = renderPicker({
      pickerProviderOptions: providerOptions.filter(
        (provider) => provider.value === "codex",
      ),
      handoff: {
        sourceProviderId: "codex",
        active: false,
        onStart,
        onExit: vi.fn(),
      },
    });

    openPicker();
    fireEvent.click(
      screen.getByRole("button", { name: "Handoff to new chat" }),
    );

    expect(onStart).toHaveBeenCalledOnce();
    expect(onSelectionChange).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("offers the exit control while a handoff is active", () => {
    const onExit = vi.fn();

    renderPicker({
      handoff: {
        sourceProviderId: "codex",
        active: true,
        onStart: vi.fn(),
        onExit,
      },
    });

    openPicker();

    expect(
      screen.queryByRole("button", { name: "Handoff to new chat" }),
    ).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Exit handoff" }));
    expect(onExit).toHaveBeenCalledOnce();
  });

  it("hides the search cursor on pointer motion and preserves keyboard commit", () => {
    const { onSelectionChange } = renderPicker({
      modelOptions: [
        modelRow("gpt-6.1-sol", "GPT-6.1-Sol", {
          reasoningOptions: codexLadder,
        }),
        modelRow("gpt-6-astra", "GPT-6-Astra", {
          reasoningOptions: codexLadder,
        }),
        modelRow("gpt-6-luna", "GPT-6-Luna", { reasoningOptions: codexLadder }),
        modelRow("gpt-5.6-mini", "GPT-5.6-Mini"),
        modelRow("gpt-5.6-nano", "GPT-5.6-Nano"),
        modelRow("o3", "o3"),
      ],
      modelValue: "gpt-6-astra",
    });

    openPicker();
    const search = screen.getByPlaceholderText("Search models");
    fireEvent.change(search, { target: { value: "sol xh" } });

    expect(
      screen
        .getByRole("button", { name: "6.1-Sol, Extra High reasoning" })
        .hasAttribute("data-landing"),
    ).toBe(true);

    const target = screen.getByRole("button", {
      name: "6.1-Sol, High reasoning",
    });

    fireEvent.pointerMove(target, { pointerType: "touch" });
    expect(document.querySelectorAll("[data-landing]")).toHaveLength(1);
    fireEvent.pointerMove(target, { pointerType: "mouse" });
    expect(document.querySelectorAll("[data-landing]")).toHaveLength(0);
    expect((search as HTMLInputElement).value).toBe("sol xh");
    expect(screen.queryByRole("button", { name: "6-Astra" })).toBeNull();
    expect(onSelectionChange).not.toHaveBeenCalled();

    fireEvent.keyDown(search, { key: "ArrowDown" });
    expect(
      screen
        .getByRole("button", { name: "6.1-Sol, Extra High reasoning" })
        .hasAttribute("data-landing"),
    ).toBe(true);
    fireEvent.pointerMove(target, { pointerType: "mouse" });
    expect(document.querySelectorAll("[data-landing]")).toHaveLength(0);
    fireEvent.keyDown(search, { key: "Enter" });

    expect(onSelectionChange).toHaveBeenCalledExactlyOnceWith({
      providerId: "codex",
      model: "gpt-6.1-sol",
      reasoningLevel: "xhigh",
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("adds and removes the current selection as a favorite without closing", () => {
    const { store, onSelectionChange } = renderPicker();

    openFavorites();
    fireEvent.click(screen.getByRole("button", { name: "Back to favorites" }));
    fireEvent.click(screen.getByRole("button", { name: "Add to favorites" }));

    expect(store.get(modelPickerFavoritesAtom)).toEqual([
      favoriteOf("gpt-5.5", "medium"),
    ]);

    const remove = screen.getByRole("button", {
      name: "Remove from favorites",
    });

    expect(remove.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(remove);
    expect(store.get(modelPickerFavoritesAtom)).toEqual([]);
    expect(screen.getByRole("dialog")).not.toBeNull();
    expect(onSelectionChange).not.toHaveBeenCalled();
  });

  it("hides, shows and stars models in edit mode without committing", () => {
    const { store, onSelectionChange } = renderPicker({
      modelOptions: [
        modelRow("gpt-5.5", "GPT-5.5"),
        modelRow("gpt-5.2", "GPT-5.2"),
      ],
      moreModelOptions: [modelRow("gpt-4.1", "GPT-4.1")],
      hiddenModels: { codex: ["gpt-4.1"] },
    });

    openPicker();
    expect(screen.getByRole("button", { name: "1 more" })).not.toBeNull();
    expect(screen.queryByRole("button", { name: "4.1" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Show 4.1" }));
    expect(store.get(modelPickerHiddenModelsAtom)).toEqual({});

    fireEvent.click(screen.getByRole("button", { name: "Hide 5.2" }));
    expect(store.get(modelPickerHiddenModelsAtom)).toEqual({
      codex: ["gpt-5.2"],
    });

    fireEvent.click(
      screen.getByRole("button", { name: "Favorite 5.5 at High" }),
    );
    expect(store.get(modelPickerFavoritesAtom)).toEqual([
      favoriteOf("gpt-5.5", "high"),
    ]);

    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByRole("button", { name: "Hide 5.2" })).toBeNull();
    expect(screen.getByRole("dialog")).not.toBeNull();
    expect(onSelectionChange).not.toHaveBeenCalled();
  });

  it("adds and removes a level favorite from its right-click menu without moving the level", async () => {
    const { store, onSelectionChange } = renderPicker();

    openPicker();
    const high = screen.getByRole("button", { name: "5.5, High reasoning" });

    expect(high.querySelector("[data-model-favorite-mark]")).toBeNull();
    expect(fireEvent.mouseDown(high, { button: 2 })).toBe(false);
    fireEvent.contextMenu(high);

    const addMenu = await screen.findByRole("menu", {
      name: "5.5 · High actions",
    });

    fireEvent.click(
      within(addMenu).getByRole("menuitem", { name: "Add to favorites" }),
    );

    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByPlaceholderText("Search models"),
      );
    });
    expect(store.get(modelPickerFavoritesAtom)).toEqual([
      favoriteOf("gpt-5.5", "high"),
    ]);

    const marked = screen.getByRole("button", {
      name: "5.5, High reasoning, favorite",
    });

    expect(marked).toBe(high);
    expect(marked.querySelector("[data-model-favorite-mark]")).not.toBeNull();

    fireEvent.contextMenu(marked);

    const removeMenu = await screen.findByRole("menu", {
      name: "5.5 · High actions",
    });

    fireEvent.click(
      within(removeMenu).getByRole("menuitem", {
        name: "Remove from favorites",
      }),
    );

    expect(store.get(modelPickerFavoritesAtom)).toEqual([]);
    expect(high.querySelector("[data-model-favorite-mark]")).toBeNull();
    expect(screen.getByRole("dialog")).not.toBeNull();
    expect(onSelectionChange).not.toHaveBeenCalled();
  });

  it("favorites the level a model name would apply when the name is right-clicked", async () => {
    const { store } = renderPicker({
      modelOptions: [
        modelRow("gpt-5.5", "GPT-5.5"),
        modelRow("gpt-5.2", "GPT-5.2"),
      ],
      reasoningValue: "high",
    });

    openPicker();
    fireEvent.contextMenu(screen.getByRole("button", { name: "5.2" }));

    const menu = await screen.findByRole("menu", {
      name: "5.2 · High actions",
    });

    fireEvent.click(
      within(menu).getByRole("menuitem", { name: "Add to favorites" }),
    );

    expect(store.get(modelPickerFavoritesAtom)).toEqual([
      favoriteOf("gpt-5.2", "high"),
    ]);
  });

  it("adds the dashed current selection from its right-click menu in the favorites rows", async () => {
    const { store, onSelectionChange } = renderPicker();

    openFavorites();
    fireEvent.click(screen.getByRole("button", { name: "Back to favorites" }));
    fireEvent.contextMenu(
      within(screen.getByRole("rowgroup", { name: "Favorites" })).getByRole(
        "button",
        { name: "Switch to GPT-5.5, Medium" },
      ),
    );

    const menu = await screen.findByRole("menu", {
      name: "GPT-5.5 · Medium actions",
    });

    fireEvent.click(
      within(menu).getByRole("menuitem", { name: "Add to favorites" }),
    );

    expect(store.get(modelPickerFavoritesAtom)).toEqual([
      favoriteOf("gpt-5.5", "medium"),
    ]);
    expect(
      screen
        .getByRole("button", { name: "Remove from favorites" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(onSelectionChange).not.toHaveBeenCalled();
  });

  it("closes the right-click menu on a grid click without applying what was clicked", async () => {
    const { onSelectionChange, onReasoningChange } = renderPicker({
      modelOptions: [
        modelRow("gpt-5.5", "GPT-5.5"),
        modelRow("gpt-5.2", "GPT-5.2"),
      ],
    });

    openPicker();
    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByPlaceholderText("Search models"),
      );
    });
    fireEvent.contextMenu(
      screen.getByRole("button", { name: "5.5, High reasoning" }),
    );

    const menu = await screen.findByRole("menu", {
      name: "5.5 · High actions",
    });

    fireEvent.keyDown(menu, { key: "ArrowRight" });
    fireEvent.keyDown(menu, { key: "r" });
    expect(onReasoningChange).not.toHaveBeenCalled();
    expect(screen.getByRole("menu")).toBe(menu);

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    const other = screen.getByRole("button", { name: "5.2" });

    fireEvent.pointerDown(other, { button: 0 });
    fireEvent.click(other);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(onSelectionChange).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).not.toBeNull();

    fireEvent.pointerDown(other, { button: 0 });
    fireEvent.click(other);
    expect(onSelectionChange).toHaveBeenCalledOnce();
  });

  it("offers no favorite menu for a model without reasoning levels", () => {
    const { store } = renderPicker({
      modelOptions: [
        modelRow("gpt-5.5", "GPT-5.5"),
        modelRow("codex-mini", "Codex Mini", { reasoningOptions: [] }),
      ],
    });

    openPicker();
    expect(
      fireEvent.contextMenu(screen.getByRole("button", { name: "Codex Mini" })),
    ).toBe(true);
    expect(screen.queryByRole("menu")).toBeNull();

    fireEvent.contextMenu(
      screen.getByRole("button", { name: "5.5, High reasoning" }),
    );
    expect(
      screen.getByRole("menu", { name: "5.5 · High actions" }),
    ).not.toBeNull();
    expect(store.get(modelPickerFavoritesAtom)).toEqual([]);
  });

  it("removes a favorite from the favorites rows by right-click", async () => {
    const gpt52High = favoriteOf("gpt-5.2", "high");
    const gpt55Medium = favoriteOf("gpt-5.5", "medium");

    const { store, onSelectionChange } = renderPicker({
      modelOptions: [
        modelRow("gpt-5.5", "GPT-5.5"),
        modelRow("gpt-5.2", "GPT-5.2"),
      ],
      favorites: [gpt55Medium, gpt52High],
    });

    openFavorites();
    fireEvent.contextMenu(
      within(screen.getByRole("rowgroup", { name: "Favorites" })).getByRole(
        "button",
        { name: "Switch to GPT-5.2, High" },
      ),
    );

    const menu = await screen.findByRole("menu", {
      name: "GPT-5.2 · High actions",
    });

    fireEvent.click(
      within(menu).getByRole("menuitem", { name: "Remove from favorites" }),
    );

    expect(store.get(modelPickerFavoritesAtom)).toEqual([gpt55Medium]);
    expect(onSelectionChange).not.toHaveBeenCalled();
  });

  it("offers no add from the right-click menu once favorites are full", async () => {
    const full = Array.from(
      { length: MODEL_PICKER_FAVORITES_MAX },
      (_, index) =>
        favoriteOf(`claude-extra-${index}`, "medium", "default", "claude-code"),
    );

    const { store } = renderPicker({ favorites: full });

    openPicker();
    fireEvent.contextMenu(
      screen.getByRole("button", { name: "5.5, High reasoning" }),
    );

    const menu = await screen.findByRole("menu", {
      name: "5.5 · High actions",
    });

    const add = within(menu).getByRole("menuitem", {
      name: "Add to favorites",
    });

    expect(add.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(add);
    expect(store.get(modelPickerFavoritesAtom)).toEqual(full);
  });

  it("stars a cell at the default tier whatever the current speed", () => {
    const fast = { id: "fast", label: "Fast" };
    const ultrafast = { id: "ultrafast", label: "Ultrafast" };

    const { store } = renderPicker({
      selectedProviderId: "claude-code",
      pickerProviderOptions: providerOptions.filter(
        (provider) => provider.value === "claude-code",
      ),
      alternateProvider: makeProviderInfo({
        id: "claude-code",
        displayName: "Claude Code",
        capabilities: { supportsServiceTier: true },
      }),
      modelOptions: [
        modelRow("opus", "Opus", { serviceTierOptions: [fast, ultrafast] }),
        modelRow("sonnet", "Sonnet", { serviceTierOptions: [fast] }),
      ],
      serviceTierOptions: [fast, ultrafast],
      serviceTierValue: "ultrafast",
    });

    openPicker();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Favorite Opus at High" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Favorite Sonnet at High" }),
    );

    expect(store.get(modelPickerFavoritesAtom)).toEqual([
      favoriteOf("opus", "high", "default", "claude-code"),
      favoriteOf("sonnet", "high", "default", "claude-code"),
    ]);

    for (const name of ["Favorite Opus at High", "Favorite Sonnet at High"]) {
      expect(
        within(screen.getByRole("grid", { name: "Models" }))
          .getAllByRole("button", { name })
          .every((button) => button.getAttribute("aria-pressed") === "true"),
      ).toBe(true);
    }
  });

  it("folds a hidden model into its provider's more row and still finds it by search", () => {
    const { onSelectionChange } = renderPicker({
      modelOptions: manyCodexModels,
      moreModelOptions: [modelRow("gpt-4.1-legacy", "GPT-4.1 Legacy")],
      hiddenModels: { codex: ["gpt-4.1-legacy"] },
    });

    openPicker();
    expect(screen.queryByRole("button", { name: "4.1 Legacy" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "1 more" }));
    expect(screen.getByRole("button", { name: "4.1 Legacy" })).not.toBeNull();
    expect(screen.getByRole("dialog")).not.toBeNull();

    const search = screen.getByPlaceholderText("Search models");
    fireEvent.change(search, { target: { value: "legacy" } });
    fireEvent.keyDown(search, { key: "Enter" });

    expect(onSelectionChange).toHaveBeenCalledExactlyOnceWith({
      providerId: "codex",
      model: "gpt-4.1-legacy",
      reasoningLevel: "medium",
    });
  });

  it("keeps a selected hidden model in the main list", () => {
    renderPicker({
      modelOptions: [
        modelRow("gpt-5.5", "GPT-5.5"),
        modelRow("gpt-5.2", "GPT-5.2"),
      ],
      hiddenModels: { codex: ["gpt-5.5"] },
    });

    openPicker();

    expect(
      screen
        .getByRole("button", { name: "5.5, Medium reasoning" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.queryByRole("button", { name: "1 more" })).toBeNull();
  });

  it("shows an unavailable favorite with its reason and never applies it", () => {
    const { onSelectionChange } = renderPicker({
      favorites: [
        favoriteOf("gpt-9", "medium"),
        favoriteOf("claude-opus-4-7", "medium", "default", "claude-code"),
      ],
    });

    openFavorites();

    const missing = screen.getByTitle("Not on this machine").closest("button");
    expect(missing?.getAttribute("aria-disabled")).toBe("true");

    if (missing) fireEvent.click(missing);
    expect(onSelectionChange).not.toHaveBeenCalled();
    expect(screen.getByText("Not on this machine")).not.toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: "Switch to Claude Opus 4.7, Medium" }),
    );

    expect(onSelectionChange).toHaveBeenCalledExactlyOnceWith(
      favoriteOf("claude-opus-4-7", "medium", "default", "claude-code"),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows an unavailable favorite's reason in-flow inside favorites only while that chip has focus", () => {
    renderPicker({
      favorites: [
        favoriteOf("gpt-9", "medium"),
        favoriteOf("claude-opus-4-7", "medium", "default", "claude-code"),
      ],
    });

    openFavorites();

    const reason = () =>
      document.querySelector<HTMLElement>("[data-model-favorite-reason]");

    const missing = screen.getByTitle("Not on this machine").closest("button");

    if (missing === null) throw new Error("missing favorite chip");
    expect(reason()).toBeNull();

    act(() => missing.focus());
    expect(reason()?.textContent).toBe("Not on this machine");
    expect(reason()?.className).not.toContain("absolute");
    expect(reason()?.closest('[role="rowgroup"]')).toBe(
      screen.getByRole("rowgroup", { name: "Favorites" }),
    );
    expect(missing.getAttribute("aria-describedby")).toBe(reason()?.id);

    act(() =>
      screen
        .getByRole("button", { name: "Switch to Claude Opus 4.7, Medium" })
        .focus(),
    );
    expect(reason()).toBeNull();

    act(() => missing.focus());
    expect(reason()).not.toBeNull();

    act(() => screen.getByRole("grid", { name: "Models" }).focus());
    expect(reason()).toBeNull();
  });

  it("compact: keeps an unavailable favorite's reason inline inside the favorites rows", () => {
    const flushFrames = stubAnimationFrames();
    renderPicker({
      compact: true,
      favorites: [favoriteOf("gpt-9", "medium")],
    });

    openPicker();
    flushFrames();

    const missing = screen.getByTitle("Not on this machine").closest("button");

    if (missing === null) throw new Error("missing favorite chip");
    act(() => missing.focus());

    const reason = document.querySelector<HTMLElement>(
      "[data-model-favorite-reason]",
    );

    expect(reason?.textContent).toBe("Not on this machine");
    expect(reason?.className).not.toContain("absolute");
    expect(reason?.closest('[role="rowgroup"]')).toBe(
      screen.getByRole("rowgroup", { name: "Favorites" }),
    );
  });

  it("starts on the current favorite and moves through favorites rows by keyboard before committing with Enter", () => {
    const { onSelectionChange, onReasoningChange } = renderPicker({
      modelOptions: [
        modelRow("gpt-5.5", "GPT-5.5", { reasoningOptions: codexLadder }),
        modelRow("gpt-5.2", "GPT-5.2"),
      ],
      pickerReasoningOptions: codexLadder,
      favorites: [
        favoriteOf("gpt-5.5", "medium"),
        favoriteOf("gpt-5.5", "xhigh"),
        favoriteOf("gpt-5.2", "high"),
      ],
      onSelectedProviderChange: null,
    });

    openFavorites();

    const grid = screen.getByRole("grid", { name: "Models" });

    const [sol, gpt52] = within(
      screen.getByRole("rowgroup", { name: "Favorites" }),
    ).getAllByRole("row");

    const cursor = () =>
      document.getElementById(grid.getAttribute("aria-activedescendant") ?? "");

    const rings = () =>
      [...document.querySelectorAll("[data-landing]")].map((cell) =>
        cell.getAttribute("aria-label"),
      );

    expect(cursor()).toBe(sol);
    expect(rings()).toEqual([]);

    fireEvent.keyDown(grid, { key: "ArrowRight" });
    fireEvent.keyDown(grid, { key: "ArrowRight" });

    expect(rings()).toEqual(["Switch to GPT-5.5, Extra High"]);
    expect(onReasoningChange).not.toHaveBeenCalled();

    fireEvent.keyDown(grid, { key: "ArrowDown" });
    expect(cursor()).toBe(gpt52);
    fireEvent.keyDown(grid, { key: "ArrowDown" });
    expect(cursor()?.getAttribute("data-model-matrix-row")).toBe("all-models");

    fireEvent.keyDown(grid, { key: "ArrowUp" });
    fireEvent.keyDown(grid, { key: "ArrowUp" });
    fireEvent.keyDown(grid, { key: "ArrowRight" });
    fireEvent.keyDown(grid, { key: "ArrowLeft" });
    fireEvent.keyDown(grid, { key: "ArrowRight" });
    expect(rings()).toEqual(["Switch to GPT-5.5, Extra High"]);

    fireEvent.keyDown(grid, { key: "Enter" });

    expect(onSelectionChange).toHaveBeenCalledExactlyOnceWith(
      favoriteOf("gpt-5.5", "xhigh"),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("applies a favorites row's closest favorite when its name is clicked", () => {
    const { onSelectionChange } = renderPicker({
      modelOptions: [
        modelRow("gpt-5.5", "GPT-5.5", { reasoningOptions: codexLadder }),
        modelRow("gpt-5.2", "GPT-5.2"),
      ],
      pickerReasoningOptions: codexLadder,
      favorites: [
        favoriteOf("gpt-5.5", "medium"),
        favoriteOf("gpt-5.2", "high"),
      ],
      onSelectedProviderChange: null,
    });

    openFavorites();

    const [, gpt52] = within(
      screen.getByRole("rowgroup", { name: "Favorites" }),
    ).getAllByRole("row");

    const name = gpt52.querySelector<HTMLElement>("[data-model-favorite-name]");

    expect(name?.getAttribute("aria-hidden")).toBe("true");
    fireEvent.click(name as HTMLElement);

    expect(onSelectionChange).toHaveBeenCalledExactlyOnceWith(
      favoriteOf("gpt-5.2", "high"),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps favorites rows in the favorites view and out of All models search", () => {
    renderPicker({
      modelOptions: manyCodexModels,
      favorites: [favoriteOf("gpt-5.2", "high")],
    });

    openFavorites();
    expect(screen.getByRole("rowgroup", { name: "Favorites" })).not.toBeNull();

    showAllModels();
    fireEvent.change(screen.getByPlaceholderText("Search models"), {
      target: { value: "5.2" },
    });
    expect(screen.queryByRole("rowgroup", { name: "Favorites" })).toBeNull();
    expect(screen.getByRole("button", { name: "5.2" })).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Back to favorites" }));
    expect(screen.getByRole("rowgroup", { name: "Favorites" })).not.toBeNull();
    expect(screen.queryByPlaceholderText("Search models")).toBeNull();
  });

  it("aligns reasoning columns across providers with one shared Ultra column", () => {
    renderPicker({
      modelOptions: [
        modelRow("gpt-6.1-sol", "GPT-6.1-Sol", {
          reasoningOptions: codexLadder,
        }),
      ],
      alternateProviderModels: [
        availableModel({
          value: "claude-opus-5-5",
          label: "Claude Opus 5.5",
          isDefault: true,
          efforts: ["max", "medium", "ultracode", "high", "xhigh"],
        }),
      ],
    });

    openPicker();

    const cellsOf = (name: string) => [
      ...(screen
        .getByRole("button", { name })
        .closest<HTMLElement>('[role="row"]')
        ?.querySelectorAll<HTMLElement>('[role="gridcell"]') ?? []),
    ];

    const levelsOf = (name: string) =>
      cellsOf(name)
        .slice(1)
        .map(
          (cell) =>
            cell
              .querySelector("[data-model-matrix-cell]")
              ?.getAttribute("data-model-matrix-cell") ?? "-",
        );

    expect(screen.queryAllByRole("columnheader")).toEqual([]);
    expect(levelsOf("6.1-Sol")).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
      "-",
      "-",
    ]);
    expect(levelsOf("Opus 5.5")).toEqual([
      "-",
      "medium",
      "high",
      "xhigh",
      "max",
      "ultracode",
    ]);
    expect(
      screen.queryByRole("button", { name: "6.1-Sol, Ultracode reasoning" }),
    ).toBeNull();
  });

  it("keeps an Ultra selection in the Ultra column when switching provider by name", () => {
    const { onSelectionChange } = renderPicker({
      modelOptions: [
        modelRow("gpt-6.1-sol", "GPT-6.1-Sol", {
          reasoningOptions: [
            ...codexLadder,
            { value: "ultra", label: "Ultra" },
          ],
        }),
      ],
      pickerReasoningOptions: [
        ...codexLadder,
        { value: "ultra", label: "Ultra" },
      ],
      reasoningValue: "ultra",
      alternateProviderModels: [
        availableModel({
          value: "claude-opus-5-5",
          label: "Claude Opus 5.5",
          isDefault: true,
          efforts: ["high", "xhigh", "ultracode", "max"],
        }),
      ],
    });

    openPicker();
    fireEvent.click(screen.getByRole("button", { name: "Opus 5.5" }));

    expect(onSelectionChange).toHaveBeenCalledExactlyOnceWith({
      providerId: "claude-code",
      model: "claude-opus-5-5",
      reasoningLevel: "ultracode",
    });
  });

  it("keeps duplicate Pi models distinct by their nested provider", () => {
    const apiModel = "openai/gpt-5.3-codex-spark";
    const subscriptionModel = "openai-codex/gpt-5.3-codex-spark";
    const modelLabel = "GPT-5.3 Codex Spark";

    const { onSelectionChange } = renderPicker({
      modelOptions: [
        modelRow(apiModel, modelLabel, { routeProviderId: "openai" }),
        modelRow(subscriptionModel, modelLabel, {
          routeProviderId: "openai-codex",
        }),
      ],
      modelValue: subscriptionModel,
      pickerProviderOptions: [{ value: "pi", label: "Pi" }],
      selectedProviderId: "pi",
    });

    const trigger = getTrigger();

    expect(trigger.textContent).toContain(modelLabel);
    expect(trigger.textContent).not.toContain("openai-codex");

    fireEvent.click(trigger);
    showAllModels();

    expect(screen.getAllByText(modelLabel)).toHaveLength(3);
    const apiQualifier = screen.getByText("openai");
    expect(screen.getByText("openai-codex")).not.toBeNull();

    fireEvent.click(apiQualifier);

    expect(onSelectionChange).toHaveBeenCalledExactlyOnceWith({
      providerId: "pi",
      model: apiModel,
      reasoningLevel: "medium",
    });
  });

  it("uses picker search policy and commits the first match with Enter", () => {
    const { onSelectionChange } = renderPicker({
      modelOptions: manyCodexModels,
    });

    openPicker();

    const search = screen.getByPlaceholderText("Search models");
    fireEvent.change(search, { target: { value: "o4m" } });

    expect(screen.getByText("o4-mini")).not.toBeNull();
    expect(screen.queryByText("Sonnet")).toBeNull();

    fireEvent.keyDown(search, { key: "Enter" });

    expect(onSelectionChange).toHaveBeenCalledExactlyOnceWith({
      providerId: "codex",
      model: "o4-mini",
      reasoningLevel: "medium",
    });
  });

  it("ranks primary and selected-only model matches together", () => {
    const looseMatch = "Super GPT-4 Compatibility";
    const directMatch = "GPT-4 Turbo";

    renderPicker({
      modelOptions: [
        modelRow("super-gpt-4", looseMatch),
        modelRow("alpha", "Alpha"),
        modelRow("beta", "Beta"),
        modelRow("gamma", "Gamma"),
        modelRow("delta", "Delta"),
      ],
      moreModelOptions: [modelRow("gpt-4-turbo", directMatch)],
      pickerProviderOptions: [{ value: "codex", label: "Codex" }],
    });

    openPicker();
    fireEvent.change(screen.getByPlaceholderText("Search models"), {
      target: { value: "gpt4" },
    });

    const directResult = screen.getByText(directMatch);
    const looseResult = screen.getAllByText(looseMatch).at(-1);
    expect(looseResult).toBeTruthy();

    if (!looseResult) return;
    expect(
      directResult.compareDocumentPosition(looseResult) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).not.toBe(0);
  });

  it("returns the results viewport to the top when searching", () => {
    renderPicker({ modelOptions: manyCodexModels });

    openPicker();

    const search = screen.getByPlaceholderText("Search models");
    const list = screen.getByRole("grid", { name: "Models" });
    list.scrollTop = 120;

    fireEvent.change(search, { target: { value: "o4" } });

    expect(list.scrollTop).toBe(0);
  });

  it("resets retained mobile browse state after the drawer closes", () => {
    const flushFrames = stubAnimationFrames();
    renderPicker({ compact: true, modelOptions: manyCodexModels });

    const trigger = getTrigger();

    fireEvent.click(trigger);
    flushFrames();

    const search = screen.getByPlaceholderText(
      "Search models",
    ) as HTMLInputElement;

    fireEvent.change(search, { target: { value: "o4" } });
    expect(search.value).toBe("o4");

    fireEvent.keyDown(document, { key: "Escape" });

    const drawer = document.querySelector<HTMLElement>(
      "[data-persistent-drawer-content]",
    );

    fireEvent.transitionEnd(drawer as HTMLElement, {
      propertyName: "transform",
    });
    fireEvent.click(trigger);

    expect(
      (screen.getByPlaceholderText("Search models") as HTMLInputElement).value,
    ).toBe("");
    expect(screen.getByText("o4-mini")).not.toBeNull();
  });

  it("reaches selected-only models by keyboard once a search flattens them", () => {
    const { onSelectionChange } = renderPicker({
      modelOptions: manyCodexModels,
      moreModelOptions: [modelRow("gpt-4.1-legacy", "GPT-4.1 Legacy")],
    });

    openPicker();

    const search = screen.getByPlaceholderText("Search models");
    fireEvent.change(search, { target: { value: "legacy" } });

    expect(screen.getByText("4.1 Legacy")).not.toBeNull();

    fireEvent.keyDown(search, { key: "ArrowDown" });
    fireEvent.keyDown(search, { key: "Enter" });

    expect(onSelectionChange).toHaveBeenCalledExactlyOnceWith({
      providerId: "codex",
      model: "gpt-4.1-legacy",
      reasoningLevel: "medium",
    });
  });

  it("compact: keeps the speed control outside the scrollable model grid", () => {
    const flushFrames = stubAnimationFrames();
    renderPicker({
      compact: true,
      modelOptions: manyCodexModels,
      serviceTierOptions: [{ id: "fast", label: "Fast" }],
      serviceTierValue: "default",
    });

    openPicker();
    flushFrames();

    const modelGrid = screen.getByRole("grid", { name: "Models" });

    const speed = screen.getByRole("button", {
      name: "Fast mode, faster responses",
    });

    expect(screen.getByRole("dialog").contains(speed)).toBe(false);

    for (const className of [
      "min-h-0",
      "flex-1",
      "overflow-y-auto",
      "overscroll-contain",
    ]) {
      expect(modelGrid.classList.contains(className)).toBe(true);
    }

    const scrollParents: string[] = [];

    for (
      let element = modelGrid.parentElement;
      element !== null && element.getAttribute("role") !== "dialog";
      element = element.parentElement
    ) {
      if (element.classList.contains("overflow-y-auto")) {
        scrollParents.push(element.className);
      }
    }

    expect(scrollParents).toEqual([]);
  });

  it("closes when focus leaves the window, as a click into a preview or browser panel does", () => {
    renderPicker({ modelOptions: manyCodexModels });
    openPicker();

    expect(screen.getByRole("dialog")).not.toBeNull();

    act(() => {
      window.dispatchEvent(new Event("blur"));
    });

    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("leaves unclaimed grid and notice clicks for the document menu", () => {
    renderPicker({
      modelNotice: {
        providerId: "codex",
        message: "OpenAI used up",
        detail: "Showing another account",
        until: Date.now() + 2 * 60 * 60 * 1000,
      },
    });
    openPicker();
    const listener = vi.fn();
    document.addEventListener("contextmenu", listener);

    try {
      expect(
        fireEvent.contextMenu(screen.getByRole("grid", { name: "Models" })),
      ).toBe(true);
      expect(
        fireEvent.contextMenu(screen.getByText("Showing another account")),
      ).toBe(true);
      expect(listener).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole("menu")).toBeNull();
    } finally {
      document.removeEventListener("contextmenu", listener);
    }
  });

  it("explains a provider's account notice once in Favorites and under its All models header", () => {
    renderPicker({
      modelOptions: manyCodexModels,
      favorites: [favoriteOf("gpt-5.5", "medium")],
      modelNotice: {
        providerId: "codex",
        message: "OpenAI used up",
        detail: "Showing openai2@",
        until: Date.now() + 2 * 60 * 60 * 1000,
      },
    });
    openFavorites();

    const favoritesLine = document.querySelector(
      '[data-model-picker-notice="codex"]',
    );

    expect(favoritesLine?.textContent).toMatch(
      /^OpenAI used up until .+ · Showing openai2@$/u,
    );

    showAllModels();

    const headerNotice = document.querySelector(
      '[data-model-picker-notice="codex"]',
    );

    expect(headerNotice?.textContent).toMatch(
      /^OpenAI used up until .+Showing openai2@$/u,
    );
    expect(
      document.querySelectorAll('[data-model-picker-notice="codex"]'),
    ).toHaveLength(1);
  });

  it("keeps another provider's notice out of Favorites unless one of its models is a favorite", () => {
    renderPicker({
      modelOptions: manyCodexModels,
      favorites: [favoriteOf("gpt-5.5", "medium")],
      alternateModelNotice: {
        providerId: "claude-code",
        message: "claude@ used up",
        detail: "Using claude2@",
        until: null,
      },
    });
    openFavorites();

    expect(
      document.querySelector('[data-model-picker-notice="claude-code"]'),
    ).toBeNull();

    showAllModels();

    expect(
      document.querySelector('[data-model-picker-notice="claude-code"]')
        ?.textContent,
    ).toBe("claude@ used upUsing claude2@");
  });

  it("drops a notice once its reset time has passed", () => {
    renderPicker({
      modelOptions: manyCodexModels,
      favorites: [favoriteOf("gpt-5.5", "medium")],
      modelNotice: {
        providerId: "codex",
        message: "OpenAI used up",
        detail: "Showing openai2@",
        until: Date.now() - 1000,
      },
    });
    openPicker();

    expect(document.querySelector("[data-model-picker-notice]")).toBeNull();
  });

  it("opens on favorites, moves typing into a focused All models search, and steps back on Escape", () => {
    renderPicker({
      modelOptions: manyCodexModels,
      favorites: [favoriteOf("gpt-5.5", "medium")],
    });
    openFavorites();

    expect(screen.queryByPlaceholderText("Search models")).toBeNull();

    fireEvent.keyDown(screen.getByRole("grid", { name: "Models" }), {
      key: "5",
    });

    const search = screen.getByPlaceholderText("Search models");

    expect(search).toHaveProperty("value", "5");
    expect(document.activeElement).toBe(search);
    expect(screen.queryByRole("rowgroup", { name: "Favorites" })).toBeNull();

    fireEvent.keyDown(search, { key: "Escape" });

    expect(screen.queryByPlaceholderText("Search models")).toBeNull();
    expect(screen.getByRole("dialog")).not.toBeNull();
    expect(screen.getByRole("button", { name: /^All models/u })).not.toBeNull();
  });

  it.each([
    {
      label: "fetches every sibling once opened",
      locked: false,
      expected: ["cursor", "pi"],
    },
    { label: "fetches nothing", locked: true, expected: [] },
  ])(
    "$label on the routed host with switching locked: $locked",
    async ({ locked, expected }) => {
      vi.mocked(sdk.system.executionOptions).mockImplementation(
        () => new Promise<SystemExecutionOptionsResponse>(() => undefined),
      );
      renderPicker({
        ...(locked ? { onSelectedProviderChange: null } : {}),
        providerRouting: { hostId: "h1" },
        pickerProviderOptions: [
          { value: "codex", label: "Codex" },
          { value: "cursor", label: "Cursor" },
          { value: "pi", label: "Pi" },
        ],
      });

      const calls = () =>
        vi
          .mocked(sdk.system.executionOptions)
          .mock.calls.map(([args]) => `${args?.hostId}/${args?.providerId}`)
          .sort();

      await act(async () => {});
      expect(calls()).toEqual([]);

      openPicker();
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });

      expect(screen.getByRole("dialog")).not.toBeNull();
      expect(calls()).toEqual(expected.map((providerId) => `h1/${providerId}`));
    },
  );

  it("loads sibling provider models on the compose-selected host", async () => {
    renderPicker({ providerRouting: { hostId: "host-remote" } });

    openPicker();

    expect(await screen.findByText("Opus 4.7")).not.toBeNull();
  });

  it("keeps model names readable and sizes one shared column per level to its labels", () => {
    renderPicker({
      modelOptions: [
        modelRow("gpt-6.1-sol", "GPT-6.1-Sol", {
          reasoningOptions: reasoningLevelValues
            .filter((level) => level !== "ultracode")
            .map((level) => ({ value: level, label: level })),
        }),
      ],
      alternateProviderModels: [
        availableModel({
          value: "claude-opus-5-5",
          label: "Claude Opus 5.5",
          isDefault: true,
          efforts: ["medium", "ultracode"],
        }),
      ],
    });

    openPicker();

    const row = screen
      .getByRole("button", { name: "6.1-Sol" })
      .closest<HTMLElement>('[role="row"]');

    expect(row?.querySelectorAll('[role="gridcell"]')).toHaveLength(8);
    expect(row?.className).toContain("grid-cols-subgrid");
    expect(
      screen.getByRole("grid", { name: "Models" }).style.gridTemplateColumns,
    ).toBe("minmax(5rem, 1fr) repeat(7, auto)");
    expect(screen.getByRole("dialog").className).toContain(
      "max-w-[min(28rem,calc(100vw-1rem))]",
    );
  });

  it("centres a hidden selected row once the compact drawer realizes its content", () => {
    const flushFrames = stubAnimationFrames();

    const selectedRowKey = "codex\0sonnet-in-codex";

    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
      function rectFor(this: Element) {
        if (this.getAttribute("role") === "grid") {
          return new DOMRect(0, 400, 390, 400);
        }

        return this.getAttribute("data-model-matrix-row") === selectedRowKey
          ? new DOMRect(0, 1000, 390, 64)
          : new DOMRect(0, 0, 0, 0);
      },
    );
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
      function heightFor(this: HTMLElement) {
        return this.getAttribute("role") === "grid" ? 400 : 0;
      },
    );

    const nearest = vi
      .spyOn(Element.prototype, "scrollIntoView")
      .mockImplementation(() => undefined);

    renderPicker({
      compact: true,
      modelOptions: manyCodexModels,
      modelValue: "sonnet-in-codex",
    });

    openPicker();

    expect(document.querySelector("[data-model-matrix-row]")).toBeNull();

    flushFrames();
    showAllModels();

    const grid = screen.getByRole("grid", { name: "Models" });

    expect(grid.scrollTop).toBe(600 - (400 - 64) / 2);
    expect(nearest).not.toHaveBeenCalled();

    fireEvent.keyDown(grid, { key: "ArrowUp" });

    expect(nearest).toHaveBeenCalledWith({ block: "nearest" });
  });

  it("shows no keyboard ring until the keyboard moves the cursor", () => {
    renderPicker({
      modelOptions: [
        modelRow("gpt-5.5", "GPT-5.5"),
        modelRow("gpt-5.2", "GPT-5.2"),
      ],
      onSelectedProviderChange: null,
    });

    openPicker();

    const rings = () =>
      [...document.querySelectorAll("[data-landing]")].map((cell) =>
        cell.getAttribute("aria-label"),
      );

    expect(rings()).toEqual([]);

    fireEvent.keyDown(screen.getByRole("grid", { name: "Models" }), {
      key: "ArrowDown",
    });

    expect(rings()).toEqual(["5.2, Medium reasoning"]);
  });

  it("hides the keyboard cursor when the mouse moves instead of chasing the pointer", () => {
    const { onSelectionChange } = renderPicker({
      modelOptions: [
        modelRow("gpt-5.5", "GPT-5.5"),
        modelRow("gpt-5.2", "GPT-5.2"),
        modelRow("gpt-5.1", "GPT-5.1"),
      ],
      onSelectedProviderChange: null,
    });

    openPicker();
    const grid = screen.getByRole("grid", { name: "Models" });
    fireEvent.keyDown(grid, { key: "ArrowDown" });

    const rings = () =>
      [...document.querySelectorAll("[data-landing]")].map((cell) =>
        cell.getAttribute("aria-label"),
      );

    expect(rings()).toEqual(["5.2, Medium reasoning"]);

    const lastRow = screen
      .getByRole("button", { name: "5.1" })
      .closest<HTMLElement>('[role="row"]');

    if (lastRow === null) throw new Error("missing row");
    fireEvent.pointerMove(lastRow, { pointerType: "touch" });
    expect(rings()).toEqual(["5.2, Medium reasoning"]);

    fireEvent.pointerMove(lastRow, { pointerType: "mouse" });
    expect(rings()).toEqual([]);

    fireEvent.pointerMove(lastRow, { pointerType: "mouse" });
    fireEvent.pointerLeave(grid, { pointerType: "mouse" });
    expect(rings()).toEqual([]);

    fireEvent.click(
      screen.getByRole("button", { name: "5.1, High reasoning" }),
    );

    expect(onSelectionChange).toHaveBeenCalledExactlyOnceWith({
      providerId: "codex",
      model: "gpt-5.1",
      reasoningLevel: "high",
    });
  });

  it("leaves live reasoning alone while the cursor is on a provider's more row", () => {
    const { onReasoningChange } = renderPicker({
      modelOptions: [
        modelRow("gpt-5.5", "GPT-5.5"),
        modelRow("gpt-5.2", "GPT-5.2"),
      ],
      moreModelOptions: [modelRow("gpt-4.1", "GPT-4.1")],
      hiddenModels: { codex: ["gpt-4.1"] },
      onSelectedProviderChange: null,
    });

    openPicker();

    const grid = screen.getByRole("grid", { name: "Models" });
    fireEvent.keyDown(grid, { key: "ArrowDown" });
    fireEvent.keyDown(grid, { key: "ArrowDown" });

    expect(
      screen.getByRole("button", { name: "1 more" }).closest('[role="row"]')
        ?.className,
    ).toContain("bg-state-hover");

    fireEvent.keyDown(grid, { key: "ArrowRight" });
    fireEvent.keyDown(grid, { key: "ArrowLeft" });

    expect(onReasoningChange).not.toHaveBeenCalled();
  });

  it("presses only the selected cell, with the active chip look", () => {
    renderPicker({
      modelOptions: [
        modelRow("gpt-5.5", "GPT-5.5"),
        modelRow("gpt-5.2", "GPT-5.2"),
      ],
    });

    openPicker();

    const pressed = within(screen.getByRole("grid", { name: "Models" }))
      .getAllByRole("button", { pressed: true })
      .filter((cell) => cell.hasAttribute("data-model-matrix-cell"));

    expect(pressed.map((cell) => cell.getAttribute("aria-label"))).toEqual([
      "5.5, Medium reasoning",
    ]);
    expect(pressed[0]?.className).toContain("bg-state-active");
  });

  it("shows the selected row's efforts and reveals other rows only on hover, keyboard or focus", () => {
    renderPicker({
      modelOptions: [
        modelRow("gpt-5.5", "GPT-5.5"),
        modelRow("gpt-5.2", "GPT-5.2"),
      ],
      onSelectedProviderChange: null,
    });

    openPicker();

    const modes = () =>
      [
        ...document.querySelectorAll<HTMLElement>("[data-model-matrix-row]"),
      ].map(
        (row) =>
          `${row.querySelector("[data-model-matrix-name]")?.textContent ?? ""}:${row.dataset.modelMatrixCells}${row.hasAttribute("data-active") ? "@" : ""}`,
      );

    expect(modes()).toEqual(["5.5:all", "5.2:reveal"]);

    fireEvent.keyDown(screen.getByRole("grid", { name: "Models" }), {
      key: "ArrowDown",
    });

    expect(modes()).toEqual(["5.5:all", "5.2:reveal@"]);

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    expect(
      [
        ...document.querySelectorAll<HTMLElement>("[data-model-matrix-row]"),
      ].map((row) => row.dataset.modelMatrixCells),
    ).toEqual(["all", "all"]);
  });

  it("compact: renders a hidden row's efforts only while the keyboard cursor is on it", () => {
    const flushFrames = stubAnimationFrames();
    renderPicker({
      compact: true,
      modelOptions: [
        modelRow("gpt-5.5", "GPT-5.5"),
        modelRow("gpt-5.2", "GPT-5.2"),
      ],
      onSelectedProviderChange: null,
    });

    openPicker();
    flushFrames();
    showAllModels();

    const efforts = (model: string) =>
      screen
        .getByRole("button", { name: model })
        .closest('[role="row"]')
        ?.querySelectorAll("[data-model-matrix-cell]").length;

    expect(efforts("5.5")).toBe(2);
    expect(efforts("5.2")).toBe(0);

    fireEvent.keyDown(screen.getByRole("grid", { name: "Models" }), {
      key: "ArrowDown",
    });

    expect(efforts("5.2")).toBe(2);
  });

  it("keeps the picker open when the owner refuses a commit", () => {
    const onSelectionChange = vi.fn(() => false);
    renderPicker({ onSelectionChange });

    openPicker();
    fireEvent.click(
      screen.getByRole("button", { name: "5.5, High reasoning" }),
    );

    expect(onSelectionChange).toHaveBeenCalledOnce();
    expect(screen.getByRole("dialog")).not.toBeNull();
    expect(dispatchCommand).not.toHaveBeenCalledWith(
      "composer.focus",
      getTrigger(),
    );
  });

  it("returns focus to its trigger instead of a composer when it lives outside one", async () => {
    const { onSelectionChange } = renderPicker({ insideComposer: false });
    const trigger = getTrigger();

    fireEvent.click(trigger);
    showAllModels();
    fireEvent.click(
      screen.getByRole("button", { name: "Opus 4.7, Medium reasoning" }),
    );

    expect(onSelectionChange).toHaveBeenCalledOnce();
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(dispatchCommand).not.toHaveBeenCalledWith("composer.focus", trigger);
  });

  it("shows an unverified selected catalog as loading when commits need a verified catalog", () => {
    const { onSelectionChange } = renderPicker({
      requireVerifiedCatalog: true,
      modelCatalogIsVerified: false,
      onSelectedProviderChange: null,
    });

    openPicker();

    expect(
      screen.getByRole("status", { name: "Loading models" }),
    ).not.toBeNull();
    expect(
      screen.queryByRole("button", { name: "5.5, Medium reasoning" }),
    ).toBeNull();
    expect(onSelectionChange).not.toHaveBeenCalled();
  });
});

describe("ModelReasoningPicker favorites switcher", () => {
  beforeAll(() => ModelReasoningMenu.preload());

  const current = favoriteOf("gpt-5.5", "medium");
  const gptHigh = favoriteOf("gpt-5.5", "high");

  const opus = favoriteOf(
    "claude-opus-4-7",
    "medium",
    "default",
    "claude-code",
  );

  const sonnetHigh = favoriteOf(
    "claude-sonnet-4-6",
    "high",
    "default",
    "claude-code",
  );

  const claudeModels = [
    availableModel({
      value: "claude-opus-4-7",
      label: "Claude Opus 4.7",
      isDefault: true,
    }),
    availableModel({
      value: "claude-sonnet-4-6",
      label: "Claude Sonnet 4.6",
      efforts: ["medium", "high"],
    }),
  ];

  const existingChat: ModelReasoningPickerHandoff = {
    sourceProviderId: "codex",
    active: false,
    onStart: vi.fn(),
    onExit: vi.fn(),
  };

  function switcher(): HTMLElement | null {
    return screen.queryByRole("group", { name: "Model and effort" });
  }

  function segmentName(button: HTMLElement): string {
    const label = button.getAttribute("aria-label");

    if (label !== null) return label;
    const visible = button.cloneNode(true) as HTMLElement;
    visible.querySelectorAll("[aria-hidden]").forEach((node) => node.remove());

    return visible.textContent ?? "";
  }

  function segments(element: HTMLElement): string[] {
    return within(element)
      .getAllByRole("button")
      .map(
        (button) =>
          `${segmentName(button)}${button.getAttribute("aria-pressed") === "true" ? "*" : ""}`,
      );
  }

  function mockTrackLayout(
    available: number,
    groupWidths: Readonly<Record<string, number>>,
  ) {
    const fixed = 40;

    vi.stubGlobal(
      "ResizeObserver",
      class {
        callback: ResizeObserverCallback;

        constructor(callback: ResizeObserverCallback) {
          this.callback = callback;
        }

        observe() {
          setTimeout(() => act(() => this.callback([], this)));
        }

        unobserve() {}

        disconnect() {}
      },
    );

    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
      function (this: Element) {
        const measuring = this.closest("[inert]");

        if (measuring === null) {
          return this.parentElement?.hasAttribute("data-model-favorites-bar")
            ? new DOMRect(0, 0, available, 32)
            : new DOMRect();
        }

        const groups = [
          ...measuring.querySelectorAll<HTMLElement>("[data-favorite-group]"),
        ];

        const width = (group: HTMLElement) =>
          groupWidths[group.dataset.favoriteGroup ?? ""] ?? 0;

        const index = groups.indexOf(this as HTMLElement);

        const left = (count: number) =>
          2 +
          groups.slice(0, count).reduce((sum, group) => sum + width(group), 0);

        if (index >= 0) {
          return new DOMRect(left(index), 0, width(groups[index]), 28);
        }

        if (this.hasAttribute("data-favorite-track-end")) {
          return new DOMRect(left(groups.length), 0, 30, 28);
        }

        return this === measuring.querySelector('[role="group"]')
          ? new DOMRect(0, 0, left(groups.length) - 2 + fixed, 32)
          : new DOMRect();
      },
    );
  }

  it("shows favorites as one track and applies an effort without opening the picker", async () => {
    const { onSelectionChange } = renderPicker({
      favorites: [current, gptHigh, opus],
      showFavoriteChips: true,
    });

    const track = await screen.findByRole("group", {
      name: "Model and effort",
    });

    expect(
      within(track).queryByRole("group", { name: "Claude Opus 4.7" }),
    ).toBeNull();

    const gpt = within(track).getByRole("group", { name: "GPT-5.5" });

    expect(segments(gpt)).toEqual([
      "Change model (GPT-5.5)",
      "Medium*",
      "High",
    ]);
    expect(segments(track).at(-1)).toBe("All models");
    expect(
      screen.queryByRole("button", { name: /^Provider, model and reasoning/ }),
    ).toBeNull();
    expect(track.closest("[aria-live]")?.getAttribute("aria-live")).toBe("off");

    const high = within(gpt).getByRole("button", { name: "High" });
    expect(fireEvent.mouseDown(high)).toBe(false);
    fireEvent.click(high);
    expect(onSelectionChange).toHaveBeenCalledExactlyOnceWith(gptHigh);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps every segment in place when the pick moves", async () => {
    const trackAt = async (reasoningValue: ReasoningLevel) => {
      renderPicker({
        favorites: [gptHigh, current, opus],
        showFavoriteChips: true,
        reasoningValue,
      });
      await screen.findByRole("group", { name: "GPT-5.5" });

      const shown = segments(switcher() ?? document.body);
      cleanup();

      return shown;
    };

    expect(await trackAt("medium")).toEqual([
      "Change model (GPT-5.5)",
      "Medium*",
      "High",
      "Switch to Claude Opus 4.7, Medium",
      "All models",
    ]);
    expect(await trackAt("high")).toEqual([
      "Change model (GPT-5.5)",
      "Medium",
      "High*",
      "Switch to Claude Opus 4.7, Medium",
      "All models",
    ]);
  });

  it("presses an unpinned current pick with a dashed ring and pins it with the star", async () => {
    const { store } = renderPicker({
      favorites: [opus],
      showFavoriteChips: true,
    });

    const gpt = await screen.findByRole("group", { name: "GPT-5.5" });
    const pick = within(gpt).getByRole("button", { name: "Medium" });

    expect(segments(gpt)).toEqual([
      "Change model (GPT-5.5)",
      "Medium*",
      "Add to favorites",
    ]);
    expect(pick.className).toContain("outline-dashed");

    fireEvent.click(
      within(gpt).getByRole("button", { name: "Add to favorites" }),
    );

    expect(store.get(modelPickerFavoritesAtom)).toEqual([opus, current]);

    const pinned = screen.getByRole("group", { name: "GPT-5.5" });

    expect(segments(pinned)).toEqual(["Change model (GPT-5.5)", "Medium*"]);
    expect(
      within(pinned).getByRole("button", { name: "Medium" }).className,
    ).not.toContain("outline-dashed");
  });

  it("returns keyboard focus to the composer when a focused star pins the pick", async () => {
    renderPicker({ favorites: [opus], showFavoriteChips: true });

    const star = await screen.findByRole("button", {
      name: "Add to favorites",
    });

    act(() => star.focus());
    fireEvent.click(star);

    expect(dispatchCommand).toHaveBeenCalledExactlyOnceWith(
      "composer.focus",
      screen.getByRole("button", { name: "All models" }),
    );
  });

  it("switches to another favorite model from its chip at the effort nearest the current one", async () => {
    const sonnetMedium = { ...sonnetHigh, reasoningLevel: "medium" };

    const switchToSonnet = async (reasoningValue: ReasoningLevel) => {
      const onSelectionChange = vi.fn<
        (selection: ModelPickerSelection) => boolean
      >(() => true);

      renderPicker({
        favorites: [current, sonnetHigh, sonnetMedium],
        alternateProviderModels: claudeModels,
        showFavoriteChips: true,
        reasoningValue,
        onSelectionChange,
      });

      const track = await screen.findByRole("group", {
        name: "Model and effort",
      });

      const chip = within(track).getByRole("button", {
        name: /^Switch to Claude Sonnet 4\.6/,
      });

      const name = chip.getAttribute("aria-label");
      fireEvent.click(chip);

      const applied = onSelectionChange.mock.calls.at(-1)?.[0];
      cleanup();

      return { name, applied };
    };

    expect(await switchToSonnet("medium")).toEqual({
      name: "Switch to Claude Sonnet 4.6, Medium",
      applied: sonnetMedium,
    });
    expect(await switchToSonnet("high")).toEqual({
      name: "Switch to Claude Sonnet 4.6, High",
      applied: sonnetHigh,
    });
    expect(await switchToSonnet("low")).toEqual({
      name: "Switch to Claude Sonnet 4.6, Medium",
      applied: sonnetMedium,
    });
  });

  it("offers favorites that start a new chat as chips after the in-place groups and as favorites rows", async () => {
    const gpt52High = favoriteOf("gpt-5.2", "high");

    const { onSelectionChange } = renderPicker({
      modelOptions: [
        modelRow("gpt-5.5", "GPT-5.5"),
        modelRow("gpt-5.2", "GPT-5.2"),
      ],
      favorites: [opus, gpt52High],
      showFavoriteChips: true,
      handoff: existingChat,
    });

    const track = await screen.findByRole("group", {
      name: "Model and effort",
    });

    expect(segments(track)).toEqual([
      "Switch to GPT-5.2, High",
      "Change model (GPT-5.5)",
      "Medium*",
      "Add to favorites",
      "New chat with Claude Opus 4.7, Medium",
      "All models",
    ]);

    fireEvent.click(
      within(track).getByRole("button", {
        name: "New chat with Claude Opus 4.7, Medium",
      }),
    );

    expect(onSelectionChange).toHaveBeenLastCalledWith(opus);

    fireEvent.click(screen.getByRole("button", { name: "All models" }));

    const favorites = await screen.findByRole("rowgroup", {
      name: "Favorites",
    });

    expect(
      within(favorites)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual([
      "Switch to GPT-5.2, High",
      "Switch to GPT-5.5, Medium",
      "Add to favorites",
      "New chat with Claude Opus 4.7, Medium",
    ]);

    fireEvent.click(
      within(favorites).getByRole("button", {
        name: "Switch to GPT-5.2, High",
      }),
    );

    expect(onSelectionChange).toHaveBeenLastCalledWith(gpt52High);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("fits whole groups with the current one expanded, counts the rest on All models and lists them in the popover", async () => {
    mockTrackLayout(320, {
      "codex\0gpt-5.5": 150,
      "claude-code\0claude-opus-4-7": 120,
      "claude-code\0claude-sonnet-4-6": 120,
    });

    renderPicker({
      favorites: [gptHigh, opus, sonnetHigh],
      alternateProviderModels: claudeModels,
      showFavoriteChips: true,
    });

    const track = await screen.findByRole("group", {
      name: "Model and effort",
    });

    await waitFor(() =>
      expect(segments(track)).toEqual([
        "Change model (GPT-5.5)",
        "Medium*",
        "High",
        "Add to favorites",
        "Switch to Claude Opus 4.7, Medium",
        "All models, 1 more favorite",
      ]),
    );

    const allModels = within(track).getByRole("button", {
      name: "All models, 1 more favorite",
    });

    expect(allModels.textContent).toBe("+1");

    fireEvent.click(allModels);

    expect(
      within(
        await screen.findByRole("rowgroup", { name: "Favorites" }),
      ).getByRole("button", { name: "Switch to Claude Sonnet 4.6, High" }),
    ).not.toBeNull();
  });

  it("falls back to the model button when even the current group cannot fit", async () => {
    mockTrackLayout(100, { "codex\0gpt-5.5": 150 });

    renderPicker({ favorites: [gptHigh], showFavoriteChips: true });

    expect(
      await screen.findByRole("button", {
        name: /^Provider, model and reasoning/,
      }),
    ).not.toBeNull();
    expect(switcher()).toBeNull();
  });

  it("shows speed once before both the favorites track and fallback model button", async () => {
    const fast = { id: "fast", label: "Fast" };

    const tiers = {
      alternateProvider: codexWithTiers,
      modelOptions: [
        modelRow("gpt-5.5", "GPT-5.5", { serviceTierOptions: [fast] }),
      ],
      serviceTierOptions: [fast],
      serviceTierValue: "fast",
      showFavoriteChips: true,
    };

    const { onServiceTierChange } = renderPicker(tiers);

    const track = await screen.findByRole("group", {
      name: "Model and effort",
    });

    expect(segments(track)).toEqual([
      "Change model (GPT-5.5)",
      "Medium*",
      "High",
      "Add to favorites",
      "All models",
    ]);
    expect(within(track).queryByRole("img", { name: "Fast mode" })).toBeNull();

    const speed = screen.getByRole("button", {
      name: "Fast mode, faster responses",
    });

    expect(
      speed.compareDocumentPosition(track) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    fireEvent.click(speed);
    expect(onServiceTierChange).toHaveBeenCalledExactlyOnceWith("default");
    expect(
      screen.queryByRole("button", { name: "Choose chat speed" }),
    ).toBeNull();

    cleanup();
    mockTrackLayout(100, { "codex\0gpt-5.5": 150 });
    renderPicker(tiers);

    const pill = await screen.findByRole("button", {
      name: /^Provider, model and reasoning/,
    });

    expect(
      screen
        .getByRole("button", { name: "Fast mode, faster responses" })
        .compareDocumentPosition(pill) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it.each([
    {
      reason: "the composer does not ask for favorites",
      options: { showFavoriteChips: false },
    },
    {
      reason: "the viewport is compact",
      options: { showFavoriteChips: true, compact: true },
    },
    {
      reason: "the picker is disabled",
      options: { showFavoriteChips: true, disabled: true },
    },
    {
      reason: "favorites are turned off in the composer",
      options: { showFavoriteChips: true, footerFavorites: false },
    },
    {
      reason: "preferences are still loading",
      options: { showFavoriteChips: true, preferencesReady: false },
    },
  ])("keeps the single model button when $reason", async ({ options }) => {
    renderPicker({ favorites: [opus], ...options });

    await act(async () => {});

    expect(getTrigger()).not.toBeNull();
    expect(switcher()).toBeNull();
  });

  it("judges same-provider favorites from the composer's catalog without its own request", async () => {
    renderPicker({
      providerRouting: { environmentId: "env_existing" },
      modelOptions: [
        modelRow("gpt-5.5", "GPT-5.5"),
        modelRow("gpt-5.2", "GPT-5.2"),
      ],
      favorites: [favoriteOf("gpt-5.2", "high")],
      showFavoriteChips: true,
    });

    const chip = within(
      screen.getByRole("group", { name: "Model and effort" }),
    ).getByRole("button", { name: "Switch to GPT-5.2, High" });

    expect(chip.getAttribute("aria-disabled")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "All models" }));

    const gpt52 = within(
      await screen.findByRole("rowgroup", { name: "Favorites" }),
    ).getByRole("button", { name: "Switch to GPT-5.2, High" });

    expect(gpt52.getAttribute("aria-disabled")).toBeNull();
    expect(
      vi
        .mocked(sdk.system.executionOptions)
        .mock.calls.map(([args]) => args?.providerId),
    ).not.toContain("codex");
  });

  it("refuses the star with a reason once favorites are full", async () => {
    const full = Array.from(
      { length: MODEL_PICKER_FAVORITES_MAX },
      (_, index) =>
        favoriteOf(`claude-extra-${index}`, "medium", "default", "claude-code"),
    );

    const { store } = renderPicker({
      favorites: full,
      showFavoriteChips: true,
    });

    const star = await screen.findByRole("button", {
      name: "Add to favorites",
    });

    fireEvent.click(star);

    expect(star.getAttribute("aria-disabled")).toBe("true");
    expect(
      document.getElementById(star.getAttribute("aria-describedby") ?? "")
        ?.textContent,
    ).toBe("Favorites are full");
    expect(store.get(modelPickerFavoritesAtom)).toEqual(full);
  });

  it("reports a failed favorites load beside the model button", async () => {
    vi.mocked(sdk.system.uiPreferences.list).mockRejectedValueOnce(
      new Error("offline"),
    );
    renderPicker({
      favorites: [opus],
      preferencesReady: false,
      showFavoriteChips: true,
      presentation: "bar",
    });

    expect(await screen.findByText("Couldn't load favorites")).not.toBeNull();
    expect(getTrigger()).not.toBeNull();
    expect(switcher()).toBeNull();
    expect(screen.queryByText(/No favorites yet/)).toBeNull();
  });

  it("offers every effort of the current model with the pinning hint in the dock until there are favorites", async () => {
    renderPicker({ showFavoriteChips: true, presentation: "bar" });

    expect(
      segments(await screen.findByRole("group", { name: "GPT-5.5" })),
    ).toEqual(["GPT-5.5, Medium*", "GPT-5.5, High", "Add to favorites"]);
    expect(screen.getByText(/No favorites yet/)).not.toBeNull();
  });

  it("leaves the hint out of a composer footer", async () => {
    renderPicker({ showFavoriteChips: true });

    expect(
      await screen.findByRole("group", { name: "GPT-5.5" }),
    ).not.toBeNull();
    expect(screen.queryByText(/No favorites yet/)).toBeNull();
  });

  describe("model-only toggle", () => {
    function modelToggle(): Promise<HTMLElement> {
      return screen.findByRole("group", { name: "Model" });
    }

    it.each([
      { presentation: "bar" as const, compact: false },
      { presentation: "footer" as const, compact: true },
    ])(
      "offers one button per favorite model and no efforts ($presentation, compact: $compact)",
      async ({ presentation, compact }) => {
        renderPicker({
          favorites: [current, gptHigh, opus],
          showFavoriteChips: true,
          presentation,
          compact,
          selects: "model",
        });

        const toggle = await modelToggle();

        await waitFor(() =>
          expect(segments(toggle)).toEqual([
            "GPT-5.5*",
            "Claude Opus 4.7",
            expect.stringMatching(/^All models/),
          ]),
        );
        expect(switcher()).toBeNull();
        expect(within(toggle).queryByText("Medium")).toBeNull();
        expect(within(toggle).queryByText("High")).toBeNull();
      },
    );

    it.each([
      {
        name: "keeps an effort the other model offers",
        label: "Claude Sonnet 4.6",
        model: "claude-sonnet-4-6",
        reasoningLevel: "high",
      },
      {
        name: "lands on the closest effort when the other model lacks it",
        label: "Claude Opus 4.7",
        model: "claude-opus-4-7",
        reasoningLevel: "medium",
      },
    ])("switches model and $name", async ({ label, model, reasoningLevel }) => {
      const { onSelectionChange } = renderPicker({
        favorites: [current, opus, sonnetHigh],
        showFavoriteChips: true,
        presentation: "bar",
        reasoningValue: "high",
        alternateProviderModels: claudeModels,
        selects: "model",
      });

      const toggle = await modelToggle();

      fireEvent.click(within(toggle).getByRole("button", { name: "GPT-5.5" }));
      expect(onSelectionChange).not.toHaveBeenCalled();

      const target = await within(toggle).findByRole("button", { name: label });

      await waitFor(() =>
        expect(target.getAttribute("aria-disabled")).toBeNull(),
      );
      fireEvent.click(target);
      expect(onSelectionChange).toHaveBeenCalledExactlyOnceWith({
        providerId: "claude-code",
        model,
        reasoningLevel,
      });
    });

    it("shows the hidden effort when hovering the selected model", async () => {
      renderPicker({
        favorites: [current],
        showFavoriteChips: true,
        presentation: "bar",
        selects: "model",
      });

      const toggle = await modelToggle();

      expect(within(toggle).getByTitle("GPT-5.5 · Medium")).not.toBeNull();
    });

    it("pins a current model without favorites at its current effort", async () => {
      const { store } = renderPicker({
        favorites: [opus],
        showFavoriteChips: true,
        presentation: "bar",
        selects: "model",
      });

      const toggle = await modelToggle();

      fireEvent.click(
        within(toggle).getByRole("button", { name: "Add to favorites" }),
      );

      await waitFor(() =>
        expect(store.get(modelPickerFavoritesAtom)).toEqual([opus, current]),
      );
    });

    it("hints at pinning models in the dock until there are favorites", async () => {
      renderPicker({
        showFavoriteChips: true,
        presentation: "bar",
        selects: "model",
      });

      expect(segments(await modelToggle())).toEqual([
        "GPT-5.5*",
        "Add to favorites",
        expect.stringMatching(/^All models/),
      ]);
      expect(screen.getByText(/Star models in ⌄/)).not.toBeNull();
    });

    it("leaves efforts off the fallback model button and keeps arrow keys from changing them", async () => {
      const { onReasoningChange } = renderPicker({
        favorites: [current, opus],
        footerFavorites: false,
        showFavoriteChips: true,
        presentation: "bar",
        selects: "model",
      });

      const trigger = getTrigger();

      expect(trigger.textContent).toContain("5.5");
      expect(trigger.textContent).not.toContain("Medium");
      expect(trigger.getAttribute("aria-label") ?? "").not.toContain("Medium");

      fireEvent.keyDown(trigger, { key: "ArrowRight" });
      expect(onReasoningChange).not.toHaveBeenCalled();
    });

    it("still steps efforts with arrow keys on the model and effort button", () => {
      const { onReasoningChange } = renderPicker({ footerFavorites: false });

      fireEvent.keyDown(getTrigger(), { key: "ArrowRight" });
      expect(onReasoningChange).toHaveBeenCalledExactlyOnceWith("high");
    });
  });

  it("opens only model names from the model button and keeps the traditional picker on the chevron", async () => {
    const { onSelectionChange, onReasoningChange } = renderPicker({
      favorites: [current, gptHigh, opus],
      showFavoriteChips: true,
      modelOptions: [
        modelRow("gpt-5.5", "GPT-5.5"),
        modelRow("gpt-5.2", "GPT-5.2"),
      ],
      moreModelOptions: [modelRow("gpt-4.1", "GPT-4.1")],
    });

    fireEvent.click(
      await screen.findByRole("button", { name: "Change model (GPT-5.5)" }),
    );
    const models = await screen.findByRole("grid", { name: "Models" });
    expect(models.querySelector("[data-model-matrix-cell]")).toBeNull();
    expect(within(models).getByRole("button", { name: "4.1" })).not.toBeNull();
    expect(within(models).queryByRole("button", { name: "1 more" })).toBeNull();
    fireEvent.keyDown(models, { key: "ArrowRight" });
    fireEvent.keyDown(models, { key: "ArrowLeft" });
    expect(onReasoningChange).not.toHaveBeenCalled();
    expect(screen.queryByRole("rowgroup", { name: "Favorites" })).toBeNull();
    fireEvent.click(within(models).getByRole("button", { name: "5.2" }));
    expect(onSelectionChange).toHaveBeenCalledWith(
      expect.objectContaining({ model: "gpt-5.2" }),
    );
    act(() => {
      expect(
        commandHandlers.get("modelPicker.toggle")?.({
          target: screen.getByRole("button", { name: "All models" }),
        }),
      ).toBe(true);
    });
    expect(
      await screen.findByRole("rowgroup", { name: "Favorites" }),
    ).not.toBeNull();
    showAllModels();
    const traditional = await screen.findByRole("grid", { name: "Models" });
    expect(
      within(traditional).getByRole("button", { name: "1 more" }),
    ).not.toBeNull();
    expect(
      traditional.querySelector("[data-model-matrix-cell]"),
    ).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "All models" }));
    fireEvent.click(screen.getByRole("button", { name: "All models" }));
    expect(
      await screen.findByRole("rowgroup", { name: "Favorites" }),
    ).not.toBeNull();
  });

  it("opens the full picker from the All models segment", async () => {
    renderPicker({ favorites: [opus], showFavoriteChips: true });

    fireEvent.click(screen.getByRole("button", { name: "All models" }));

    expect(await screen.findByRole("grid")).not.toBeNull();
  });

  it("unstars favorites from their All models cells in edit mode without committing", () => {
    const { store, onSelectionChange } = renderPicker({
      favorites: [opus, gptHigh],
      handoff: existingChat,
    });

    openPicker();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    const toggle = (name: string) => screen.getByRole("button", { name });

    expect(
      ["Favorite 5.5 at High", "Favorite Opus 4.7 at Medium"].map((name) =>
        toggle(name).getAttribute("aria-pressed"),
      ),
    ).toEqual(["true", "true"]);

    fireEvent.click(toggle("Favorite Opus 4.7 at Medium"));
    expect(store.get(modelPickerFavoritesAtom)).toEqual([gptHigh]);

    fireEvent.click(toggle("Favorite 5.5 at High"));
    expect(store.get(modelPickerFavoritesAtom)).toEqual([]);
    expect(onSelectionChange).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).not.toBeNull();
  });

  it("names favorite cells without extra marks and keeps the selected cell's emphasis", () => {
    renderPicker({ favorites: [current, gptHigh] });

    openPicker();

    const selected = screen.getByRole("button", {
      name: "5.5, Medium reasoning, favorite",
    });

    const high = screen.getByRole("button", {
      name: "5.5, High reasoning, favorite",
    });

    expect(selected.getAttribute("aria-pressed")).toBe("true");
    expect(selected.className).toContain("bg-state-active");
    expect(selected.textContent).toBe("Medium");
    expect(high.textContent).toBe("High");
  });
});

describe("ModelReasoningPicker service tiers and options", () => {
  beforeAll(() => ModelReasoningMenu.preload());

  const fast = { id: "fast", label: "Fast", description: "1.5x speed" };
  const ultrafast = { id: "ultrafast", label: "Ultrafast" };

  it.each([
    ["default", "Fast mode, faster responses", "fast"],
    ["fast", "Fast mode, faster responses", "ultrafast"],
    ["ultrafast", "Ultrafast mode, faster responses", "default"],
  ])("changes handoff speed from %s to %s", (value, label, next) => {
    const { onServiceTierChange } = renderPicker({
      handoff: {
        sourceProviderId: "claude-code",
        active: true,
        onStart: vi.fn(),
        onExit: vi.fn(),
      },
      serviceTierOptions: [fast, ultrafast],
      serviceTierValue: value,
    });

    fireEvent.click(screen.getByRole("button", { name: label }));

    expect(onServiceTierChange).toHaveBeenCalledExactlyOnceWith(next);
  });

  it("toggles a single tier from ⚡ beside the trigger and keeps it out of the picker", () => {
    const { onServiceTierChange } = renderPicker({
      serviceTierOptions: [fast],
      serviceTierValue: "default",
    });

    const speed = screen.getByRole("button", {
      name: "Fast mode, faster responses",
    });

    expect(speed.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(speed);
    expect(onServiceTierChange).toHaveBeenCalledExactlyOnceWith("fast");

    openPicker();

    const menu = screen.getByRole("dialog");

    expect(within(menu).queryByRole("switch")).toBeNull();
    expect(
      within(menu).queryByRole("radiogroup", { name: "Speed" }),
    ).toBeNull();
    expect(menu.contains(speed)).toBe(false);
  });

  it("turns a single selected tier back to default", () => {
    const { onServiceTierChange } = renderPicker({
      serviceTierOptions: [fast],
      serviceTierValue: "fast",
    });

    const speed = screen.getByRole("button", {
      name: "Fast mode, faster responses",
    });

    expect(speed.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(speed);
    expect(onServiceTierChange).toHaveBeenCalledExactlyOnceWith("default");
  });

  it("steps from Fast to Ultrafast with the same ⚡ when the model offers both", () => {
    const { onServiceTierChange } = renderPicker({
      serviceTierOptions: [fast, ultrafast],
      serviceTierValue: "fast",
    });

    fireEvent.click(
      screen.getByRole("button", { name: "Fast mode, faster responses" }),
    );
    expect(onServiceTierChange).toHaveBeenCalledExactlyOnceWith("ultrafast");
  });

  it("treats a tier the model no longer offers as the default tier", () => {
    const { onServiceTierChange } = renderPicker({
      serviceTierOptions: [fast, ultrafast],
      serviceTierValue: "flex",
    });

    const speed = screen.getByRole("button", {
      name: "Fast mode, faster responses",
    });

    expect(speed.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(speed);
    expect(onServiceTierChange).toHaveBeenCalledExactlyOnceWith("fast");
  });

  it.each([true, false])(
    "hides the control for unsupported models when faster tiers are allowed: %s",
    (allowFastServiceTier) => {
      renderPicker({
        allowFastServiceTier,
        serviceTierOptions: [],
        serviceTierValue: "fast",
      });
      openPicker();

      expect(screen.queryByRole("switch")).toBeNull();
      expect(screen.queryByRole("radiogroup", { name: "Speed" })).toBeNull();
      expect(screen.queryByRole("img", { name: /mode$/ })).toBeNull();
    },
  );

  it.each([[[fast]], [[fast, ultrafast]]])(
    "hides ⚡ when the provider's faster tiers are off: %j",
    (tiers) => {
      renderPicker({
        allowFastServiceTier: false,
        modelOptions: [
          modelRow("gpt-5.5", "GPT-5.5", { serviceTierOptions: tiers }),
        ],
        serviceTierValue: "fast",
      });

      expect(screen.queryByTitle(/\(Fast mode\)$/)).toBeNull();
      expect(screen.queryByRole("button", { name: /mode$/u })).toBeNull();

      openPicker();

      expect(screen.queryByRole("switch")).toBeNull();
      expect(screen.queryByRole("radiogroup", { name: "Speed" })).toBeNull();
    },
  );

  it.each([
    { label: "loading", modelIsLoading: true },
    {
      label: "unverified",
      requireVerifiedCatalog: true,
      modelCatalogIsVerified: false,
    },
  ])("hides disabled tiers while the model is $label", (state) => {
    renderPicker({
      ...state,
      allowFastServiceTier: false,
      modelOptions: [
        modelRow("gpt-5.5", "GPT-5.5", { serviceTierOptions: [fast] }),
      ],
      serviceTierValue: "fast",
    });

    openPicker();

    expect(screen.queryByRole("switch", { name: "Fast mode" })).toBeNull();
  });

  it.each([false, true])(
    "does not show an active tier icon when faster tiers are off with favorite chips: %s",
    async (showFavoriteChips) => {
      renderPicker({
        allowFastServiceTier: false,
        alternateProvider: codexWithTiers,
        modelOptions: [
          modelRow("gpt-5.5", "GPT-5.5", { serviceTierOptions: [fast] }),
        ],
        serviceTierOptions: [fast],
        serviceTierValue: "fast",
        showFavoriteChips,
      });

      if (showFavoriteChips) {
        await screen.findByRole("group", { name: "Model and effort" });
      }

      expect(screen.queryByTitle(/\(Fast mode\)$/)).toBeNull();
      expect(screen.queryByRole("img", { name: "Fast mode" })).toBeNull();
    },
  );

  it.each([fast, ultrafast])(
    "names the $label tier on the trigger and lights ⚡ beside it",
    (tier) => {
      renderPicker({
        serviceTierOptions: [fast, ultrafast],
        serviceTierValue: tier.id,
      });

      expect(
        screen.getByTitle(new RegExp(`\\(${tier.label} mode\\)$`)),
      ).toBeTruthy();
      expect(
        within(getTrigger()).queryByRole("img", { name: `${tier.label} mode` }),
      ).toBeNull();
      expect(
        screen
          .getByRole("button", { name: `${tier.label} mode, faster responses` })
          .getAttribute("aria-pressed"),
      ).toBe("true");
    },
  );

  it("marks the active tier on a locked trigger that has no ⚡ beside it", () => {
    renderPicker({
      serviceTierOptions: [fast],
      serviceTierValue: "fast",
      disabled: true,
    });

    expect(
      within(getTrigger()).queryByRole("img", { name: "Fast mode" }),
    ).not.toBeNull();
    expect(
      screen.queryByRole("button", { name: "Fast mode, faster responses" }),
    ).toBeNull();
  });

  it("puts the ⚡ toggle beside the model button when there is no switcher", () => {
    const { onServiceTierChange } = renderPicker({
      serviceTierOptions: [fast, ultrafast],
      serviceTierValue: "default",
    });

    const speed = screen.getByRole("button", {
      name: "Fast mode, faster responses",
    });

    expect(speed.getAttribute("aria-pressed")).toBe("false");
    expect(getTrigger().parentElement?.contains(speed)).toBe(true);
    fireEvent.click(speed);
    expect(onServiceTierChange).toHaveBeenCalledExactlyOnceWith("fast");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps a default-tier favorite current and starred while Fast is on", () => {
    const solMedium = favoriteOf("gpt-5.5", "medium");

    const { store } = renderPicker({
      alternateProvider: codexWithTiers,
      modelOptions: [
        modelRow("gpt-5.5", "GPT-5.5", { serviceTierOptions: [fast] }),
      ],
      serviceTierOptions: [fast],
      serviceTierValue: "fast",
      favorites: [solMedium],
    });

    openFavorites();

    expect(
      within(screen.getByRole("rowgroup", { name: "Favorites" }))
        .getByRole("button", { name: "Switch to GPT-5.5, Medium" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      screen.queryByRole("button", { name: "Add to favorites" }),
    ).toBeNull();

    showAllModels();
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    const star = screen.getByRole("button", { name: "Favorite 5.5 at Medium" });

    expect(star.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(star);
    expect(store.get(modelPickerFavoritesAtom)).toEqual([]);

    fireEvent.click(
      screen.getByRole("button", { name: "Favorite 5.5 at Medium" }),
    );
    expect(store.get(modelPickerFavoritesAtom)).toEqual([solMedium]);
  });

  it("keeps the current tier when a cell or a default-tier favorite commits and applies a pinned tier", () => {
    const pick = (name: string) => {
      openFavorites();
      fireEvent.click(
        within(screen.getByRole("rowgroup", { name: "Favorites" })).getByRole(
          "button",
          { name },
        ),
      );
    };

    const { onSelectionChange } = renderPicker({
      alternateProvider: codexWithTiers,
      serviceTierOptions: [fast],
      serviceTierValue: "fast",
      favorites: [
        favoriteOf("gpt-5.2", "high"),
        favoriteOf("gpt-4.1", "medium"),
        favoriteOf("gpt-5.2", "max", "fast"),
      ],
      modelOptions: [
        modelRow("gpt-5.5", "GPT-5.5", { serviceTierOptions: [fast] }),
        modelRow("gpt-5.2", "GPT-5.2", {
          serviceTierOptions: [fast],
          reasoningOptions: [
            ...reasoningOptions,
            { value: "max", label: "Max" },
          ],
        }),
        modelRow("gpt-4.1", "GPT-4.1"),
      ],
    });

    openPicker();
    fireEvent.click(
      screen.getByRole("button", { name: "5.2, Medium reasoning" }),
    );

    expect(onSelectionChange).toHaveBeenLastCalledWith({
      providerId: "codex",
      model: "gpt-5.2",
      reasoningLevel: "medium",
    });

    pick("Switch to GPT-5.2, High");
    expect(onSelectionChange).toHaveBeenLastCalledWith(
      favoriteOf("gpt-5.2", "high", "fast"),
    );

    pick("Switch to GPT-4.1, Medium");
    expect(onSelectionChange).toHaveBeenLastCalledWith(
      favoriteOf("gpt-4.1", "medium"),
    );

    pick("Switch to GPT-5.2, Max, Fast");
    expect(onSelectionChange).toHaveBeenLastCalledWith(
      favoriteOf("gpt-5.2", "max", "fast"),
    );
  });

  it("lists agent options below the models and reports each change", () => {
    const { onAgentOptionChange } = renderPicker({
      agentSections: buildSessionOptionMenuSections(
        [
          {
            type: "boolean",
            id: "daybreak",
            label: "Daybreak",
            description: null,
            category: null,
            value: false,
            pendingValue: null,
          },
          {
            type: "select",
            id: "depth",
            label: "Search depth",
            description: null,
            category: null,
            value: "shallow",
            pendingValue: "deep",
            values: [
              {
                id: "shallow",
                label: "Shallow",
                description: null,
                group: null,
              },
              { id: "deep", label: "Deep", description: null, group: null },
            ],
          },
        ],
        {},
      ),
    });

    openPicker();

    const toggle = screen.getByRole("switch", { name: "Daybreak" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(toggle);
    expect(onAgentOptionChange).toHaveBeenLastCalledWith("daybreak", true);

    const depth = screen.getByRole("radiogroup", { name: "Search depth" });
    expect(depth.parentElement?.textContent).toContain("from the next turn");
    expect(
      screen.getByRole("radio", { name: "Deep" }).getAttribute("aria-checked"),
    ).toBe("true");
    fireEvent.click(screen.getByRole("radio", { name: "Shallow" }));
    expect(onAgentOptionChange).toHaveBeenLastCalledWith("depth", "shallow");
    expect(screen.getByRole("dialog")).not.toBeNull();
  });

  it("shows no agent options when the provider reports none", () => {
    renderPicker();
    openPicker();

    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("greys out a model the chosen options rule out and never selects it", () => {
    const { onModelChange, onSelectionChange } = renderPicker({
      modelOptions: [
        modelRow("gpt-5.5", "GPT-5.5"),
        modelRow("gpt-5.2", "GPT-5.2", {
          disabled: true,
          disabledReason: "Turn off Daybreak to use this model",
        }),
        modelRow("o3", "o3"),
      ],
    });

    commandHandlers.get("modelPicker.cycleModel")?.({ target: getTrigger() });
    expect(onModelChange).toHaveBeenLastCalledWith("o3");

    openPicker();

    const blocked = screen
      .getByTitle("Turn off Daybreak to use this model")
      .closest("button");

    expect(blocked?.disabled).toBe(true);
    expect(
      screen.getByRole("button", { name: "5.2, Medium reasoning" }),
    ).toHaveProperty("disabled", true);

    if (blocked) fireEvent.click(blocked);
    expect(onModelChange).toHaveBeenCalledTimes(1);
    expect(onSelectionChange).not.toHaveBeenCalled();
  });

  it("formats an unlisted Gemini orchestrator model id when streamer mode is off", () => {
    renderPicker({
      modelValue: "gemini-pro-orchestrator-neon",
      modelOptions: [],
      streamerMode: false,
    });

    const trigger = getTrigger();
    expect(trigger.textContent).toContain("Orchestrator");
    expect(trigger.textContent).toContain("Neon");
    expect(trigger.textContent).not.toContain("gemini-pro-orchestrator-neon");
  });

  it("uses the label from moreModelOptions when the active model is in moreModelOptions", () => {
    renderPicker({
      modelValue: "gemini-pro-orchestrator-neon",
      modelOptions: [modelRow("gemini-4-neon", "Gemini 4 Neon")],
      moreModelOptions: [
        modelRow("gemini-pro-orchestrator-neon", "Orchestrator (Neon)"),
      ],
      streamerMode: false,
    });

    const trigger = getTrigger();
    expect(trigger.textContent).toContain("Orchestrator");
    expect(trigger.textContent).toContain("Neon");
    expect(trigger.textContent).not.toContain("gemini-pro-orchestrator-neon");
  });

  it("renders long and short trigger slots for Antigravity orchestrator variants and standard Gemini models", () => {
    const antigravityOptions: readonly ProviderPickerOption[] = [
      {
        value: "acp-antigravity",
        label: "Antigravity",
        icon: ProviderMaskIcon,
      },
      ...providerOptions,
    ];

    const antigravityReasoning: readonly PickerOption<ReasoningLevel>[] = [
      { value: "low", label: "Low" },
      { value: "medium", label: "Medium" },
      { value: "high", label: "High" },
      { value: "xhigh", label: "xHigh" },
    ];

    renderPicker({
      selectedProviderId: "acp-antigravity",
      pickerProviderOptions: antigravityOptions,
      modelValue: "gemini-pro-orchestrator-neon",
      modelOptions: [
        modelRow("gemini-pro-orchestrator-neon", "Orchestrator (Neon)"),
      ],
      pickerReasoningOptions: antigravityReasoning,
      reasoningValue: "high",
    });

    let trigger = getTrigger();
    expect(within(trigger).getByTestId("provider-mask-icon")).toBeTruthy();
    expect(trigger.textContent).toContain("Neon");
    expect(trigger.querySelector("[data-promptbox-compact-label]")).toBeNull();

    const orchVariant = trigger.querySelector<HTMLElement>(
      "[data-model-picker-orchestrator]",
    );

    expect(orchVariant).not.toBeNull();
    expect(orchVariant?.querySelector('[data-icon="Workflow"]')).not.toBeNull();
    expect(
      orchVariant?.querySelector("[data-promptbox-full-label]")?.textContent,
    ).toBe("Orchestrator");
    expect(
      orchVariant?.querySelector("[data-promptbox-compact-chip]"),
    ).toBeNull();
    expect(
      trigger.querySelector(
        "[data-model-picker-compact-reasoning][data-promptbox-compact-chip]",
      )?.textContent,
    ).toBe("H");
    expect(
      trigger.querySelector("[data-promptbox-hide-compact]")?.textContent,
    ).not.toBe("High");

    cleanup();

    renderPicker({
      selectedProviderId: "acp-antigravity",
      pickerProviderOptions: antigravityOptions,
      modelValue: "antigravity-orchestrator",
      modelOptions: [modelRow("antigravity-orchestrator", "Orchestrator")],
      pickerReasoningOptions: antigravityReasoning,
      reasoningValue: "xhigh",
    });

    trigger = getTrigger();

    const bareOrch = trigger.querySelector<HTMLElement>(
      "[data-model-picker-orchestrator]",
    );

    expect(bareOrch).not.toBeNull();
    expect(
      bareOrch?.querySelector("[data-promptbox-full-label]")?.textContent,
    ).toBe("Orchestrator");
    expect(
      bareOrch?.querySelector("[data-promptbox-compact-chip]")?.textContent,
    ).toBe("Orch");
    expect(
      trigger.querySelector("[data-model-picker-compact-reasoning]")
        ?.textContent,
    ).toBe("xH");

    cleanup();

    renderPicker({
      selectedProviderId: "acp-antigravity",
      pickerProviderOptions: antigravityOptions,
      modelValue: "gemini-pro-orchestrator",
      modelOptions: [
        modelRow("gemini-pro-orchestrator", "Gemini Pro Orchestrator"),
      ],
      pickerReasoningOptions: antigravityReasoning,
      reasoningValue: "medium",
    });

    trigger = getTrigger();
    expect(
      trigger.querySelector("[data-promptbox-full-label]")?.textContent,
    ).toBe("Gemini Pro");
    expect(
      trigger.querySelector("[data-promptbox-compact-label]")?.textContent,
    ).toBe("Pro");
    expect(
      trigger.querySelector("[data-model-picker-orchestrator]"),
    ).not.toBeNull();
    expect(
      trigger.querySelector("[data-model-picker-compact-reasoning]")
        ?.textContent,
    ).toBe("M");

    cleanup();

    renderPicker({
      selectedProviderId: "acp-antigravity",
      pickerProviderOptions: antigravityOptions,
      modelValue: "gemini-4-neon",
      modelOptions: [modelRow("gemini-4-neon", "Gemini 4 Neon")],
      pickerReasoningOptions: antigravityReasoning,
      reasoningValue: "high",
    });

    trigger = getTrigger();
    expect(
      trigger.querySelector("[data-promptbox-full-label]")?.textContent,
    ).toBe("Gemini 4 Neon");
    expect(
      trigger.querySelector("[data-promptbox-compact-label]")?.textContent,
    ).toBe("4 Neon");
    expect(
      trigger.querySelector("[data-model-picker-orchestrator]"),
    ).toBeNull();
    expect(
      trigger.querySelector("[data-model-picker-compact-reasoning]")
        ?.textContent,
    ).toBe("H");
  });

  it("renders Claude qualifier tags, Ultracode/Max reasoning, and Codex compact codes", () => {
    renderPicker({
      selectedProviderId: "claude-code",
      modelValue: "claude-opus-4-7[1m]",
      modelOptions: [modelRow("claude-opus-4-7[1m]", "Claude Opus 4.7 (1M)")],
      pickerReasoningOptions: [
        { value: "xhigh", label: "xHigh" },
        { value: "ultracode", label: "Ultracode" },
        { value: "max", label: "Max" },
      ],
      reasoningValue: "ultracode",
    });

    let trigger = getTrigger();
    expect(trigger.textContent).toContain("Opus 4.7");
    expect(
      trigger.querySelector("[data-promptbox-hide-compact]")?.textContent,
    ).toBe("1M");
    expect(
      trigger.querySelector("[data-model-picker-compact-reasoning]")
        ?.textContent,
    ).toBe("UC");

    cleanup();

    renderPicker({
      selectedProviderId: "claude-code",
      modelValue: "claude-opus-4-7",
      modelOptions: [modelRow("claude-opus-4-7", "Claude Opus 4.7")],
      pickerReasoningOptions: [{ value: "max", label: "Max" }],
      reasoningValue: "max",
    });

    trigger = getTrigger();
    expect(
      trigger.querySelector("[data-model-picker-compact-reasoning]"),
    ).toBeNull();
    expect(
      trigger.querySelector("[data-model-picker-reasoning-same]")?.textContent,
    ).toBe("Max");

    cleanup();

    const codexAllEfforts: readonly PickerOption<ReasoningLevel>[] = [
      { value: "none", label: "None" },
      { value: "xhigh", label: "xHigh" },
      { value: "ultra", label: "Ultra" },
    ];

    for (const [value, expectedShort] of [
      ["xhigh", "xH"],
      ["none", "Off"],
      ["ultra", "Ult"],
    ] as const) {
      renderPicker({
        selectedProviderId: "codex",
        modelValue: "gpt-5.6-sol",
        modelOptions: [modelRow("gpt-5.6-sol", "GPT-5.6-Sol")],
        pickerReasoningOptions: codexAllEfforts,
        reasoningValue: value,
      });

      expect(
        getTrigger().querySelector("[data-model-picker-compact-reasoning]")
          ?.textContent,
      ).toBe(expectedShort);
      cleanup();
    }
  });

  it("omits thinking level when selects is model and hides orchestrator badge behind streamer placeholder", () => {
    renderPicker({
      selects: "model",
      modelValue: "gemini-pro-orchestrator-neon",
      modelOptions: [
        modelRow("gemini-pro-orchestrator-neon", "Orchestrator (Neon)"),
      ],
      reasoningValue: "high",
    });

    let trigger = getTrigger();
    expect(
      trigger.querySelector("[data-model-picker-orchestrator]"),
    ).not.toBeNull();
    expect(
      trigger.querySelector("[data-model-picker-compact-reasoning]"),
    ).toBeNull();
    expect(
      trigger.querySelector("[data-model-picker-reasoning-same]"),
    ).toBeNull();

    cleanup();

    renderPicker({
      modelValue: "gemini-pro-orchestrator-neon",
      modelOptions: [],
      streamerMode: true,
    });

    trigger = getTrigger();
    expect(trigger.textContent).toContain("Selected model");
    expect(
      trigger.querySelector("[data-model-picker-orchestrator]"),
    ).toBeNull();
  });

  it("keeps the provider icon alongside Fast mode when disabled and keeps ReasoningLoadingIndicator visible in compact mode", () => {
    renderPicker({
      pickerProviderOptions: [
        { ...providerOptions[0], icon: ProviderMaskIcon },
        providerOptions[1],
      ],
      serviceTierOptions: [{ id: "fast", label: "Fast" }],
      serviceTierValue: "fast",
      disabled: true,
    });

    const trigger = getTrigger();
    expect(within(trigger).getByTestId("provider-mask-icon")).toBeTruthy();
    expect(
      within(trigger).getByRole("img", { name: "Fast mode" }),
    ).toBeTruthy();

    cleanup();

    renderPicker({
      modelOptions: [modelRow("selected", "Selected agent model")],
      pickerReasoningOptions: [],
      reasoningIsLoading: true,
    });

    const loadingStatus = within(getTrigger()).getByRole("status", {
      name: "Loading reasoning levels",
    });

    expect(loadingStatus.hasAttribute("data-promptbox-hide-compact")).toBe(
      false,
    );
  });
});
