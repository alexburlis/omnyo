import { ComposerControl } from "./ComposerToolbar";
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import type { Host, ProjectSource, PromptTextMention } from "@omnyo/domain";
import type {
  SystemEnvironmentProvider,
  SystemMachineProvider,
} from "@omnyo/server-contract";
import type { ComposerTextEffectSource } from "@/lib/composer-text-effects";
import { ComposerBannersSlot } from "@/components/plugin/PluginComposerBanners";
import { ComposerBannerStack } from "./ComposerBannerStack";
import { DOCKED_PROMPT_SURFACE } from "./prompt-box-surface";
import {
  NewChatDock,
  NewChatDockPanel,
  type NewChatDockPlacement,
  type NewChatDockVariant,
} from "@/components/promptbox/dock/NewChatDock";
import type { NewChatDockConfig } from "@/components/promptbox/dock/new-chat-where";
import { ProjectIcon } from "@/components/sidebar/ProjectFace";
import { PERSONAL_PROJECT_ID } from "@omnyo/domain";
import {
  type PluginComposerHost,
  usePluginComposerStaticViewModel,
  usePluginComposerViewModel,
} from "@/components/plugin/plugin-composer-host";
import type {
  PromptDraftController,
  PromptDraftStructuralSnapshot,
} from "@/hooks/usePromptDraftStorage";
import {
  ComposerExtensionHost,
  useComposerExtensionController,
} from "@/components/plugin/ComposerExtensionHost";
import {
  ExecutionControls,
  type ExecutionControlsProps,
  type ExecutionPermissionConfig,
} from "@/components/promptbox/ExecutionControls";
import {
  DEFAULT_COMPOSER_SCOPE,
  PromptBoxInternal,
  type AttachmentsConfig,
  type HistoryConfig,
  type MentionMenuPlacement,
  type PromptBoxAction,
  type PromptBoxHandle,
  type TypeaheadConfig,
} from "@/components/promptbox/PromptBoxInternal";
import { usePromptModePermissionDisplay } from "@/components/promptbox/usePromptModePermissionDisplay";
import { usePromptVoice } from "@/components/promptbox/usePromptVoice";
import {
  EnvironmentPickerUI,
  type EnvironmentPickerMachines,
  type EnvironmentPickerUIProps,
} from "@/components/pickers/EnvironmentPicker";
import { MachinePickerUI } from "@/components/pickers/MachinePicker";
import { parseEnvironmentValue } from "@/components/pickers/environment-picker-value";
import { PermissionModePicker } from "@/components/pickers/PermissionModePicker";
import {
  ProjectSelector,
  type ProjectSelectorCreateProjectConfig,
  type ProjectSelectorOption,
} from "@/components/pickers/ProjectSelector";
import {
  ReuseEnvironmentPicker,
  type ReuseThreadOption,
} from "@/components/pickers/ReuseEnvironmentPicker";
import {
  selectHosts,
  selectPrimaryHost,
  useHosts,
} from "@/hooks/queries/host-queries";
import { useSystemConfig } from "@/hooks/queries/system-queries";
import { useSystemMachineProviders } from "@/hooks/queries/machine-provider-queries";
import { useHostDaemon } from "@/hooks/useHostDaemon";

export interface NewThreadEnvironmentConfig {
  value: string;
  sources: readonly ProjectSource[];
  host: EnvironmentPickerUIProps["host"];
  isLocal: EnvironmentPickerUIProps["isLocal"];
  machines?: EnvironmentPickerMachines | null;
  onRequestMachineSetup?: (host: Host) => void;
  disabled?: boolean;
  isLoading?: boolean;
  providers?: readonly SystemEnvironmentProvider[];
  providersByHostId?: EnvironmentPickerUIProps["providersByHostId"];
  machineProviders?: readonly SystemMachineProvider[];
  selectedProviderHostId?: string | null;
  machineRouting?: EnvironmentPickerUIProps["machineRouting"];
  inputsControlProviderIds?: ReadonlySet<string>;
  onSelectProvider?: EnvironmentPickerUIProps["onSelectProvider"];
  onSelectHost?: EnvironmentPickerUIProps["onSelectHost"];
  onSelectReuse?: EnvironmentPickerUIProps["onSelectReuse"];
}

export interface NewThreadWorktreeConfig {
  options: readonly ReuseThreadOption[];
  value: string | null;
  onChange: (environmentId: string) => void;
  disabled?: boolean;
}

export interface NewThreadProjectConfig {
  projects: readonly ProjectSelectorOption[];
  value: string | null;
  onChange: (projectId: string | null) => void | Promise<void>;
  allowNoProject?: boolean;
  createProject?: ProjectSelectorCreateProjectConfig;
  disabled?: boolean;
  isLoading?: boolean;
  showChevronWhenDisabled?: boolean;
}

export interface NewThreadModeConfig {
  environment: NewThreadEnvironmentConfig;
  worktree: NewThreadWorktreeConfig;
  permission: ExecutionPermissionConfig;
  sessionOptionsControl?: ReactNode;
  environmentProviderInputsSlot?: ReactNode;
  machineProviderInputsSlot?: ReactNode;
  banner?: ReactNode;
  header?: ReactNode;
}

interface NewThreadPromptBoxUIProps {
  id?: string;

  value: string;
  mentionRanges: readonly PromptTextMention[];
  onChange: (value: string, mentionRanges: PromptTextMention[]) => void;
  draftController?: PromptDraftController;
  draftStructure?: PromptDraftStructuralSnapshot;
  onSubmit: () => void;
  focusRequest?: string;
  focusOnTouch?: boolean;
  isSubmitting: boolean;
  disabled: boolean;
  disabledReason?: string;
  autoFocus?: boolean;
  pluginComposerHost?: PluginComposerHost | null;
  textEffects?: readonly ComposerTextEffectSource[];
  placeholder?: string;

  history: HistoryConfig;
  typeahead: TypeaheadConfig;
  attachments: AttachmentsConfig;
  promptActions?: readonly PromptBoxAction[];
  mentionMenuPlacement: MentionMenuPlacement;

  modeConfig: NewThreadModeConfig;

  project?: NewThreadProjectConfig;
  execution: ExecutionControlsProps;
  dock?: NewChatDockConfig;
  dockPlacement?: NewChatDockPlacement;
  promptBoxRef?: RefObject<PromptBoxHandle | null>;
  clearEditorRef?: { current: (() => void) | null };
}

function getNewThreadPromptPlaceholder(isProjectless: boolean): string {
  return isProjectless ? "Ask anything" : "Start a conversation";
}

export const NewThreadPromptBoxUI = memo(function NewThreadPromptBoxUI({
  id,
  value,
  mentionRanges,
  onChange,
  draftController,
  draftStructure,
  onSubmit,
  focusRequest,
  focusOnTouch,
  isSubmitting,
  disabled,
  disabledReason,
  autoFocus,
  pluginComposerHost,
  textEffects,
  placeholder: placeholderOverride,
  history,
  typeahead,
  attachments,
  promptActions,
  mentionMenuPlacement,
  modeConfig,
  project,
  execution,
  dock,
  dockPlacement,
  promptBoxRef: externalPromptBoxRef,
  clearEditorRef,
}: NewThreadPromptBoxUIProps) {
  const localPromptBoxRef = useRef<PromptBoxHandle>(null);
  const promptBoxRef = externalPromptBoxRef ?? localPromptBoxRef;

  useEffect(() => {
    if (!clearEditorRef) return;

    clearEditorRef.current = () => {
      promptBoxRef.current?.clearEditor();
    };

    return () => {
      clearEditorRef.current = null;
    };
  }, [clearEditorRef, promptBoxRef]);

  useEffect(() => {
    if (focusRequest === undefined) return;
    promptBoxRef.current?.focusEnd({ allowTouch: focusOnTouch });
  }, [focusRequest, focusOnTouch, promptBoxRef]);

  const focusDefault = useCallback(() => {
    promptBoxRef.current?.focusEnd();

    return promptBoxRef.current !== null;
  }, [promptBoxRef]);

  const voice = usePromptVoice(promptBoxRef, pluginComposerHost ?? undefined);
  const attachmentCount = attachments.items?.length ?? 0;

  const composerStaticView = usePluginComposerStaticViewModel({
    scope: pluginComposerHost?.scope ?? DEFAULT_COMPOSER_SCOPE,
    layout: "expanded",
    isRunning: false,
    isSubmitting,
  });

  const composerView = usePluginComposerViewModel({
    scope: pluginComposerHost?.scope ?? DEFAULT_COMPOSER_SCOPE,
    layout: "expanded",
    text: value,
    attachmentCount,
    isRunning: false,
    isSubmitting,
  });

  const controller = useComposerExtensionController(
    draftController !== undefined
      ? {
          host: pluginComposerHost ?? null,
          staticView: composerStaticView,
          focusDefault,
        }
      : {
          host: pluginComposerHost ?? null,
          view: composerView,
          focusDefault,
        },
  );

  return (
    <ComposerExtensionHost
      controller={controller}
      defaultRenderer={
        <DefaultNewThreadComposer
          id={id}
          value={value}
          mentionRanges={mentionRanges}
          onChange={onChange}
          draftController={draftController}
          draftStructure={draftStructure}
          onSubmit={onSubmit}
          promptBoxRef={promptBoxRef}
          isSubmitting={isSubmitting}
          disabled={disabled}
          disabledReason={disabledReason}
          autoFocus={autoFocus}
          textEffects={textEffects}
          placeholder={placeholderOverride}
          history={history}
          typeahead={typeahead}
          attachments={attachments}
          promptActions={promptActions}
          mentionMenuPlacement={mentionMenuPlacement}
          modeConfig={modeConfig}
          project={project}
          execution={execution}
          dock={dock}
          dockPlacement={dockPlacement}
          voice={voice}
          onFocusCommand={controller.focus}
        />
      }
    />
  );
});

interface DefaultNewThreadComposerProps extends Omit<
  NewThreadPromptBoxUIProps,
  "pluginComposerHost"
> {
  promptBoxRef: RefObject<PromptBoxHandle | null>;
  voice: ReturnType<typeof usePromptVoice>;
  onFocusCommand: () => void;
}

const DefaultNewThreadComposer = memo(function DefaultNewThreadComposer({
  id,
  value,
  mentionRanges,
  onChange,
  draftController,
  draftStructure,
  onSubmit,
  promptBoxRef,
  isSubmitting,
  disabled,
  disabledReason,
  autoFocus,
  textEffects,
  placeholder: placeholderOverride,
  history,
  typeahead,
  attachments,
  promptActions,
  mentionMenuPlacement,
  modeConfig,
  project,
  execution,
  dock,
  dockPlacement = "below",
  voice,
  onFocusCommand,
}: DefaultNewThreadComposerProps) {
  const isProjectlessPrompt = project?.value === null;
  const docked = dock !== undefined && project !== undefined;

  const placeholder =
    placeholderOverride ?? getNewThreadPromptPlaceholder(isProjectlessPrompt);

  const { permissionDisplayOverride, permissionPickerDisabledByPlanMode } =
    usePromptModePermissionDisplay({
      execution,
      value,
      mentionRanges,
      hasPlanCommandMention: draftStructure?.hasPlanCommandMention,
      activePromptMode: null,
    });

  const submitTitle = isSubmitting
    ? "Submitting..."
    : execution.model.isLoading
      ? "Loading models..."
      : "Submit (Enter)";

  const approvals =
    modeConfig.permission.supported &&
    modeConfig.permission.value !== undefined &&
    !permissionPickerDisabledByPlanMode
      ? {
          value: modeConfig.permission.value,
          options: modeConfig.permission.options,
          onChange: modeConfig.permission.onChange,
        }
      : null;

  const permissionControls = (
    <div className="flex shrink-0 items-center gap-2">
      {modeConfig.sessionOptionsControl}
      <PermissionModePicker
        value={modeConfig.permission.value}
        options={modeConfig.permission.options}
        onChange={modeConfig.permission.onChange}
        supported={modeConfig.permission.supported}
        disabled={permissionPickerDisabledByPlanMode}
        showChevronWhenDisabled={permissionPickerDisabledByPlanMode}
        displayOverride={permissionDisplayOverride}
      />
    </div>
  );

  const promptBox = (
    <PromptBoxInternal
      id={id}
      promptBoxRef={promptBoxRef}
      value={value}
      mentionRanges={mentionRanges}
      onChange={onChange}
      draftController={draftController}
      draftStructure={draftStructure}
      onSubmit={onSubmit}
      textEffects={textEffects}
      history={history}
      typeahead={typeahead}
      mentionMenuPlacement={mentionMenuPlacement}
      attachments={{ ...attachments, acceptWhileUploading: true }}
      promptActions={promptActions}
      voice={voice}
      submission={{
        isSubmitting,
        disabled,
        disabledReason,
        title: submitTitle,
      }}
      autoFocus={autoFocus}
      onFocusCommand={onFocusCommand}
      editorLayout="root-compose"
      surface={
        docked && dockPlacement !== "external"
          ? DOCKED_PROMPT_SURFACE
          : "raised"
      }
      placeholder={placeholder}
      header={modeConfig.header}
      leading={
        docked ? (
          <ProjectIcon
            projectId={project?.value ?? PERSONAL_PROJECT_ID}
            className="size-5.5 rounded-md"
          />
        ) : undefined
      }
      chatMenu={
        docked
          ? {
              approvals,
              compactBeforeSend: null,
              autoCompaction: null,
              onShowTerminal: null,
            }
          : undefined
      }
      footerStart={
        <>
          <ExecutionControls {...execution} />
          {docked ? (
            <ComposerControl name="Session options">
              {modeConfig.sessionOptionsControl}
            </ComposerControl>
          ) : null}
        </>
      }
    />
  );

  return (
    <div
      data-app-composer=""
      data-app-composer-role="primary"
      data-promptbox-shell=""
      className="w-full min-w-0"
    >
      <ComposerBannerStack className="max-h-none overflow-visible empty:hidden after:content-['']">
        <ComposerBannersSlot ownerPlacement="before">
          {modeConfig.banner}
        </ComposerBannersSlot>
      </ComposerBannerStack>
      {project ? (
        <NewChatDock
          dock={dock}
          placement={dockPlacement}
          project={project}
          environment={modeConfig.environment}
          worktree={modeConfig.worktree}
          environmentProviderInputsSlot={
            modeConfig.environmentProviderInputsSlot
          }
          machineProviderInputsSlot={modeConfig.machineProviderInputsSlot}
        >
          {promptBox}
        </NewChatDock>
      ) : (
        promptBox
      )}
      {docked ? null : (
        <div
          data-new-thread-footer=""
          className="mt-1 flex select-none items-center justify-between gap-2 px-3.5 max-md:mt-1 max-md:gap-1 max-md:px-1"
        >
          <div className="flex min-w-0 flex-1 items-center gap-1 overflow-hidden">
            {project ? (
              <ProjectSelector
                projects={project.projects}
                value={project.value}
                onChange={project.onChange}
                allowNoProject={project.allowNoProject ?? false}
                createProject={project.createProject}
                disabled={project.disabled}
                isLoading={project.isLoading}
                showChevronWhenDisabled={project.showChevronWhenDisabled}
                className="shrink-0 max-md:min-w-0 max-md:shrink max-md:max-w-[10rem]"
              />
            ) : null}
            <EnvironmentSlot
              projectless={project?.value === null}
              environment={modeConfig.environment}
              worktree={modeConfig.worktree}
              environmentProviderInputsSlot={
                modeConfig.environmentProviderInputsSlot
              }
              machineProviderInputsSlot={modeConfig.machineProviderInputsSlot}
            />
          </div>
          {permissionControls}
        </div>
      )}
    </div>
  );
});

interface EnvironmentSlotProps {
  projectless: boolean;
  environment: NewThreadEnvironmentConfig;
  worktree: NewThreadWorktreeConfig;
  environmentProviderInputsSlot?: ReactNode;
  machineProviderInputsSlot?: ReactNode;
}

export function EnvironmentSlot({
  projectless,
  environment,
  worktree,
  environmentProviderInputsSlot,
  machineProviderInputsSlot,
}: EnvironmentSlotProps) {
  const providers = (environment.providers ?? []).filter(
    (provider) => provider.requires.projectless === projectless,
  );

  const parsedEnvironment = useMemo(
    () => parseEnvironmentValue(environment.value),
    [environment.value],
  );

  const selectedProvider =
    parsedEnvironment?.type === "provider"
      ? providers.find(
          (provider) => provider.id === parsedEnvironment.environmentProviderId,
        )
      : undefined;

  const showReuseEnvironmentPicker = parsedEnvironment?.type === "reuse";
  const [environmentPickerOpen, setEnvironmentPickerOpen] = useState(false);

  const showEnvironmentPicker =
    !projectless ||
    environment.isLoading ||
    providers.length > 1 ||
    showReuseEnvironmentPicker ||
    selectedProvider?.machineInputs != null ||
    environmentPickerOpen;

  if (!showEnvironmentPicker) {
    return <ProjectlessMachineSlot environment={environment} />;
  }

  return (
    <>
      <EnvironmentPickerUI
        value={environment.value}
        projectless={projectless}
        open={environmentPickerOpen}
        onOpenChange={setEnvironmentPickerOpen}
        sources={environment.sources}
        host={environment.host}
        isLocal={environment.isLocal}
        machines={environment.machines}
        {...(!projectless && environment.onRequestMachineSetup
          ? { onRequestMachineSetup: environment.onRequestMachineSetup }
          : {})}
        disabled={environment.disabled}
        isLoading={environment.isLoading}
        providers={providers}
        providersByHostId={environment.providersByHostId}
        selectedProviderHostId={environment.selectedProviderHostId}
        machineRouting={environment.machineRouting}
        inputsControlProviderIds={environment.inputsControlProviderIds}
        onSelectProvider={environment.onSelectProvider}
        onSelectHost={environment.onSelectHost}
        onSelectReuse={environment.onSelectReuse}
        className="shrink-0"
        muted
      />
      {showReuseEnvironmentPicker ? (
        <ReuseEnvironmentPicker
          muted
          options={worktree.options}
          value={worktree.value}
          onChange={worktree.onChange}
          disabled={worktree.disabled}
        />
      ) : null}
      {selectedProvider?.machineInputs !== undefined &&
      selectedProvider.machineInputs !== null
        ? machineProviderInputsSlot
        : null}
      {selectedProvider !== undefined && selectedProvider.inputs !== null
        ? environmentProviderInputsSlot
        : null}
    </>
  );
}

interface ProjectlessMachineSlotProps {
  environment: NewThreadEnvironmentConfig;
}

export function ProjectlessMachineSlot({
  environment,
}: ProjectlessMachineSlotProps) {
  const machines = environment.machines ?? null;
  const selectedProviderHostId = environment.selectedProviderHostId ?? null;

  const availableHosts = useMemo(() => {
    const selectable = selectHosts(machines?.hosts, "persistent");

    const selected = machines?.hosts.find(
      (candidate) => candidate.id === selectedProviderHostId,
    );

    return selected === undefined ||
      selectable.some((candidate) => candidate.id === selected.id)
      ? selectable
      : [...selectable, selected];
  }, [machines?.hosts, selectedProviderHostId]);

  const parsedEnvironment = useMemo(
    () => parseEnvironmentValue(environment.value),
    [environment.value],
  );

  const selectedProvider =
    parsedEnvironment?.type === "provider"
      ? environment.providers?.find(
          (provider) => provider.id === parsedEnvironment.environmentProviderId,
        )
      : undefined;

  const handleSelectProvider = environment.onSelectProvider;

  const handleMachineChange = useCallback(
    (hostId: string) => {
      if (
        selectedProvider !== undefined &&
        handleSelectProvider !== undefined
      ) {
        handleSelectProvider(selectedProvider, hostId);
      }
    },
    [handleSelectProvider, selectedProvider],
  );

  if (
    selectedProvider?.machineProviderId ||
    !machines ||
    availableHosts.length === 0
  ) {
    return null;
  }

  return (
    <MachinePickerUI
      hosts={availableHosts}
      localDaemonHostId={machines.localDaemonHostId}
      primaryHostId={machines.primaryHostId}
      selectedHostId={
        selectedProvider !== undefined
          ? (environment.selectedProviderHostId ?? null)
          : null
      }
      onChange={handleMachineChange}
      machineRouting={environment.machineRouting}
      disabled={environment.disabled}
      className="shrink-0"
      muted
      machineProviders={environment.machineProviders}
    />
  );
}

type NewThreadConnectedEnvironmentConfig = Omit<
  NewThreadEnvironmentConfig,
  "host" | "isLocal" | "machines"
>;

type NewThreadConnectedModeConfig = Omit<NewThreadModeConfig, "environment"> & {
  environment: NewThreadConnectedEnvironmentConfig;
};

export interface NewThreadPromptBoxProps extends Omit<
  NewThreadPromptBoxUIProps,
  "modeConfig"
> {
  modeConfig: NewThreadConnectedModeConfig;
}

function useConnectedNewThreadEnvironment(
  environment: NewThreadConnectedEnvironmentConfig,
): NewThreadEnvironmentConfig {
  const { data: hosts } = useHosts();
  const systemConfigQuery = useSystemConfig();
  const { providers: machineProviders } = useSystemMachineProviders();
  const primaryHostId = systemConfigQuery.data?.primaryHostId ?? null;

  const availableHosts = useMemo(
    () => selectHosts(hosts, "persistent"),
    [hosts],
  );

  const primaryHost = useMemo(
    () => selectPrimaryHost(availableHosts, primaryHostId),
    [availableHosts, primaryHostId],
  );

  const { isLocalDaemonHost, localDaemonHostId } = useHostDaemon();

  const parsedEnvironment = parseEnvironmentValue(environment.value);

  const selectedEnvironmentHostId =
    parsedEnvironment?.type === "provider"
      ? (environment.selectedProviderHostId ?? null)
      : null;

  const selectedHost =
    selectedEnvironmentHostId !== null
      ? (availableHosts.find((host) => host.id === selectedEnvironmentHostId) ??
        primaryHost)
      : primaryHost;

  const isLocalHost = selectedHost ? isLocalDaemonHost(selectedHost.id) : false;

  const machines = useMemo<EnvironmentPickerMachines | null>(
    () =>
      hosts
        ? { hosts: availableHosts, localDaemonHostId, primaryHostId }
        : null,
    [availableHosts, hosts, localDaemonHostId, primaryHostId],
  );

  return useMemo(
    () => ({
      ...environment,
      machineProviders: environment.machineProviders ?? machineProviders,
      host: selectedHost,
      isLocal: isLocalHost,
      machines,
    }),
    [environment, machineProviders, selectedHost, isLocalHost, machines],
  );
}

export interface NewThreadDockPanelProps {
  dock: NewChatDockConfig;
  project: NewThreadProjectConfig;
  environment: NewThreadConnectedEnvironmentConfig;
  worktree: NewThreadWorktreeConfig;
  environmentProviderInputsSlot?: ReactNode;
  machineProviderInputsSlot?: ReactNode;
  variant?: NewChatDockVariant;
}

export function NewThreadDockPanel({
  environment,
  environmentProviderInputsSlot = null,
  machineProviderInputsSlot = null,
  ...rest
}: NewThreadDockPanelProps) {
  const uiEnvironment = useConnectedNewThreadEnvironment(environment);

  return (
    <NewChatDockPanel
      {...rest}
      environment={uiEnvironment}
      environmentProviderInputsSlot={environmentProviderInputsSlot}
      machineProviderInputsSlot={machineProviderInputsSlot}
    />
  );
}

export function NewThreadPromptBox({
  modeConfig: threadConfig,
  ...rest
}: NewThreadPromptBoxProps) {
  const uiEnvironment = useConnectedNewThreadEnvironment(
    threadConfig.environment,
  );

  const modeConfig = useMemo(
    () => ({ ...threadConfig, environment: uiEnvironment }),
    [threadConfig, uiEnvironment],
  );

  return <NewThreadPromptBoxUI {...rest} modeConfig={modeConfig} />;
}
