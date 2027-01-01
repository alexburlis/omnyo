import {
  capturePendingVoiceTranscriptions,
  useDraftVoiceTranscriptions,
  VoiceTranscriptionCancelledError,
  VoiceTranscriptionFailedError,
  type CapturedVoiceTranscriptions,
  type OptimisticVoiceMeta,
} from "@/lib/voice-transcription-store";
import { registerNewChatStagedCallback } from "@/lib/send-outbox/new-chat-staging";
import { activatePluginDeferredSurface } from "@/lib/plugin-frontend-lazy";
import { createCoreComposerActions } from "@/lib/plugin-composer-handle";
import type { CapturedAttachmentUploads } from "./usePendingAttachmentUploads";
import { withPendingImageAlias } from "./useAttachmentHistory";
import { useDraftAttachmentUploads } from "@/components/thread/embedded-chat/useComposerAttachmentUploads";
import { useInitialPromptDraft } from "./mentions/initial-prompt-draft";
import { ProviderRequirementBanner } from "./banner/ProviderRequirementBanner";
import { Button } from "@omnyo/shared-ui/button";
import { recordTelemetryEvent } from "@/components/onboarding/onboarding-telemetry";
import {
  getPluginConfigurationRoutePath,
  getSettingsRoutePath,
} from "@/lib/route-paths";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import type { PromptBoxHandle } from "@/components/promptbox/PromptBoxInternal";
import { useNavigate } from "react-router-dom";
import {
  findLocalPathProjectSourceForHost,
  PERSONAL_PROJECT_ID,
  type EnvironmentMachineSelection,
  type Host,
  type JsonValue,
  type PermissionMode,
  type ProjectExecutionDefaults,
  type ReasoningLevel,
  type ServiceTier,
} from "@omnyo/domain";
import type {
  ExperimentalComposerSelection,
  NewThreadRequest,
  PluginEnvironmentProviderInputsChange,
} from "@omnyo/plugin-sdk";
import type {
  CreateThreadRequest,
  CreateExecutionInputSources,
  MachineChoice,
  SystemEnvironmentProvider,
  SystemExecutionOptionsModelLoadError,
} from "@omnyo/server-contract";
import type { ProjectSelectorCreateProjectConfig } from "@/components/pickers/ProjectSelector";
import {
  encodeReuseValue,
  encodeProviderValue,
  parseEnvironmentValue,
  REUSE_VALUE_WITHOUT_ENVIRONMENT,
} from "@/components/pickers/environment-picker-value";
import { providerInputsControlRequired } from "@/components/pickers/environment-provider-inputs";
import { useMachineProviderInputs } from "@/components/pickers/machine-provider-inputs";
import type { MachineRouting } from "@/components/pickers/MachineRoutingControl";
import { formatModelLoadErrorText } from "@/components/pickers/model-load-error-message";
import {
  declaredSessionOptionViews,
  SessionOptionsMenu,
  type SessionOptionChoices,
} from "@/components/pickers/SessionOptionsMenu";
import {
  buildExecutionControlsProps,
  usePlacedSessionOptions,
} from "./composer-execution-controls";
import { useComposerTypeahead } from "@/components/thread/embedded-chat/useComposerTypeahead";
import {
  NewThreadDockPanel,
  NewThreadPromptBox,
  type NewThreadPromptBoxProps,
} from "@/components/promptbox/NewThreadPromptBox";
import type {
  NewChatDockPlacement,
  NewChatDockVariant,
} from "@/components/promptbox/dock/NewChatDock";
import {
  describeWhere,
  supportsAutomaticMachine,
  type NewChatDockConfig,
} from "@/components/promptbox/dock/new-chat-where";
import { rankLauncherProjects } from "@/components/promptbox/dock/project-ranking";
import type { PromptMentionLinkResolver } from "@/components/promptbox/editor/prompt-mention-link";
import {
  type PluginComposerHost,
  useComposerHostSelection,
} from "@/components/plugin/plugin-composer-host";
import type { ExperimentalComposerSubmitOptions } from "@omnyo/plugin-sdk";
import {
  readExecutionSelection,
  applyComposerExecutionSelection,
  useCommittedComposerState,
  waitForSettledComposerState,
  useQueuedComposerSelection,
  type CommittedExecutionSelectionState,
} from "@/components/promptbox/composer-selection-settle";
import type { ModelPickerSelection } from "@/components/pickers/model-picker-selection";
import type { ModelPickerSelects } from "@/components/pickers/ModelFavoritesBar";
import {
  CORE_WORKSPACE_DEFAULT_INPUTS,
  newThreadEnvironmentArgsToSeed,
  providerArgsAsWorkspace,
} from "@/components/plugin/new-thread-environment-seed";
import { PluginSlotMount } from "@/components/plugin/PluginSlotMount";
import { usePluginSlots } from "@/lib/plugin-slots";
import { useSystemEnvironmentProviders } from "@/hooks/queries/environment-provider-queries";
import { useSystemMachineProviders } from "@/hooks/queries/machine-provider-queries";
import { usePluginList } from "@/hooks/queries/plugin-settings-queries";
import {
  selectHosts,
  selectPrimaryHost,
  useHosts,
} from "@/hooks/queries/host-queries";
import {
  stripProjectThreads,
  useProjectPromptHistory,
  type SidebarProject,
} from "@/hooks/queries/project-queries";
import { useSidebarNavigation } from "@/hooks/queries/sidebar-navigation-query";
import { useSystemConfig } from "@/hooks/queries/system-queries";
import {
  usePromptDraftController,
  usePromptDraftInputEmpty,
  usePromptDraftStructuralSnapshot,
  restoreFailedPromptDraft,
  getPromptDraftAccessor,
  type PromptDraftController,
  type PromptDraftScope,
} from "@/hooks/usePromptDraftStorage";
import { emptyPromptDraftState } from "@omnyo/client-core";
import type { PromptTextMention } from "@omnyo/domain";
import { promptDraftStorageKeyV1 } from "@/lib/prompt-draft-recovery-v1";
import {
  usePendingCheckout,
  usePromptBoxMachinePreference,
} from "@/hooks/thread-creation-options/persisted-selection-fields";
import { useThreadCreationOptions } from "@/hooks/useThreadCreationOptions";
import { useHostDaemon } from "@/hooks/useHostDaemon";
import { useComposerTextEffects } from "@/lib/composer-text-effects";
import {
  getMutationErrorMessage,
  showMutationErrorToast,
} from "@/lib/mutation-errors";
import { promptHistoryEntriesToDrafts } from "@/lib/prompt-history";
import { usePromptHistoryEnabled } from "@/hooks/usePromptHistoryEnabled";
import {
  arePromptDraftStatesEqual,
  getProjectStoredPromptAttachmentPaths,
  isPromptDraftEmpty,
  promptDraftToInput,
  type PromptDraftAttachment,
  type PromptDraftState,
} from "@omnyo/client-core";
import {
  getProjectComposeRoutePath,
  getThreadRoutePath,
  isProjectlessProjectId,
} from "@/lib/route-paths";
import { sdk } from "@/lib/sdk";
import { runComposerDraftSubmission } from "@/lib/run-composer-draft-submission";
import {
  isPendingChatId,
  reservePendingChatSubmission,
  resolvePendingThreadDraftScope,
} from "@/lib/pending-chat-creations";
import type { ComposerSendSlot } from "@/lib/composer-send-queue";
import {
  expectedPluginWait,
  type ExpectedPluginWait,
} from "@/lib/expected-plugin-wait";
import {
  buildReuseThreadOptions,
  resolveHostEnvironmentProvider,
  resolveNewThreadHostEnvironmentProvider,
  resolveProjectMachine,
  resolveRootComposeEffectiveEnvironmentValue,
  type SeededReuseEnvironment,
} from "@/views/root-compose-environment-selection";
import { useEnvironment } from "@/hooks/queries/environment-queries";
import { resolveRootComposeThreadEnvironment } from "@/views/root-compose-thread-environment";
import {
  MACHINE_SERVER_ACCESS_TITLE,
  machineServerAccessBlockedReason,
} from "@/components/machines/machine-server-access";

class BlockedSubmissionError extends Error {}

const callerHandledSubmissionErrors = new WeakSet<object>();

type NewThreadComposerSelectionScope = "new-thread" | "component-local";

const MODEL_PICKER_SELECTS: Record<
  NewThreadComposerSelectionScope,
  ModelPickerSelects
> = {
  "new-thread": "model-and-effort",
  "component-local": "model-and-effort",
};

export interface NewThreadComposerSeed {
  providerId?: string;
  model?: string;
  reasoningLevel?: ReasoningLevel;
  serviceTier?: ServiceTier;
  permissionMode?: PermissionMode;
  environment?: NewThreadRequest["environment"];
  initialPrompt?: string;
}

interface NewThreadComposerLocks {
  project?: boolean;
  provider?: boolean;
  environment?: boolean;
  execution?: boolean;
}

type ProjectChangeOutcome = "changed" | "unchanged" | "refused";

interface NewThreadComposerSelectionState extends CommittedExecutionSelectionState {
  requestedProjectId: string;
  projectId: string;
  submissionEnvironment: NewThreadRequest["environment"] | null;
  changeProject: (nextProjectId: string) => Promise<ProjectChangeOutcome>;
  changeEnvironment: (
    value: string,
    providerMachine: EnvironmentMachineSelection | null,
    inputs?: JsonValue,
    machineChoice?: MachineChoice,
  ) => void;
}

const NO_SESSION_OPTION_CHOICES: SessionOptionChoices = {};

function readNewThreadComposerSelection(
  state: NewThreadComposerSelectionState,
): ExperimentalComposerSelection {
  return {
    projectId: state.projectId,
    ...(state.submissionEnvironment === null
      ? {}
      : { environment: state.submissionEnvironment }),
    ...readExecutionSelection(state),
  };
}

interface NewThreadComposerPromptOptions {
  id?: string;
  placeholder?: string;
  autoFocus?: boolean;
  focusOnTouch?: boolean;
  banner?: ReactNode;
  header?: ReactNode;
  blockedReason?: string;
  resolveMentionLink?: PromptMentionLinkResolver;
  pluginComposerHost?: PluginComposerHost;
  textEffects?: NewThreadPromptBoxProps["textEffects"];
  allowNoProject?: boolean;
  createProject?: ProjectSelectorCreateProjectConfig;
  onRequestMachineSetup?: (host: Host, initialPath?: string) => void;
  locks?: NewThreadComposerLocks;
  mentionMenuPlacement: NewThreadPromptBoxProps["mentionMenuPlacement"];
  selectionLayout?: "footer" | "dock";
  dockPlacement?: NewChatDockPlacement;
  promptBoxRef?: RefObject<PromptBoxHandle | null>;
}

interface NewThreadComposerDockOptions {
  allowNoProject?: boolean;
  createProject?: ProjectSelectorCreateProjectConfig;
  onRequestMachineSetup?: (host: Host, initialPath?: string) => void;
  locks?: NewThreadComposerLocks;
  variant?: NewChatDockVariant;
}

type ParsedEnvironment = ReturnType<typeof parseEnvironmentValue>;

export interface NewThreadComposerState {
  projectId: string;
  /** Changes the project as the project picker does, moving attachments along. */
  selectProject: (projectId: string) => Promise<void>;
  isProjectless: boolean;
  projects: readonly SidebarProject[] | undefined;
  sidebarNavigationError: Error | null;
  currentProject: SidebarProject | undefined;
  projectSources: SidebarProject["sources"];
  connectedHostIds: ReadonlySet<string>;
  primaryHostId: string | null;
  parsedEnvironment: ParsedEnvironment;
  projectHostId: string | null;
  panelThreadId: string | null;
  selectedProviderId: string;
  promptDraft: PromptDraftController;
  focusPromptBox: () => void;
  pluginComposerHost: PluginComposerHost;
  textEffects: NewThreadPromptBoxProps["textEffects"];
  seedEnvironmentSelectionValue: (value: string) => void;
  hostSelectionReady: boolean;
  selectHostForNewEnvironment: (hostId: string) => void;
  setEnvironmentSelectionValue: (
    value: string,
    providerHostId?: string | EnvironmentMachineSelection | null,
  ) => void;
  setProviderModelReasoning: (selection: ModelPickerSelection) => void;
  setPermissionMode: (value: PermissionMode) => void;
  setServiceTier: (value: ServiceTier | undefined) => void;
  renderPromptBox: (options: NewThreadComposerPromptOptions) => ReactNode;
  renderDock: (options?: NewThreadComposerDockOptions) => ReactNode;
}

export interface NewThreadComposerSubmission extends NewThreadRequest {
  capturedUploads?: CapturedAttachmentUploads;
  pendingVoice?: OptimisticVoiceMeta;
  prepareInput?: () => Promise<NewThreadRequest["input"]>;
  retryPrepareInput?: (
    voice: CapturedVoiceTranscriptions,
  ) => Promise<NewThreadRequest["input"]>;
  sendReservation?: ComposerSendSlot;
  pluginSubmission?: CreateThreadRequest["pluginSubmission"];
  sendAt?: number;
  expectedPluginWait?: ExpectedPluginWait;
}

export interface NewThreadComposerProps {
  projectId: string | null;
  onProjectChange: (projectId: string) => void | Promise<void>;
  draftStorage: PromptDraftScope;
  failedDraftRestoreScope?: PromptDraftScope;
  selectionScope: NewThreadComposerSelectionScope;
  seed?: NewThreadComposerSeed;
  resetKey?: string | number | null;
  preferReadyProviderWhenUnset?: boolean;
  onSubmit: (request: NewThreadComposerSubmission) => void | Promise<void>;
  focusRequest?: number;
  children: (state: NewThreadComposerState) => ReactNode;
}

function NewThreadComposerStateRenderer({
  render,
  state,
}: {
  render: NewThreadComposerProps["children"];
  state: NewThreadComposerState;
}) {
  return render(state);
}

type LiveDraftNewThreadPromptBoxProps = Omit<
  NewThreadPromptBoxProps,
  "attachments" | "history" | "mentionRanges" | "value"
> & {
  attachments: Omit<NewThreadPromptBoxProps["attachments"], "items">;
  history: Omit<NewThreadPromptBoxProps["history"], "currentDraft">;
  promptDraft: PromptDraftController;
};

const EMPTY_PROMPT_DRAFT = emptyPromptDraftState();

const EMPTY_MENTIONS: readonly PromptTextMention[] = [];

function LiveDraftNewThreadPromptBox({
  attachments,
  history,
  promptDraft,
  ...promptBoxProps
}: LiveDraftNewThreadPromptBoxProps) {
  const draftStructure = usePromptDraftStructuralSnapshot(promptDraft);

  return (
    <NewThreadPromptBox
      {...promptBoxProps}
      value=""
      mentionRanges={EMPTY_MENTIONS}
      draftController={promptDraft}
      draftStructure={draftStructure}
      history={{ ...history, currentDraft: EMPTY_PROMPT_DRAFT }}
      attachments={{ ...attachments, items: draftStructure.attachments }}
    />
  );
}

type ProjectDefaultsState =
  | { status: "pending" }
  | { status: "error" }
  | { status: "resolved"; defaults: ProjectExecutionDefaults | null };

export interface ResolveNewThreadSubmitDisabledReasonArgs {
  environmentProviderInputsBlocker: string | null;
  environmentSetupRequiredReason: string | null;
  isCopyingAttachments: boolean;
  isLoadingModels: boolean;
  isSubmitting: boolean;
  isUploading: boolean;
  modelLoadError: SystemExecutionOptionsModelLoadError | null;
  projectDefaultsStatus: ProjectDefaultsState["status"];
  projectDefaultsUnavailable: boolean;
  promptInputEmpty: boolean;
  providerDisplayName: string;
  selectedProviderId: string;
  selectedThreadModel: string;
  submissionEnvironmentUnavailable: boolean;
}

export function resolveNewThreadSubmitDisabledReason({
  environmentProviderInputsBlocker,
  environmentSetupRequiredReason,
  isCopyingAttachments,
  isLoadingModels,
  isSubmitting,
  isUploading,
  modelLoadError,
  projectDefaultsStatus,
  projectDefaultsUnavailable,
  promptInputEmpty,
  providerDisplayName,
  selectedProviderId,
  selectedThreadModel,
  submissionEnvironmentUnavailable,
}: ResolveNewThreadSubmitDisabledReasonArgs): string | null {
  if (isSubmitting) return "Starting thread...";

  if (isCopyingAttachments) {
    return "Moving attachments to the selected project...";
  }

  if (isUploading) return "Uploading attachments...";

  if (projectDefaultsUnavailable) {
    return projectDefaultsStatus === "error"
      ? "Could not load the project's execution defaults."
      : "Loading the project's execution defaults...";
  }

  if (!selectedProviderId) return "Select a provider.";

  if (isLoadingModels) {
    return "Loading models from the selected machine...";
  }

  const fatalModelLoadError =
    modelLoadError?.code === "provider_unavailable" ||
    modelLoadError?.code === "missing_executable" ||
    modelLoadError?.code === "auth_required";

  if (modelLoadError && (fatalModelLoadError || !selectedThreadModel)) {
    return formatModelLoadErrorText({
      error: modelLoadError,
      providerLabel: providerDisplayName || selectedProviderId,
    });
  }

  if (!selectedThreadModel) return "Select a model.";

  if (environmentSetupRequiredReason) return environmentSetupRequiredReason;

  if (environmentProviderInputsBlocker) return environmentProviderInputsBlocker;

  if (submissionEnvironmentUnavailable) return "Select an environment.";

  if (promptInputEmpty) return "Enter a prompt or attach a file.";

  return null;
}

export function resolveNewThreadProjectDefaultsState({
  cachedDefaults,
  projectFound,
}: {
  cachedDefaults: ProjectExecutionDefaults | null | undefined;
  projectFound: boolean;
}): ProjectDefaultsState {
  if (cachedDefaults !== undefined) {
    return { status: "resolved", defaults: cachedDefaults };
  }

  if (!projectFound) return { status: "pending" };

  return { status: "resolved", defaults: null };
}

function mergeMissingPromptDraftAttachments(
  currentAttachments: readonly PromptDraftAttachment[],
  preservedAttachments: readonly PromptDraftAttachment[],
): PromptDraftAttachment[] | null {
  const existingPaths = new Set(
    currentAttachments.map((attachment) => attachment.path),
  );

  const missingAttachments = preservedAttachments.filter(
    (attachment) => !existingPaths.has(attachment.path),
  );

  return missingAttachments.length === 0
    ? null
    : [...currentAttachments, ...missingAttachments];
}

export function restorePromptDraftAfterOptionChange({
  currentDraft,
  preservedDraft,
}: {
  currentDraft: PromptDraftState;
  preservedDraft: PromptDraftState | null;
}): PromptDraftState | null {
  if (
    preservedDraft === null ||
    arePromptDraftStatesEqual(currentDraft, preservedDraft)
  ) {
    return null;
  }

  let restoredDraft = currentDraft;
  let changed = false;

  if (isPromptDraftEmpty(currentDraft) && !isPromptDraftEmpty(preservedDraft)) {
    restoredDraft = preservedDraft;
    changed = true;
  } else if (
    currentDraft.text === preservedDraft.text &&
    currentDraft.mentions !== preservedDraft.mentions &&
    JSON.stringify(currentDraft.mentions) !==
      JSON.stringify(preservedDraft.mentions)
  ) {
    restoredDraft = { ...restoredDraft, mentions: preservedDraft.mentions };
    changed = true;
  }

  const mergedAttachments = mergeMissingPromptDraftAttachments(
    restoredDraft.attachments,
    preservedDraft.attachments,
  );

  if (mergedAttachments !== null) {
    restoredDraft = { ...restoredDraft, attachments: mergedAttachments };
    changed = true;
  }

  return changed ? restoredDraft : null;
}

function useDraftPreservingOptionChange<T>(
  current: T,
  setValue: (value: T) => void,
  snapshot: () => void,
): (value: T) => void {
  return useCallback(
    (value: T) => {
      if (Object.is(current, value)) return;
      snapshot();
      setValue(value);
    },
    [current, setValue, snapshot],
  );
}

function providerInputsScopeKey(
  projectId: string,
  value: string,
  hostId: string | null,
): string {
  return `${projectId}\0${value}\0${hostId ?? ""}`;
}

function resolvePanelThreadId(
  environmentId: string | null,
  reuseThreadOptions: ReturnType<typeof buildReuseThreadOptions>,
): string | null {
  if (environmentId === null) return null;

  return (
    reuseThreadOptions.find((option) => option.environmentId === environmentId)
      ?.threads[0]?.id ?? null
  );
}

async function runAsyncWithFinally<T>(
  work: () => Promise<T>,
  cleanup: () => void,
): Promise<T> {
  try {
    return await work();
  } finally {
    cleanup();
  }
}

function runSyncWithFinally<T>(work: () => T, cleanup: () => void): T {
  try {
    return work();
  } finally {
    cleanup();
  }
}

export function NewThreadComposer({
  projectId: requestedProjectId,
  onProjectChange,
  draftStorage,
  failedDraftRestoreScope,
  selectionScope,
  seed,
  resetKey,
  preferReadyProviderWhenUnset = false,
  onSubmit,
  focusRequest,
  children,
}: NewThreadComposerProps) {
  const navigate = useNavigate();

  const [localPromptBoxFocusRequest, setLocalPromptBoxFocusRequest] = useState<
    number | null
  >(null);

  const promptBoxFocusRequest =
    focusRequest === undefined && localPromptBoxFocusRequest === null
      ? undefined
      : `${focusRequest ?? ""}:${localPromptBoxFocusRequest ?? ""}`;

  const sidebarNavigationQuery = useSidebarNavigation();

  const projects = useMemo(
    () => sidebarNavigationQuery.data?.projects.map(stripProjectThreads),
    [sidebarNavigationQuery.data],
  );

  const requestedCandidate = requestedProjectId ?? PERSONAL_PROJECT_ID;

  const candidateKnown =
    isProjectlessProjectId(requestedCandidate) ||
    (projects?.some((project) => project.id === requestedCandidate) ?? false);

  const replayKnowsCandidate =
    !sidebarNavigationQuery.isPlaceholderData || candidateKnown;

  const sidebarNavigationSettled =
    sidebarNavigationQuery.isError ||
    (sidebarNavigationQuery.isSuccess && replayKnowsCandidate);

  const projectId = useMemo(() => {
    if (isProjectlessProjectId(requestedCandidate)) return PERSONAL_PROJECT_ID;

    if (!projects || !replayKnowsCandidate) return requestedCandidate;

    return candidateKnown ? requestedCandidate : PERSONAL_PROJECT_ID;
  }, [candidateKnown, projects, replayKnowsCandidate, requestedCandidate]);

  const isProjectless = isProjectlessProjectId(projectId);

  const currentProject = useMemo(() => {
    if (isProjectless) {
      const personalProject = sidebarNavigationQuery.data?.personalProject;

      return personalProject ? stripProjectThreads(personalProject) : undefined;
    }

    return projects?.find((project) => project.id === projectId);
  }, [isProjectless, projectId, projects, sidebarNavigationQuery.data]);

  const projectSources = useMemo(
    () => currentProject?.sources ?? [],
    [currentProject?.sources],
  );

  const projectOptions = useMemo(
    () => projects?.map(({ id, name }) => ({ id, name })) ?? [],
    [projects],
  );

  const hostsQuery = useHosts();
  const { localHostId, isLocalHostLoading } = useHostDaemon();

  const availableHosts = useMemo(
    () => selectHosts(hostsQuery.data, "persistent"),
    [hostsQuery.data],
  );

  const systemConfigQuery = useSystemConfig();

  const primaryHostId =
    selectPrimaryHost(
      availableHosts,
      systemConfigQuery.data?.primaryHostId ?? null,
    )?.id ?? null;

  const defaultThreadMachineId =
    systemConfigQuery.data?.generalSettings?.defaultThreadMachineId ?? null;

  const defaultHostId = defaultThreadMachineId ?? primaryHostId;

  const knownHostIds = useMemo(
    () => new Set(availableHosts.map((host) => host.id)),
    [availableHosts],
  );

  const connectedHostIds = useMemo(
    () =>
      new Set(
        availableHosts
          .filter((host) => host.status === "connected")
          .map((host) => host.id),
      ),
    [availableHosts],
  );

  const worktreeHostNameById = useMemo(() => {
    const hosts = availableHosts;

    return hosts.length <= 1
      ? null
      : new Map(hosts.map((host) => [host.id, host.name]));
  }, [availableHosts]);

  const projectThreads = useMemo(() => {
    const navigation = sidebarNavigationQuery.data;

    if (!navigation) return undefined;

    if (isProjectless) return navigation.personalProject.threads;

    return navigation.projects.find((project) => project.id === projectId)
      ?.threads;
  }, [isProjectless, projectId, sidebarNavigationQuery.data]);

  const reuseThreadOptionsLoading =
    projectThreads === undefined && !sidebarNavigationSettled;

  const threadDerivedReuseOptions = useMemo(
    () => buildReuseThreadOptions(projectThreads ?? [], worktreeHostNameById),
    [projectThreads, worktreeHostNameById],
  );

  const { providers: registeredEnvironmentProviders } =
    useSystemEnvironmentProviders();

  const environmentProviders = useMemo(
    () =>
      registeredEnvironmentProviders?.filter((provider) =>
        isProjectless
          ? !provider.requires.projectCheckout && !provider.requires.gitRemote
          : !provider.requires.projectless,
      ),
    [isProjectless, registeredEnvironmentProviders],
  );

  const { providers: projectEnvironmentProviders } =
    useSystemEnvironmentProviders({ projectId });

  const projectGitRemoteUrl = currentProject?.gitRemoteUrl;

  const environmentProvidersByHostId = useMemo(
    () =>
      new Map(
        availableHosts.map((host) => [
          host.id,
          (environmentProviders ?? [])
            .filter(
              (provider) =>
                !provider.machineProviderId &&
                (!(
                  provider.requires.projectCheckout ||
                  provider.requires.gitCheckout
                ) ||
                  findLocalPathProjectSourceForHost(projectSources, host.id) !==
                    undefined) &&
                (!provider.requires.gitRemote || projectGitRemoteUrl != null),
            )
            .map((provider) => ({
              ...provider,
              availability:
                projectEnvironmentProviders?.find(
                  (candidate) => candidate.id === provider.id,
                )?.machineAvailability[host.id] ?? null,
            })),
        ]),
      ),
    [
      availableHosts,
      environmentProviders,
      projectEnvironmentProviders,
      projectGitRemoteUrl,
      projectSources,
    ],
  );

  const { providers: machineProviders } = useSystemMachineProviders();
  const pluginList = usePluginList({ enabled: true });

  const seedSignature = JSON.stringify([
    projectId,
    resetKey ?? null,
    seed?.providerId ?? null,
    seed?.model ?? null,
    seed?.reasoningLevel ?? null,
    seed?.serviceTier ?? null,
    seed?.permissionMode ?? null,
    seed?.environment ?? null,
  ]);

  const environmentSeed = useMemo(
    () =>
      seed?.environment === undefined
        ? null
        : newThreadEnvironmentArgsToSeed(seed.environment),
    [seed?.environment],
  );

  const seededReuseEnvironmentId = useMemo(() => {
    if (environmentSeed === null) return null;
    const parsed = parseEnvironmentValue(environmentSeed.selectionValue);

    return parsed?.type === "reuse" ? parsed.environmentId : null;
  }, [environmentSeed]);

  const seededReuseIsThreadDerived =
    seededReuseEnvironmentId !== null &&
    threadDerivedReuseOptions.some(
      (option) => option.environmentId === seededReuseEnvironmentId,
    );

  const seededReuseLookupId =
    seededReuseEnvironmentId !== null && !seededReuseIsThreadDerived
      ? seededReuseEnvironmentId
      : null;

  const seededReuseEnvironmentQuery = useEnvironment(seededReuseLookupId);

  const seededReuseEnvironmentRow =
    seededReuseLookupId !== null &&
    seededReuseEnvironmentQuery.data?.id === seededReuseLookupId &&
    seededReuseEnvironmentQuery.data.status !== "destroyed"
      ? seededReuseEnvironmentQuery.data
      : null;

  const seededReuseEnvironment = useMemo<SeededReuseEnvironment | null>(() => {
    if (seededReuseEnvironmentId === null) return null;

    if (seededReuseIsThreadDerived) {
      return { environmentId: seededReuseEnvironmentId, status: "available" };
    }

    if (seededReuseEnvironmentQuery.isPending) {
      return { environmentId: seededReuseEnvironmentId, status: "pending" };
    }

    return {
      environmentId: seededReuseEnvironmentId,
      status: seededReuseEnvironmentRow === null ? "missing" : "available",
    };
  }, [
    seededReuseEnvironmentId,
    seededReuseEnvironmentQuery.isPending,
    seededReuseEnvironmentRow,
    seededReuseIsThreadDerived,
  ]);

  const reuseThreadOptions = useMemo(() => {
    if (seededReuseEnvironmentRow === null) return threadDerivedReuseOptions;

    return [
      ...threadDerivedReuseOptions,
      {
        environmentId: seededReuseEnvironmentRow.id,
        branchName: seededReuseEnvironmentRow.branchName,
        name: seededReuseEnvironmentRow.name,
        path: seededReuseEnvironmentRow.path,
        environmentProviderId:
          seededReuseEnvironmentRow.environmentProviderId ?? null,
        hostId: seededReuseEnvironmentRow.hostId,
        hostName:
          worktreeHostNameById?.get(seededReuseEnvironmentRow.hostId) ?? null,
        threads: [],
      },
    ];
  }, [
    seededReuseEnvironmentRow,
    threadDerivedReuseOptions,
    worktreeHostNameById,
  ]);

  const { value: storedMachineId, setValue: setStoredMachineId } =
    usePromptBoxMachinePreference(projectId);

  const [pendingCheckout, setPendingCheckout] = usePendingCheckout(
    projectId,
    promptDraftStorageKeyV1(draftStorage),
  );

  const [activeSeedSignature, setActiveSeedSignature] = useState(seedSignature);
  const [seedOverridden, setBranchSeedOverridden] = useState(false);

  const [pickedProviderMachine, setPickedProviderMachine] = useState<{
    projectId: typeof projectId;
    selectionValue: string;
    machine: EnvironmentMachineSelection;
  } | null>(null);

  if (
    activeSeedSignature !== seedSignature ||
    (pickedProviderMachine && pickedProviderMachine.projectId !== projectId)
  ) {
    setActiveSeedSignature(seedSignature);
    setBranchSeedOverridden(false);
    setPickedProviderMachine(null);
  }

  const isProviderAvailableOnHost = useCallback(
    (hostId: string | null, providerId: string | undefined): boolean =>
      hostId !== null &&
      providerId !== undefined &&
      knownHostIds.has(hostId) &&
      (environmentProvidersByHostId
        .get(hostId)
        ?.some(
          (candidate) =>
            candidate.id === providerId &&
            candidate.availability?.status !== "unavailable",
        ) ??
        false),
    [environmentProvidersByHostId, knownHostIds],
  );

  const resolveEffectiveEnvironmentValue = useCallback(
    (value: string) =>
      resolveRootComposeEffectiveEnvironmentValue({
        defaultThreadMachineId,
        environmentSelectionValue: value,
        environmentProviders,
        isProjectless,
        knownHostIds,
        primaryHostId,
        projectSources,
        reuseThreadOptions,
        reuseThreadOptionsLoading,
        seededReuseEnvironment,
      }),
    [
      defaultThreadMachineId,
      environmentProviders,
      isProjectless,
      knownHostIds,
      primaryHostId,
      projectSources,
      reuseThreadOptions,
      reuseThreadOptionsLoading,
      seededReuseEnvironment,
    ],
  );

  const resolveReuseEnvironmentHostId = useCallback(
    (environmentId: string | null) =>
      environmentId === null
        ? null
        : (projectThreads?.find(
            (thread) => thread.environmentId === environmentId,
          )?.environmentHostId ??
          (seededReuseEnvironmentRow?.id === environmentId
            ? seededReuseEnvironmentRow.hostId
            : null)),
    [projectThreads, seededReuseEnvironmentRow],
  );

  const resolveProviderSelection = useCallback(
    (
      effectiveValue: string,
    ): {
      provider: SystemEnvironmentProvider;
      machine: EnvironmentMachineSelection | null;
      machineChoice: MachineChoice;
    } | null => {
      const parsedValue = parseEnvironmentValue(effectiveValue);

      if (parsedValue?.type !== "provider") return null;

      const provider = environmentProviders?.find(
        (candidate) => candidate.id === parsedValue.environmentProviderId,
      );

      if (provider === undefined) return null;

      if (provider.machineProviderId)
        return { provider, machine: null, machineChoice: "explicit" };

      const picked =
        pickedProviderMachine?.selectionValue === effectiveValue
          ? pickedProviderMachine.machine
          : null;

      if (picked !== null)
        return { provider, machine: picked, machineChoice: "explicit" };

      const seeded =
        !seedOverridden &&
        environmentSeed !== null &&
        environmentSeed.selectionValue === effectiveValue
          ? environmentSeed.providerMachine
          : null;

      if (seeded !== null)
        return { provider, machine: seeded, machineChoice: "explicit" };

      if (
        selectionScope === "new-thread" &&
        pendingCheckout?.selectionValue === effectiveValue &&
        pendingCheckout.machine.hostId === storedMachineId
      ) {
        return {
          provider,
          machine: pendingCheckout.machine,
          machineChoice: "explicit",
        };
      }

      const hostId = resolveProjectMachine({
        defaultThreadMachineId,
        rememberedHostId:
          selectionScope === "new-thread" && storedMachineId !== ""
            ? storedMachineId
            : null,
        localHostId,
        primaryHostId,
        sources: projectSources,
        hostOrder: availableHosts.map((host) => host.id),
        connectedHostIds,
        isUsable: (hostId) => isProviderAvailableOnHost(hostId, provider.id),
      });

      return {
        provider,
        machine: hostId === null ? null : { type: "existing", hostId },
        machineChoice: "default",
      };
    },
    [
      seedOverridden,
      environmentSeed,
      environmentProviders,
      isProviderAvailableOnHost,
      pickedProviderMachine,
      pendingCheckout,
      defaultThreadMachineId,
      selectionScope,
      storedMachineId,
      primaryHostId,
      localHostId,
      connectedHostIds,
      projectSources,
      availableHosts,
    ],
  );

  const resolveProviderRouting = useCallback(
    (environmentSelectionValue: string) => {
      const effectiveValue = resolveEffectiveEnvironmentValue(
        environmentSelectionValue,
      );

      const providerSelection = resolveProviderSelection(effectiveValue);

      if (providerSelection !== null) {
        return providerSelection.machine?.type !== "existing"
          ? {}
          : { hostId: providerSelection.machine.hostId };
      }

      const parsed = parseEnvironmentValue(effectiveValue);

      return parsed?.type === "reuse" && parsed.environmentId !== null
        ? { environmentId: parsed.environmentId }
        : {};
    },
    [resolveEffectiveEnvironmentValue, resolveProviderSelection],
  );

  const projectDefaultsState = resolveNewThreadProjectDefaultsState({
    cachedDefaults: currentProject?.defaultExecutionOptions,
    projectFound: currentProject !== undefined,
  });

  const projectDefaults =
    projectDefaultsState.status === "resolved"
      ? projectDefaultsState.defaults
      : undefined;

  const projectDefaultsUnavailable =
    projectDefaultsState.status !== "resolved" &&
    (seed?.providerId === undefined ||
      seed?.model === undefined ||
      seed?.reasoningLevel === undefined ||
      seed?.permissionMode === undefined);

  const providerRoutingReady =
    !isLocalHostLoading &&
    !hostsQuery.isPending &&
    !systemConfigQuery.isPending &&
    sidebarNavigationSettled &&
    environmentProviders !== undefined;

  const resolveClaudeProfileHostId = useCallback(
    (routing: { hostId?: string; environmentId?: string }) =>
      routing.hostId ??
      (routing.environmentId
        ? resolveReuseEnvironmentHostId(routing.environmentId)
        : defaultHostId),
    [defaultHostId, resolveReuseEnvironmentHostId],
  );

  const creationOptions = useThreadCreationOptions({
    automaticClaudeProfile: true,
    claudeProjectId: projectId,
    resolveClaudeProfileHostId,
    enabled: providerRoutingReady && !projectDefaultsUnavailable,
    scope: selectionScope,
    preferenceProjectId: projectId,
    resetKey: `${projectId}\0${seedSignature}`,
    resolveProviderRouting,
    initialProviderId: seed?.providerId ?? projectDefaults?.providerId,
    preferReadyProviderWhenUnset:
      preferReadyProviderWhenUnset && projectDefaults === null,
    initialModel: seed?.model ?? projectDefaults?.model,
    initialServiceTier: seed?.serviceTier ?? projectDefaults?.serviceTier,
    initialReasoningLevel:
      seed?.reasoningLevel ?? projectDefaults?.reasoningLevel,
    initialPermissionMode:
      seed?.permissionMode ?? projectDefaults?.permissionMode,
    initialEnvironmentSelectionValue: environmentSeed?.selectionValue,
  });

  const {
    activeModel,
    catalogModelOptions,
    executionInputSources,
    executionOptionsRouting,
    environmentSelectionValue,
    hasMultipleProviders,
    isLoadingModels,
    modelCatalogIsSettled,
    modelCatalogIsVerified,
    modelLoadError,
    modelNotice,
    modelLoadFailed,
    modelOptions,
    moreModelOptions,
    permissionMode,
    permissionModeOptions,
    providerOptions,
    providers: executionProviders,
    reasoningLevel,
    reasoningOptions,
    isLoadingReasoning,
    selectedModel,
    selectedProviderComposerActions,
    selectedProviderDisplayName,
    selectedProviderId,
    serviceTier,
    serviceTierSupportByProvider,
    serviceTierOptions,
    setEnvironmentSelectionValue: setCreationEnvironmentSelectionValue,
    setPermissionMode,
    setProviderModelReasoning,
    setReasoningLevel,
    setSelectedModel,
    setSelectedProviderId,
    setServiceTier,
    supportsPermissionModeSelection,
    supportsServiceTier,
    clearReuseEnvironment,
    declaredSessionOptions,
    sessionOptionSelections,
    sessionOptionSelectionsForProvider,
    setSessionOption,
  } = creationOptions;

  const selectedThreadModel = activeModel?.model ?? selectedModel;

  const declaredSessionOptionList = useMemo(
    () =>
      declaredSessionOptionViews(
        declaredSessionOptions,
        sessionOptionSelections,
        activeModel?.sessionOptions ?? [],
      ),
    [
      activeModel?.sessionOptions,
      declaredSessionOptions,
      sessionOptionSelections,
    ],
  );

  const { placedSessionOptions, pickerSessionOptionSections } =
    usePlacedSessionOptions({
      options: declaredSessionOptionList,
      permissionModeOptions,
      selectedProviderComposerActions,
      choices: NO_SESSION_OPTION_CHOICES,
    });

  const providerIds = useMemo(
    () => providerOptions.map((option) => option.value),
    [providerOptions],
  );

  const promptDraft = usePromptDraftController(draftStorage);
  const textEffects = useComposerTextEffects(promptDraft.storageKey);
  const promptOptionDraftSnapshotRef = useRef<PromptDraftState | null>(null);

  const snapshotDraftBeforeOptionChange = useCallback(() => {
    const currentDraft = promptDraft.getCurrent();
    promptOptionDraftSnapshotRef.current = isPromptDraftEmpty(currentDraft)
      ? null
      : currentDraft;
  }, [promptDraft]);

  useEffect(() => {
    const preservedDraft = promptOptionDraftSnapshotRef.current;

    if (preservedDraft === null) return;
    promptOptionDraftSnapshotRef.current = null;

    const restoredDraft = restorePromptDraftAfterOptionChange({
      currentDraft: promptDraft.getCurrent(),
      preservedDraft,
    });

    if (restoredDraft !== null) promptDraft.setDraft(restoredDraft);
  });

  const [environmentProviderInputsOverride, setProviderInputsOverride] =
    useState<{ scopeKey: string; value: JsonValue | null } | null>(null);

  const [environmentProviderInputsBlocked, setProviderInputsBlocked] =
    useState<{ scopeKey: string; reason: string } | null>(null);

  const changeEnvironment = useCallback(
    (
      value: string,
      providerTarget: string | EnvironmentMachineSelection | null = null,
      inputs?: JsonValue,
      machineChoice: MachineChoice = "explicit",
    ) => {
      const providerMachine =
        typeof providerTarget === "string"
          ? { type: "existing" as const, hostId: providerTarget }
          : providerTarget;

      const pickedMachine =
        machineChoice === "explicit" ? providerMachine : null;

      const currentProviderMachine =
        pickedProviderMachine?.selectionValue === value
          ? pickedProviderMachine.machine
          : null;

      const inputsScopeKey = providerInputsScopeKey(
        projectId,
        value,
        providerMachine?.type === "existing" ? providerMachine.hostId : null,
      );

      const inputsUnchanged =
        inputs === undefined ||
        (environmentProviderInputsOverride?.scopeKey === inputsScopeKey &&
          JSON.stringify(environmentProviderInputsOverride.value) ===
            JSON.stringify(inputs));

      if (
        Object.is(environmentSelectionValue, value) &&
        JSON.stringify(pickedMachine) ===
          JSON.stringify(currentProviderMachine) &&
        inputsUnchanged
      ) {
        return;
      }

      snapshotDraftBeforeOptionChange();
      setBranchSeedOverridden(true);
      setPickedProviderMachine(
        pickedMachine === null
          ? null
          : { projectId, selectionValue: value, machine: pickedMachine },
      );

      if (inputs !== undefined) {
        setProviderInputsBlocked(null);
        setProviderInputsOverride({ scopeKey: inputsScopeKey, value: inputs });
      }

      if (selectionScope === "new-thread") {
        setPendingCheckout(
          providerMachine?.type === "existing" && providerMachine.clonePath
            ? {
                selectionValue: value,
                machine: {
                  ...providerMachine,
                  clonePath: providerMachine.clonePath,
                },
              }
            : null,
        );
      }

      if (
        selectionScope === "new-thread" &&
        machineChoice === "explicit" &&
        parseEnvironmentValue(value)?.type === "provider"
      ) {
        setStoredMachineId(
          providerMachine?.type === "existing" ? providerMachine.hostId : "",
        );
      }

      setCreationEnvironmentSelectionValue(value);
    },
    [
      environmentProviderInputsOverride,
      environmentSelectionValue,
      pickedProviderMachine,
      projectId,
      setCreationEnvironmentSelectionValue,
      selectionScope,
      setStoredMachineId,
      setPendingCheckout,
      snapshotDraftBeforeOptionChange,
    ],
  );

  const effectiveEnvironmentValue = useMemo(
    () => resolveEffectiveEnvironmentValue(environmentSelectionValue),
    [environmentSelectionValue, resolveEffectiveEnvironmentValue],
  );

  const parsedEnvironment = useMemo(
    () => parseEnvironmentValue(effectiveEnvironmentValue),
    [effectiveEnvironmentValue],
  );

  const providerSelection = useMemo(
    () => resolveProviderSelection(effectiveEnvironmentValue),
    [effectiveEnvironmentValue, resolveProviderSelection],
  );

  const selectedEnvironmentProvider = providerSelection?.provider;

  const inputEnvironmentProvider =
    selectedEnvironmentProvider?.environmentProviderId
      ? environmentProviders?.find(
          (provider) =>
            provider.id === selectedEnvironmentProvider.environmentProviderId,
        )
      : selectedEnvironmentProvider;

  const providerMachine = providerSelection?.machine ?? null;

  const providerMachineChoice = providerSelection?.machineChoice ?? "explicit";

  const providerHostId =
    providerMachine?.type === "existing" ? providerMachine.hostId : null;

  const awaitingClone =
    providerMachine?.type === "existing" &&
    providerMachine.clonePath !== undefined &&
    knownHostIds.has(providerMachine.hostId) &&
    (selectedEnvironmentProvider?.requires.projectCheckout ||
      selectedEnvironmentProvider?.requires.gitCheckout) &&
    projectEnvironmentProviders?.find(
      (provider) => provider.id === selectedEnvironmentProvider.id,
    )?.machineAvailability[providerMachine.hostId]?.status !== "unavailable" &&
    !findLocalPathProjectSourceForHost(projectSources, providerMachine.hostId);

  const checkoutHost = awaitingClone
    ? availableHosts.find((host) => host.id === providerHostId)
    : undefined;

  const checkoutPath =
    providerMachine?.type === "existing"
      ? providerMachine.clonePath
      : undefined;

  const selectedProviderMachineUnavailable =
    !awaitingClone &&
    providerHostId !== null &&
    !isProviderAvailableOnHost(providerHostId, selectedEnvironmentProvider?.id);

  const handleSelectProvider = useCallback(
    (provider: SystemEnvironmentProvider, hostId: string | null) => {
      changeEnvironment(
        encodeProviderValue(provider.id),
        hostId === null ? null : { type: "existing", hostId },
      );
    },
    [changeEnvironment],
  );

  const selectHostForNewEnvironment = useCallback(
    (hostId: string) => {
      if (!knownHostIds.has(hostId)) return;

      const currentProviderId =
        parsedEnvironment?.type === "provider"
          ? parsedEnvironment.environmentProviderId
          : null;

      const provider = resolveNewThreadHostEnvironmentProvider({
        currentProviderId,
        providers: environmentProvidersByHostId.get(hostId) ?? [],
      });

      if (provider === null) return;
      changeEnvironment(encodeProviderValue(provider.id), hostId);
    },
    [
      changeEnvironment,
      environmentProvidersByHostId,
      knownHostIds,
      parsedEnvironment,
    ],
  );

  const selectedMachineProvider =
    providerMachine?.type === "new"
      ? machineProviders?.find(
          (provider) => provider.id === providerMachine.machineProviderId,
        )
      : undefined;

  const configurationMachineProvider =
    selectedMachineProvider ??
    (selectedEnvironmentProvider?.machineProviderId === null ||
    selectedEnvironmentProvider?.machineProviderId === undefined
      ? undefined
      : machineProviders?.find(
          (provider) =>
            provider.id === selectedEnvironmentProvider.machineProviderId,
        ));

  const configurationPlugin =
    configurationMachineProvider === undefined
      ? undefined
      : pluginList.data?.plugins.find(
          (plugin) => plugin.id === configurationMachineProvider.pluginId,
        );

  const setupRequiredProvider =
    configurationPlugin?.status === "needs-configuration" &&
    configurationMachineProvider !== undefined
      ? configurationMachineProvider
      : null;

  const projectCheckoutMissing =
    !awaitingClone &&
    !isProjectless &&
    providerHostId !== null &&
    (selectedEnvironmentProvider?.requires.projectCheckout ||
      selectedEnvironmentProvider?.requires.gitCheckout) &&
    findLocalPathProjectSourceForHost(projectSources, providerHostId) ===
      undefined;

  const environmentSetupRequiredReason = projectCheckoutMissing
    ? `Set up ${currentProject?.name ?? "this project"} on ${availableHosts.find((host) => host.id === providerHostId)?.name ?? "the selected machine"}.`
    : setupRequiredProvider === null
      ? null
      : (configurationPlugin?.statusDetail ??
        `${setupRequiredProvider.displayName} needs setting up.`);

  const serverAccess = systemConfigQuery.data?.serverAccess;

  const machineServerAccessReason =
    selectedEnvironmentProvider?.machineProviderId == null
      ? null
      : machineServerAccessBlockedReason(serverAccess);

  const environmentProviderInputsScopeKey = providerInputsScopeKey(
    projectId,
    effectiveEnvironmentValue,
    providerHostId,
  );

  const handleProviderInputsChange = useCallback(
    (next: PluginEnvironmentProviderInputsChange) => {
      if (next.status === "blocked") {
        setProviderInputsBlocked((current) => {
          if (
            current?.scopeKey === environmentProviderInputsScopeKey &&
            current.reason === next.reason
          ) {
            return current;
          }

          return {
            scopeKey: environmentProviderInputsScopeKey,
            reason: next.reason,
          };
        });

        return;
      }

      setProviderInputsBlocked(null);
      setProviderInputsOverride((current) => {
        if (
          current?.scopeKey === environmentProviderInputsScopeKey &&
          JSON.stringify(current.value) === JSON.stringify(next.value)
        ) {
          return current;
        }

        return {
          scopeKey: environmentProviderInputsScopeKey,
          value: next.value,
        };
      });
    },
    [environmentProviderInputsScopeKey],
  );

  const activeProviderInputsOverride =
    environmentProviderInputsOverride !== null &&
    environmentProviderInputsOverride.scopeKey ===
      environmentProviderInputsScopeKey
      ? environmentProviderInputsOverride
      : null;

  const activeProviderInputsBlocked =
    environmentProviderInputsBlocked?.scopeKey ===
    environmentProviderInputsScopeKey
      ? environmentProviderInputsBlocked
      : null;

  const providerTakesInputs =
    inputEnvironmentProvider !== undefined &&
    inputEnvironmentProvider.inputs !== null;

  useEffect(() => {
    if (providerTakesInputs) {
      activatePluginDeferredSurface("environment-inputs");
    }
  }, [providerTakesInputs]);

  const pluginSlots = usePluginSlots();
  const environmentProviderInputsSlots = pluginSlots.environmentProviderInputs;

  const inputsControlProviderIds = useMemo(() => {
    const pluginIdByProviderId = new Map(
      (environmentProviders ?? []).map((provider) => [
        provider.id,
        provider.pluginId,
      ]),
    );

    const ids = new Set(
      environmentProviderInputsSlots
        .filter(
          (slot) =>
            pluginIdByProviderId.get(slot.environmentProviderId) ===
            slot.pluginId,
        )
        .map((slot) => slot.environmentProviderId),
    );

    for (const provider of environmentProviders ?? []) {
      if (
        provider.environmentProviderId &&
        ids.has(provider.environmentProviderId)
      )
        ids.add(provider.id);
    }

    return ids;
  }, [environmentProviderInputsSlots, environmentProviders]);

  const handleSelectHost = useCallback(
    (hostId: string) => {
      const provider = resolveHostEnvironmentProvider({
        currentProvider: selectedEnvironmentProvider ?? null,
        providers: environmentProvidersByHostId.get(hostId) ?? [],
        inputsControlProviderIds,
      });

      if (provider === null) return;
      changeEnvironment(encodeProviderValue(provider.id), {
        type: "existing",
        hostId,
      });
    },
    [
      changeEnvironment,
      environmentProvidersByHostId,
      inputsControlProviderIds,
      selectedEnvironmentProvider,
    ],
  );

  const environmentProviderInputsRegistration = useMemo(() => {
    if (
      inputEnvironmentProvider === undefined ||
      inputEnvironmentProvider.inputs === null
    ) {
      return undefined;
    }

    return environmentProviderInputsSlots.find(
      (slot) =>
        slot.environmentProviderId === inputEnvironmentProvider.id &&
        slot.pluginId === inputEnvironmentProvider.pluginId,
    );
  }, [environmentProviderInputsSlots, inputEnvironmentProvider]);

  const controlRequiredForSelectedProvider =
    inputEnvironmentProvider !== undefined &&
    providerInputsControlRequired(inputEnvironmentProvider);

  const submissionProviderInputs = useMemo((): JsonValue | null => {
    if (!providerTakesInputs) return null;

    if (activeProviderInputsOverride !== null) {
      return activeProviderInputsOverride.value;
    }

    const seededInputs =
      !seedOverridden &&
      environmentSeed !== null &&
      effectiveEnvironmentValue === environmentSeed.selectionValue
        ? environmentSeed.providerInputs
        : null;

    if (seededInputs !== null) return seededInputs;

    const defaultInputs =
      inputEnvironmentProvider === undefined
        ? undefined
        : CORE_WORKSPACE_DEFAULT_INPUTS.get(inputEnvironmentProvider.id);

    if (defaultInputs !== undefined) return defaultInputs;

    return environmentProviderInputsRegistration === undefined &&
      !controlRequiredForSelectedProvider
      ? {}
      : null;
  }, [
    activeProviderInputsOverride,
    controlRequiredForSelectedProvider,
    seedOverridden,
    effectiveEnvironmentValue,
    environmentSeed,
    environmentProviderInputsRegistration,
    inputEnvironmentProvider,
    providerTakesInputs,
  ]);

  const environmentInputsPending =
    providerTakesInputs &&
    environmentProviderInputsRegistration !== undefined &&
    activeProviderInputsBlocked === null &&
    submissionProviderInputs === null;

  const environmentProviderInputsBlocker =
    inputEnvironmentProvider === undefined || !providerTakesInputs
      ? null
      : activeProviderInputsBlocked !== null
        ? activeProviderInputsBlocked.reason
        : environmentProviderInputsRegistration === undefined &&
            controlRequiredForSelectedProvider
          ? `${inputEnvironmentProvider.displayName} needs its plugin's control`
          : submissionProviderInputs === null
            ? `Configure ${inputEnvironmentProvider.displayName}`
            : null;

  const environmentProviderInputsSlot = useMemo(() => {
    if (environmentProviderInputsRegistration === undefined) return null;
    const InputsComponent = environmentProviderInputsRegistration.component;

    return (
      <PluginSlotMount
        pluginId={environmentProviderInputsRegistration.pluginId}
        slotKind="environmentProviderInputs"
        slotId={environmentProviderInputsRegistration.environmentProviderId}
      >
        <InputsComponent
          projectId={isProjectless ? null : projectId}
          target={
            providerHostId === null
              ? { kind: "new-host" }
              : { kind: "existing-host", hostId: providerHostId }
          }
          value={submissionProviderInputs}
          onChange={handleProviderInputsChange}
        />
      </PluginSlotMount>
    );
  }, [
    handleProviderInputsChange,
    isProjectless,
    projectId,
    providerHostId,
    submissionProviderInputs,
    environmentProviderInputsRegistration,
  ]);

  const compositionMachineProvider =
    selectedEnvironmentProvider?.machineProviderId === undefined ||
    selectedEnvironmentProvider.machineProviderId === null ||
    selectedEnvironmentProvider.machineInputs === undefined ||
    selectedEnvironmentProvider.machineAcceptsEmptyInputs === undefined ||
    selectedEnvironmentProvider.machineProviderPluginId === undefined
      ? null
      : {
          id: selectedEnvironmentProvider.machineProviderId,
          displayName: selectedEnvironmentProvider.displayName,
          pluginId: selectedEnvironmentProvider.machineProviderPluginId,
          inputs: selectedEnvironmentProvider.machineInputs,
          acceptsEmptyInputs:
            selectedEnvironmentProvider.machineAcceptsEmptyInputs,
        };

  const seededMachineInputs =
    !seedOverridden &&
    environmentSeed?.selectionValue === effectiveEnvironmentValue &&
    environmentSeed.providerMachine?.type === "new" &&
    environmentSeed.providerMachine.machineProviderId ===
      compositionMachineProvider?.id
      ? environmentSeed.providerMachine.inputs
      : undefined;

  const machineProviderInputs = useMachineProviderInputs({
    provider: compositionMachineProvider,
    initialValue: seededMachineInputs,
    instanceId: `new-thread-${projectId}`,
  });

  const compositionMachineProviderId = compositionMachineProvider?.id ?? null;

  const compositionMachineInputsSchema =
    compositionMachineProvider?.inputs ?? null;

  const selectedEnvironment = useMemo(
    () =>
      resolveRootComposeThreadEnvironment({
        environmentValue: effectiveEnvironmentValue,
        projectId,
        environmentProviders,
        providerMachine:
          compositionMachineProviderId !== null &&
          compositionMachineInputsSchema !== null
            ? {
                type: "new",
                machineProviderId: compositionMachineProviderId,
                inputs: machineProviderInputs.value,
              }
            : providerMachine,
        providerMachineChoice,
        providerInputs: submissionProviderInputs,
      }),
    [
      effectiveEnvironmentValue,
      environmentProviders,
      projectId,
      submissionProviderInputs,
      compositionMachineInputsSchema,
      compositionMachineProviderId,
      machineProviderInputs.value,
      providerMachineChoice,
      providerMachine,
    ],
  );

  const attachmentTargetHostId =
    parsedEnvironment?.type === "reuse"
      ? resolveReuseEnvironmentHostId(parsedEnvironment.environmentId)
      : selectedEnvironment?.type === "provider" &&
          selectedEnvironment.machine?.type === "existing"
        ? selectedEnvironment.machine.hostId
        : null;

  const machineRouting = useMemo<MachineRouting | undefined>(() => {
    if (
      selectedEnvironment?.type !== "provider" ||
      selectedEnvironment.machine?.type !== "existing" ||
      selectedEnvironment.machine.clonePath !== undefined ||
      selectedProviderMachineUnavailable ||
      (providerMachineChoice === "explicit" && pickedProviderMachine === null)
    )
      return undefined;

    const workspace = providerArgsAsWorkspace(selectedEnvironment);

    if (workspace === null) return undefined;

    const { hostId } = selectedEnvironment.machine;
    const host = availableHosts.find((candidate) => candidate.id === hostId);

    if (
      !host ||
      host.status !== "connected" ||
      host.lifecycle?.phase !== "active"
    )
      return undefined;

    if (
      !supportsAutomaticMachine(
        workspace,
        findLocalPathProjectSourceForHost(projectSources, hostId)?.path,
      )
    )
      return undefined;

    return {
      choice: providerMachineChoice,
      hostName: host.name,
      onChange(choice) {
        if (choice === providerMachineChoice) return;

        changeEnvironment(effectiveEnvironmentValue, hostId, undefined, choice);
      },
    };
  }, [
    availableHosts,
    changeEnvironment,
    effectiveEnvironmentValue,
    pickedProviderMachine,
    projectSources,
    providerMachineChoice,
    selectedEnvironment,
    selectedProviderMachineUnavailable,
  ]);

  const initialPromptDraft = useInitialPromptDraft(seed?.initialPrompt ?? null);
  const seedInitialPrompt = promptDraft.restoreIfEmpty;

  const focusPromptBox = useCallback(() => {
    setLocalPromptBoxFocusRequest((current) => (current ?? 0) + 1);
  }, []);

  useEffect(() => {
    if (!initialPromptDraft?.text) return;
    seedInitialPrompt(initialPromptDraft);
  }, [initialPromptDraft, seedInitialPrompt]);
  const [isCopyingAttachments, setIsCopyingAttachments] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const isCopyingAttachmentsRef = useRef(false);
  const isSubmittingRef = useRef(false);
  const clearEditorRef = useRef<(() => void) | null>(null);

  const addUploadedAttachment = useCallback(
    (attachment: PromptDraftAttachment) => {
      getPromptDraftAccessor(
        resolvePendingThreadDraftScope(draftStorage),
      ).addAttachment(withPendingImageAlias(attachment));
    },
    [draftStorage],
  );

  const {
    attachmentError,
    setAttachmentError,
    handleAttachFiles,
    isAttachingFiles: isUploading,
    pendingUploads,
    capturePendingUploads,
  } = useDraftAttachmentUploads({
    projectId,
    target: {
      key: promptDraft.storageKey,
      addAttachment: addUploadedAttachment,
    },
  });

  const changeProject = useCallback(
    async (nextProjectId: string | null): Promise<ProjectChangeOutcome> => {
      const nextValue = nextProjectId ?? PERSONAL_PROJECT_ID;

      if (nextValue === projectId) return "unchanged";

      if (
        isCopyingAttachmentsRef.current ||
        pendingUploads.length > 0 ||
        isSubmittingRef.current
      ) {
        return "refused";
      }

      const attachmentPaths = getProjectStoredPromptAttachmentPaths(
        promptDraft.getCurrent().attachments,
      );

      isCopyingAttachmentsRef.current = true;
      setIsCopyingAttachments(true);

      return runAsyncWithFinally(
        async () => {
          if (attachmentPaths.length > 0) {
            setAttachmentError(null);

            try {
              await sdk.projects.attachments.copy({
                projectId: nextValue,
                sourceProjectId: projectId,
                paths: attachmentPaths,
              });
            } catch (error) {
              setAttachmentError(
                getMutationErrorMessage({
                  error,
                  fallbackMessage:
                    "Attachments could not be moved to the selected project",
                }),
              );

              return "refused";
            }
          }

          snapshotDraftBeforeOptionChange();
          await onProjectChange(nextValue);

          return "changed";
        },
        () => {
          isCopyingAttachmentsRef.current = false;
          setIsCopyingAttachments(false);
        },
      );
    },
    [
      onProjectChange,
      projectId,
      promptDraft,
      snapshotDraftBeforeOptionChange,
      pendingUploads.length,
      setAttachmentError,
    ],
  );

  const handleProjectChange = useCallback(
    async (nextProjectId: string | null) => {
      await changeProject(nextProjectId);
    },
    [changeProject],
  );

  const reuseEnvironmentId =
    parsedEnvironment?.type === "reuse"
      ? parsedEnvironment.environmentId
      : null;

  const projectHostId =
    !providerRoutingReady || reuseEnvironmentId !== null
      ? null
      : (providerHostId ?? defaultHostId);

  const panelThreadId = resolvePanelThreadId(
    reuseEnvironmentId,
    reuseThreadOptions,
  );

  const defaultMentionLinkResolver = useCallback<PromptMentionLinkResolver>(
    (resource) => {
      if (resource.kind === "thread") {
        const targetProjectId = resource.projectId ?? projectId;

        return () =>
          navigate(
            getThreadRoutePath({
              projectId: targetProjectId,
              threadId: resource.threadId,
            }),
          );
      }

      if (resource.kind === "project") {
        return () => navigate(getProjectComposeRoutePath(resource.projectId));
      }

      return null;
    },
    [navigate, projectId],
  );

  const { typeaheadConfig, promptActions } = useComposerTypeahead({
    projectId,
    mentionsProjectId: isProjectless ? null : projectId,
    providerId: selectedProviderId,
    commandScope: "new-thread",
    environmentId: reuseEnvironmentId,
    hostId: projectHostId,
    threadStorageThreadId: panelThreadId ?? undefined,
    selectedProviderComposerActions,
    resolveMentionLink: defaultMentionLinkResolver,
  });

  const promptHistoryEnabled = usePromptHistoryEnabled();

  const { data: projectPromptHistory = [] } = useProjectPromptHistory(
    projectId,
    { enabled: promptHistoryEnabled && sidebarNavigationSettled },
  );

  const promptHistoryDrafts = useMemo(
    () => promptHistoryEntriesToDrafts(projectPromptHistory),
    [projectPromptHistory],
  );

  const promptInputEmpty = usePromptDraftInputEmpty(promptDraft);

  const pendingVoiceTranscriptions = useDraftVoiceTranscriptions(
    promptDraft.storageKey,
  );

  const hasActiveVoiceTranscription = pendingVoiceTranscriptions.some(
    (job) =>
      job.phase.kind === "capturing" || job.phase.kind === "transcribing",
  );

  const submitProgrammaticallyRef = useRef<
    (
      options: ExperimentalComposerSubmitOptions,
      pluginSubmission: NewThreadComposerSubmission["pluginSubmission"],
    ) => Promise<void>
  >(async () => {});

  const submitProgrammaticallyThroughRef = useCallback(
    (
      options: ExperimentalComposerSubmitOptions,
      pluginSubmission: NewThreadComposerSubmission["pluginSubmission"],
    ) => submitProgrammaticallyRef.current(options, pluginSubmission),
    [],
  );

  const seededExecutionInputSources = useMemo(
    (): CreateExecutionInputSources => ({
      ...(seed?.providerId !== undefined
        ? { providerId: "explicit" as const }
        : {}),
      ...(seed?.model !== undefined ? { model: "explicit" as const } : {}),
      ...(seed?.reasoningLevel !== undefined
        ? { reasoningLevel: "explicit" as const }
        : {}),
      ...(seed?.serviceTier !== undefined && supportsServiceTier && serviceTier
        ? { serviceTier: "explicit" as const }
        : {}),
      ...(seed?.permissionMode !== undefined
        ? { permissionMode: "explicit" as const }
        : {}),
    }),
    [
      seed?.model,
      seed?.permissionMode,
      seed?.providerId,
      seed?.reasoningLevel,
      seed?.serviceTier,
      serviceTier,
      supportsServiceTier,
    ],
  );

  const submissionEnvironment = selectedProviderMachineUnavailable
    ? null
    : (selectedEnvironment ??
      (selectionScope === "new-thread" ? seed?.environment : undefined) ??
      null);

  const submissionReadinessReason = resolveNewThreadSubmitDisabledReason({
    environmentProviderInputsBlocker:
      machineProviderInputs.blockedReason ?? environmentProviderInputsBlocker,
    environmentSetupRequiredReason:
      environmentSetupRequiredReason ?? machineServerAccessReason,
    isCopyingAttachments,
    isLoadingModels: isLoadingModels && selectedThreadModel.length === 0,
    isSubmitting: false,
    isUploading: false,
    modelLoadError,
    projectDefaultsStatus: projectDefaultsState.status,
    projectDefaultsUnavailable,
    promptInputEmpty: false,
    providerDisplayName: selectedProviderDisplayName,
    selectedProviderId,
    selectedThreadModel,
    submissionEnvironmentUnavailable: submissionEnvironment === null,
  });

  const submitDisabledReason =
    (isSubmitting ? "Starting thread..." : submissionReadinessReason) ??
    (promptInputEmpty &&
    pendingUploads.length === 0 &&
    !hasActiveVoiceTranscription
      ? "Enter a prompt or attach a file."
      : null);

  const submitDraft = useCallback(
    async (
      blockedReason: string | null,
      submitOptions: ExperimentalComposerSubmitOptions | null,
      pluginSubmission?: NewThreadComposerSubmission["pluginSubmission"],
      explicitDraft?: PromptDraftState,
      explicitUploads?: CapturedAttachmentUploads | null,
      sendReservation?: ComposerSendSlot,
      explicitPendingVoice?: CapturedVoiceTranscriptions | null,
    ) => {
      const submittedDraft = explicitDraft ?? promptDraft.getCurrent();
      const input = promptDraftToInput(submittedDraft);
      let heldWait: ExpectedPluginWait | undefined;
      let invalidHint: string | null = null;

      try {
        heldWait = expectedPluginWait(submitOptions, pluginSubmission);
      } catch (hintError) {
        invalidHint =
          hintError instanceof Error ? hintError.message : String(hintError);
      }

      const pendingVoice =
        explicitPendingVoice !== undefined
          ? explicitPendingVoice
          : explicitDraft === undefined
            ? capturePendingVoiceTranscriptions(promptDraft.storageKey)
            : null;

      const hasPendingUploads =
        explicitDraft === undefined
          ? pendingUploads.length > 0
          : (explicitUploads?.files.length ?? 0) > 0;

      if (
        blockedReason !== null ||
        invalidHint !== null ||
        submissionReadinessReason !== null ||
        (input.length === 0 && !hasPendingUploads && pendingVoice === null) ||
        (explicitDraft === undefined && isSubmittingRef.current) ||
        projectDefaultsUnavailable ||
        submissionEnvironment === null ||
        !selectedProviderId ||
        !selectedThreadModel
      ) {
        sendReservation?.cancel();
        pendingVoice?.restore();

        if (explicitDraft !== undefined) {
          explicitUploads?.restore();
          restoreFailedPromptDraft(
            resolvePendingThreadDraftScope(draftStorage),
            submittedDraft,
          );
        }

        throw new BlockedSubmissionError(
          blockedReason ??
            invalidHint ??
            submissionReadinessReason ??
            (input.length === 0
              ? "Type a message first."
              : "This composer is not ready to submit yet."),
        );
      }

      const sources: CreateExecutionInputSources = {
        providerId: "client-preference",
        model: "client-preference",
        reasoningLevel: "client-preference",
        ...executionInputSources,
        ...seededExecutionInputSources,
      };

      const uploads =
        explicitDraft === undefined
          ? capturePendingUploads()
          : (explicitUploads ?? null);

      await runComposerDraftSubmission({
        scope: draftStorage,
        draft: submittedDraft,
        uploads,
        pendingVoice,
        clearDraft:
          explicitDraft === undefined
            ? {
                kind: "match",
                clearIfCurrentMatches: promptDraft.clearIfCurrentMatches,
                clearEditor: () => {
                  clearEditorRef.current?.();
                },
                requireCleared: false,
              }
            : { kind: "none" },
        clearAttachmentError: () => setAttachmentError(null),
        restoreFailedDraft: (failedDraft) =>
          restoreFailedPromptDraft(
            failedDraftRestoreScope ??
              resolvePendingThreadDraftScope(draftStorage),
            failedDraft,
          ),
        shouldRestoreFailed: ({
          clearedDraft,
          uploads: submittedUploads,
          error,
        }) =>
          !(error instanceof VoiceTranscriptionFailedError) &&
          (clearedDraft ||
            explicitDraft !== undefined ||
            submittedUploads !== null),
        onPrepare: () => {
          if (explicitDraft === undefined) {
            isSubmittingRef.current = true;
          }

          return "continue";
        },
        onBeforeDispatch: () => {
          recordTelemetryEvent({
            name: "new_thread_submit",
            properties: { outcome: "started" },
          });
        },
        onDispatch: async (attachmentSubmission, { markStaged }) => {
          const request: NewThreadComposerSubmission = {
            projectId,
            providerId: selectedProviderId,
            model: selectedThreadModel,
            reasoningLevel,
            permissionMode,
            ...(supportsServiceTier && serviceTier ? { serviceTier } : {}),
            ...(Object.keys(sessionOptionSelections).length > 0
              ? { sessionOptions: sessionOptionSelections }
              : {}),
            executionInputSources: sources,
            environment: submissionEnvironment,
            input: attachmentSubmission.input,
            ...(sendReservation === undefined ? {} : { sendReservation }),
            ...(attachmentSubmission.pendingVoice === null
              ? {}
              : { pendingVoice: attachmentSubmission.pendingVoice }),
            ...(uploads === null ? {} : { capturedUploads: uploads }),
            ...(attachmentSubmission.prepareInput === undefined
              ? {}
              : { prepareInput: attachmentSubmission.prepareInput }),
            ...(attachmentSubmission.prepareWithVoice === undefined
              ? {}
              : { retryPrepareInput: attachmentSubmission.prepareWithVoice }),
            ...(submitOptions?.sendAt === undefined
              ? {}
              : { sendAt: submitOptions.sendAt }),
            ...(pluginSubmission === undefined ? {} : { pluginSubmission }),
            ...(heldWait === undefined ? {} : { expectedPluginWait: heldWait }),
          };

          const submission = runSyncWithFinally(
            () => {
              registerNewChatStagedCallback(request, markStaged);
              const nextSubmission = onSubmit(request);

              if (explicitDraft === undefined) clearReuseEnvironment();

              return nextSubmission;
            },
            () => {
              if (explicitDraft === undefined) {
                isSubmittingRef.current = false;
                setIsSubmitting(false);
              }
            },
          );

          try {
            await submission;

            if (
              pendingCheckout &&
              submissionEnvironment.type === "provider" &&
              submissionEnvironment.machine?.type === "existing" &&
              submissionEnvironment.machine.hostId ===
                pendingCheckout.machine.hostId &&
              submissionEnvironment.machine.clonePath ===
                pendingCheckout.machine.clonePath
            ) {
              setPendingCheckout((current) =>
                current === pendingCheckout ? null : current,
              );
            }
          } catch (error) {
            if (typeof error === "object" && error !== null) {
              callerHandledSubmissionErrors.add(error);
            }

            throw error;
          }
        },
        onComplete: () => {
          recordTelemetryEvent({
            name: "new_thread_submit",
            properties: { outcome: "accepted" },
          });
        },
        onError: () => {
          recordTelemetryEvent({
            name: "new_thread_submit",
            properties: { outcome: "failed" },
          });
        },
        rethrowError: true,
      });
    },
    [
      clearReuseEnvironment,
      capturePendingUploads,
      pendingUploads.length,
      draftStorage,
      failedDraftRestoreScope,
      executionInputSources,
      onSubmit,
      permissionMode,
      projectDefaultsUnavailable,
      projectId,
      promptDraft,
      reasoningLevel,
      seededExecutionInputSources,
      submissionReadinessReason,
      submissionEnvironment,
      pendingCheckout,
      setPendingCheckout,
      selectedProviderId,
      selectedThreadModel,
      serviceTier,
      sessionOptionSelections,
      setAttachmentError,
      supportsServiceTier,
    ],
  );

  const submitExplicitDraft = useCallback<
    NonNullable<PluginComposerHost["submitDraft"]>
  >(
    (draft, options, pluginSubmission, reservation, uploads) =>
      submitDraft(null, options, pluginSubmission, draft, uploads, reservation),
    [submitDraft],
  );

  const submitVoiceDraft = useCallback<
    NonNullable<PluginComposerHost["submitVoiceDraft"]>
  >(
    (draft, pendingVoice, reservation, uploads) =>
      submitDraft(
        null,
        null,
        undefined,
        draft,
        uploads,
        reservation,
        pendingVoice,
      ),
    [submitDraft],
  );

  const captureVoiceTranscriptions = useCallback(
    () => capturePendingVoiceTranscriptions(promptDraft.storageKey),
    [promptDraft.storageKey],
  );

  const handleSubmit = useCallback(
    async (blockedReason: string | null) => {
      try {
        await submitDraft(blockedReason, null);
      } catch (error) {
        if (
          error instanceof BlockedSubmissionError ||
          error instanceof VoiceTranscriptionCancelledError ||
          error instanceof VoiceTranscriptionFailedError ||
          (typeof error === "object" &&
            error !== null &&
            callerHandledSubmissionErrors.has(error))
        ) {
          return;
        }

        showMutationErrorToast({
          error,
          fallbackMessage: "Failed to send message.",
        });
      }
    },
    [submitDraft],
  );

  useEffect(() => {
    submitProgrammaticallyRef.current = async (
      submitOptions,
      pluginSubmission,
    ) => {
      await submitDraft(null, submitOptions, pluginSubmission);
    };
  }, [submitDraft]);

  const handleProviderChange = useDraftPreservingOptionChange(
    selectedProviderId,
    setSelectedProviderId,
    snapshotDraftBeforeOptionChange,
  );

  const handleModelChange = useDraftPreservingOptionChange(
    selectedModel,
    setSelectedModel,
    snapshotDraftBeforeOptionChange,
  );

  const handleReasoningChange = useDraftPreservingOptionChange(
    reasoningLevel,
    setReasoningLevel,
    snapshotDraftBeforeOptionChange,
  );

  const handlePermissionChange = useDraftPreservingOptionChange(
    permissionMode,
    setPermissionMode,
    snapshotDraftBeforeOptionChange,
  );

  const handleServiceTierChange = useDraftPreservingOptionChange(
    serviceTier,
    setServiceTier,
    snapshotDraftBeforeOptionChange,
  );

  const handleWorktreeChange = useCallback(
    (environmentId: string) => {
      changeEnvironment(encodeReuseValue(environmentId));
    },
    [changeEnvironment],
  );

  const handleSelectReuse = useCallback(() => {
    changeEnvironment(REUSE_VALUE_WITHOUT_ENVIRONMENT);
  }, [changeEnvironment]);

  const pickerLocksRef = useRef<NewThreadComposerLocks>({});

  const applyExecutionTuple = useCallback(
    (selection: ModelPickerSelection) => {
      const locks = pickerLocksRef.current;

      if (
        locks.execution ||
        (locks.provider && selection.providerId !== selectedProviderId)
      ) {
        return;
      }

      const changesServiceTier =
        selection.serviceTier !== undefined &&
        serviceTierSupportByProvider[selection.providerId] === true &&
        selection.serviceTier !== serviceTier;

      if (
        selection.providerId === selectedProviderId &&
        selection.model === selectedThreadModel &&
        selection.reasoningLevel === reasoningLevel &&
        !changesServiceTier
      ) {
        return;
      }

      snapshotDraftBeforeOptionChange();
      setProviderModelReasoning(selection);
    },
    [
      reasoningLevel,
      selectedProviderId,
      selectedThreadModel,
      serviceTier,
      serviceTierSupportByProvider,
      setProviderModelReasoning,
      snapshotDraftBeforeOptionChange,
    ],
  );

  const selectionState =
    useCommittedComposerState<NewThreadComposerSelectionState>((version) => ({
      version,
      isSettled:
        providerRoutingReady &&
        modelCatalogIsSettled &&
        !environmentInputsPending,
      requestedProjectId: requestedCandidate,
      projectId,
      selectedProviderId,
      selectedThreadModel,
      reasoningLevel,
      serviceTier,
      supportsServiceTier,
      permissionMode,
      submissionEnvironment,
      providerIds,
      changeProject,
      changeEnvironment,
      changeProvider: handleProviderChange,
      changeModel: handleModelChange,
      changeReasoning: handleReasoningChange,
      changeServiceTier: handleServiceTierChange,
      changeExecution: applyExecutionTuple,
      changePermissionMode: handlePermissionChange,
    }));

  const composerSelection = useMemo(
    () => ({
      projectId,
      ...(submissionEnvironment === null
        ? {}
        : { environment: submissionEnvironment }),
      ...readExecutionSelection({
        selectedProviderId,
        selectedThreadModel,
        reasoningLevel,
        serviceTier,
        supportsServiceTier,
        permissionMode,
      }),
    }),
    [
      permissionMode,
      projectId,
      reasoningLevel,
      selectedProviderId,
      selectedThreadModel,
      serviceTier,
      submissionEnvironment,
      supportsServiceTier,
    ],
  );

  const { getSelection, subscribeSelection } = useComposerHostSelection(
    promptDraft.storageKey,
    composerSelection,
  );

  const applySelection = useCallback(
    async (selection: ExperimentalComposerSelection, deadline: number) => {
      const { observer } = selectionState;
      let state = await observer.waitUntil(() => true, deadline);
      const locks = pickerLocksRef.current;
      let projectRefused = false;

      if (selection.projectId !== undefined && !locks.project) {
        const requestedProjectId = selection.projectId;
        const outcome = await state.changeProject(requestedProjectId);
        projectRefused = outcome === "refused";

        if (outcome === "changed") {
          state = await observer.waitUntil(
            (next) => next.requestedProjectId === requestedProjectId,
            deadline,
          );
        }
      }

      if (
        selection.environment !== undefined &&
        !locks.environment &&
        !projectRefused
      ) {
        const seed = newThreadEnvironmentArgsToSeed(selection.environment);

        if (seed !== null) {
          state.changeEnvironment(
            seed.selectionValue,
            seed.providerMachine,
            seed.appliedInputs,
            selection.environment.type === "host" &&
              supportsAutomaticMachine(selection.environment.workspace)
              ? selection.environment.machineChoice
              : undefined,
          );
          state = await waitForSettledComposerState(
            selectionState,
            deadline,
            false,
          );
        }
      }

      const applied = await applyComposerExecutionSelection(
        selectionState,
        state,
        deadline,
        selection,
        { locks },
      );

      return readNewThreadComposerSelection(applied);
    },
    [selectionState],
  );

  const setSelection = useQueuedComposerSelection(applySelection);

  const rankedProjectIds = useMemo(
    () =>
      rankLauncherProjects(
        sidebarNavigationQuery.data?.projects ?? [],
        Date.now(),
      ),
    [sidebarNavigationQuery.data],
  );

  const dockConfig = useMemo<NewChatDockConfig>(
    () => ({
      where: describeWhere(
        submissionEnvironment,
        isProjectless,
        reuseThreadOptions,
      ),
      defaultThreadMachineId,
      rankedProjectIds,
      select: setSelection,
    }),
    [
      defaultThreadMachineId,
      isProjectless,
      rankedProjectIds,
      reuseThreadOptions,
      setSelection,
      submissionEnvironment,
    ],
  );

  const pluginComposerHost = useMemo<PluginComposerHost>(
    () => ({
      scope: { kind: "new-thread", projectId },
      draftScope: draftStorage,
      textEffectKey: promptDraft.storageKey,
      getCurrent: promptDraft.getCurrent,
      subscribeDraft: promptDraft.subscribe,
      getSelection,
      subscribeSelection,
      setDraft: promptDraft.setDraft,
      focus: focusPromptBox,
      submit: submitProgrammaticallyThroughRef,
      submitDraft: submitExplicitDraft,
      submitVoiceDraft,
      captureAttachments: capturePendingUploads,
      captureVoiceTranscriptions,
      ...(draftStorage.kind === "thread" &&
      isPendingChatId(draftStorage.threadId)
        ? {
            reserveSubmission: () =>
              reservePendingChatSubmission(draftStorage.threadId),
          }
        : {}),
      setSelection,
    }),
    [
      focusPromptBox,
      draftStorage,
      getSelection,
      projectId,
      promptDraft.getCurrent,
      promptDraft.setDraft,
      promptDraft.storageKey,
      promptDraft.subscribe,
      setSelection,
      subscribeSelection,
      submitProgrammaticallyThroughRef,
      submitExplicitDraft,
      submitVoiceDraft,
      capturePendingUploads,
      captureVoiceTranscriptions,
    ],
  );

  const restoreHistoryDraft = useCallback(
    (draft: PromptDraftState) =>
      createCoreComposerActions(pluginComposerHost).restoreDraft(draft),
    [pluginComposerHost],
  );

  const buildProjectConfig = useCallback(
    (
      options: Pick<
        NewThreadComposerDockOptions,
        "allowNoProject" | "createProject" | "locks"
      >,
    ) => {
      const locks = options.locks ?? {};

      return {
        isError: sidebarNavigationQuery.isError && !projects,
        projects: projectOptions,
        value: options.allowNoProject && isProjectless ? null : projectId,
        onChange: handleProjectChange,
        allowNoProject: options.allowNoProject,
        createProject: options.createProject,
        isLoading: !sidebarNavigationSettled,
        disabled:
          locks.project || isUploading || isCopyingAttachments || isSubmitting,
        showChevronWhenDisabled: !locks.project,
      };
    },
    [
      handleProjectChange,
      isCopyingAttachments,
      isProjectless,
      isSubmitting,
      isUploading,
      projectId,
      projectOptions,
      projects,
      sidebarNavigationQuery.isError,
      sidebarNavigationSettled,
    ],
  );

  const buildEnvironmentConfig = useCallback(
    (
      options: Pick<
        NewThreadComposerDockOptions,
        "locks" | "onRequestMachineSetup"
      >,
    ) => {
      const locks = options.locks ?? {};

      return {
        value: effectiveEnvironmentValue,
        sources: projectSources,
        disabled: locks.environment,
        isLoading: environmentProviders === undefined,
        providers: environmentProviders ?? [],
        providersByHostId: environmentProvidersByHostId,
        selectedProviderHostId: providerHostId,
        machineRouting: locks.environment ? undefined : machineRouting,
        inputsControlProviderIds,
        onSelectProvider: handleSelectProvider,
        onSelectHost: handleSelectHost,
        onSelectReuse: handleSelectReuse,
        ...(!isProjectless && options.onRequestMachineSetup
          ? { onRequestMachineSetup: options.onRequestMachineSetup }
          : {}),
      };
    },
    [
      effectiveEnvironmentValue,
      environmentProviders,
      environmentProvidersByHostId,
      handleSelectHost,
      handleSelectProvider,
      handleSelectReuse,
      inputsControlProviderIds,
      isProjectless,
      machineRouting,
      projectSources,
      providerHostId,
    ],
  );

  const renderDock = useCallback(
    (options: NewThreadComposerDockOptions = {}) => {
      const locks = options.locks ?? {};

      return (
        <NewThreadDockPanel
          dock={dockConfig}
          project={buildProjectConfig(options)}
          environment={buildEnvironmentConfig(options)}
          worktree={{
            options: reuseThreadOptions,
            value: reuseEnvironmentId,
            onChange: handleWorktreeChange,
            disabled: locks.environment,
          }}
          environmentProviderInputsSlot={
            locks.environment ? null : environmentProviderInputsSlot
          }
          machineProviderInputsSlot={
            locks.environment ? null : machineProviderInputs.control
          }
          variant={options.variant}
        />
      );
    },
    [
      buildEnvironmentConfig,
      buildProjectConfig,
      dockConfig,
      environmentProviderInputsSlot,
      handleWorktreeChange,
      machineProviderInputs.control,
      reuseEnvironmentId,
      reuseThreadOptions,
    ],
  );

  const renderPromptBox = useCallback(
    (options: NewThreadComposerPromptOptions) => {
      const locks = options.locks ?? {};
      pickerLocksRef.current = locks;
      const disabledReason = options.blockedReason ?? submitDisabledReason;
      const project = buildProjectConfig(options);

      return (
        <LiveDraftNewThreadPromptBox
          promptDraft={promptDraft}
          id={options.id}
          promptBoxRef={options.promptBoxRef}
          clearEditorRef={clearEditorRef}
          focusRequest={promptBoxFocusRequest}
          focusOnTouch={options.focusOnTouch}
          onChange={promptDraft.setTextAndMentions}
          onSubmit={() => void handleSubmit(options.blockedReason ?? null)}
          isSubmitting={isSubmitting}
          disabled={disabledReason !== null}
          disabledReason={disabledReason ?? undefined}
          placeholder={options.placeholder}
          mentionMenuPlacement={options.mentionMenuPlacement}
          autoFocus={options.autoFocus}
          pluginComposerHost={options.pluginComposerHost ?? pluginComposerHost}
          textEffects={options.textEffects ?? textEffects}
          history={{
            entries: promptHistoryDrafts,
            onSelectEntry: restoreHistoryDraft,
            resetKey: projectId,
          }}
          typeahead={{
            ...typeaheadConfig,
            mention: options.resolveMentionLink
              ? {
                  ...typeaheadConfig.mention,
                  resolveLink: options.resolveMentionLink,
                }
              : typeaheadConfig.mention,
            projectPicker:
              selectionScope === "new-thread" ? project : undefined,
          }}
          attachments={{
            pendingUploads,
            projectId,
            targetHostId: attachmentTargetHostId,
            onAttachFiles: handleAttachFiles,
            onUpdate: promptDraft.updateAttachments,
            isAttaching: isUploading || isCopyingAttachments,
            error: attachmentError,
          }}
          promptActions={promptActions}
          modeConfig={{
            environment: buildEnvironmentConfig(options),
            worktree: {
              options: reuseThreadOptions,
              value: reuseEnvironmentId,
              onChange: handleWorktreeChange,
              disabled: locks.environment,
            },
            permission: {
              value: permissionMode,
              options: permissionModeOptions,
              onChange: handlePermissionChange,
              supported: supportsPermissionModeSelection && !locks.execution,
            },
            sessionOptionsControl:
              placedSessionOptions.footer.length === 0 ||
              locks.execution ? null : (
                <SessionOptionsMenu
                  options={placedSessionOptions.footer}
                  choices={NO_SESSION_OPTION_CHOICES}
                  onChange={setSessionOption}
                />
              ),
            environmentProviderInputsSlot: locks.environment
              ? null
              : environmentProviderInputsSlot,
            machineProviderInputsSlot: locks.environment
              ? null
              : machineProviderInputs.control,
            banner:
              options.banner ??
              (checkoutHost && checkoutPath && options.onRequestMachineSetup ? (
                <ProviderRequirementBanner
                  title={`Waiting for a checkout on ${checkoutHost.name}`}
                  description={
                    <span className="wrap-anywhere">{checkoutPath}</span>
                  }
                  action={
                    <Button
                      type="button"
                      size="xs"
                      onClick={() =>
                        options.onRequestMachineSetup?.(
                          checkoutHost,
                          checkoutPath,
                        )
                      }
                    >
                      Check folder
                    </Button>
                  }
                />
              ) : machineServerAccessReason !== null ? (
                <ProviderRequirementBanner
                  title={MACHINE_SERVER_ACCESS_TITLE}
                  description={machineServerAccessReason}
                  action={
                    <Button
                      type="button"
                      size="xs"
                      onClick={() => navigate(getSettingsRoutePath("machines"))}
                    >
                      Set up machine access
                    </Button>
                  }
                />
              ) : setupRequiredProvider === null ? null : (
                <ProviderRequirementBanner
                  title={`${setupRequiredProvider.displayName} needs configuration`}
                  description={environmentSetupRequiredReason}
                  action={
                    <Button
                      type="button"
                      size="xs"
                      onClick={() =>
                        navigate(
                          getPluginConfigurationRoutePath({
                            pluginId: setupRequiredProvider.pluginId,
                          }),
                        )
                      }
                    >
                      Configure {setupRequiredProvider.displayName}
                    </Button>
                  }
                />
              )),
            header: options.header,
          }}
          project={project}
          dock={options.selectionLayout === "dock" ? dockConfig : undefined}
          dockPlacement={options.dockPlacement}
          execution={buildExecutionControlsProps({
            disabled: locks.execution,
            providerRouting: executionOptionsRouting,
            providers: executionProviders,
            modelCatalogIsVerified,
            catalogModelOptions,
            onApplySelection: applyExecutionTuple,
            favoriteChips: !locks.provider && !locks.execution,
            selects: MODEL_PICKER_SELECTS[selectionScope],
            providerOptions,
            selectedProviderId,
            onProviderChange: locks.provider ? undefined : handleProviderChange,
            hasMultipleProviders,
            sessionOptionSelectionsForProvider,
            activeModel,
            selectedModel,
            modelOptions,
            moreModelOptions,
            isLoadingModels,
            modelLoadFailed,
            modelLoadError,
            modelNotice,
            onModelChange: handleModelChange,
            serviceTier,
            onServiceTierChange: handleServiceTierChange,
            supportsServiceTier,
            serviceTierOptions,
            reasoningLevel,
            reasoningOptions,
            isLoadingReasoning,
            onReasoningChange: handleReasoningChange,
            agentOptions:
              pickerSessionOptionSections.length === 0
                ? null
                : {
                    sections: pickerSessionOptionSections,
                    onChange: setSessionOption,
                  },
          })}
        />
      );
    },
    [
      activeModel,
      applyExecutionTuple,
      attachmentError,
      attachmentTargetHostId,
      buildEnvironmentConfig,
      buildProjectConfig,
      catalogModelOptions,
      executionOptionsRouting,
      executionProviders,
      handleAttachFiles,
      handleModelChange,
      handlePermissionChange,
      handleProviderChange,
      handleReasoningChange,
      handleServiceTierChange,
      handleSubmit,
      handleWorktreeChange,
      hasMultipleProviders,
      isCopyingAttachments,
      isLoadingModels,
      isSubmitting,
      isUploading,
      dockConfig,
      pendingUploads,
      modelCatalogIsVerified,
      modelLoadError,
      modelNotice,
      modelLoadFailed,
      modelOptions,
      moreModelOptions,
      permissionMode,
      permissionModeOptions,
      projectId,
      promptActions,
      promptBoxFocusRequest,
      promptDraft,
      promptHistoryDrafts,
      restoreHistoryDraft,
      pluginComposerHost,
      providerOptions,
      reasoningLevel,
      reasoningOptions,
      isLoadingReasoning,
      reuseEnvironmentId,
      reuseThreadOptions,
      selectedModel,
      selectedProviderId,
      selectionScope,
      serviceTier,
      sessionOptionSelectionsForProvider,
      supportsPermissionModeSelection,
      supportsServiceTier,
      submitDisabledReason,
      machineServerAccessReason,
      checkoutHost,
      checkoutPath,
      setupRequiredProvider,
      environmentSetupRequiredReason,
      navigate,
      environmentProviderInputsSlot,
      machineProviderInputs.control,
      textEffects,
      serviceTierOptions,
      pickerSessionOptionSections,
      placedSessionOptions.footer,
      setSessionOption,
      typeaheadConfig,
    ],
  );

  return (
    <NewThreadComposerStateRenderer
      render={children}
      state={{
        projectId,
        selectProject: handleProjectChange,
        isProjectless,
        projects,
        sidebarNavigationError: sidebarNavigationQuery.error,
        currentProject,
        projectSources,
        connectedHostIds,
        primaryHostId,
        parsedEnvironment,
        projectHostId,
        panelThreadId,
        selectedProviderId,
        promptDraft,
        focusPromptBox,
        pluginComposerHost,
        textEffects,
        seedEnvironmentSelectionValue: setCreationEnvironmentSelectionValue,
        hostSelectionReady: providerRoutingReady,
        selectHostForNewEnvironment,
        setEnvironmentSelectionValue: changeEnvironment,
        setProviderModelReasoning,
        setPermissionMode,
        setServiceTier,
        renderPromptBox,
        renderDock,
      }}
    />
  );
}
