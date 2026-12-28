import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAtom, useAtomValue, useSetAtom } from "jotai";
import { useNavigate } from "react-router-dom";
import { z } from "zod";
import { getPluginPanelRoutePath } from "@/lib/route-paths";
import { Icon } from "@omnyo/shared-ui/icon";
import {
  interfaceDetailAtom,
  customizedAtom,
  pendingPresetAtom,
} from "@/lib/interface-detail";
import { captureOnboardingError } from "@/lib/web-error-reporting";
import { useUpdateGeneralSettings } from "@/hooks/mutations/settings-mutations";
import {
  findLocalPathProjectSourceForHost,
  isActiveTerminalSessionStatus,
} from "@omnyo/domain";
import type {
  RecordTelemetryEventRequest,
  TerminalOutputChunk,
  TerminalSession,
} from "@omnyo/server-contract";
import { useUsagePrivacy } from "@/components/settings/UsagePrivacyControls";
import { useMediaQuery } from "@omnyo/shared-ui/hooks/use-media-query";
import { AddMachineDialog } from "@/components/dialogs/AddMachineDialog";
import { ProjectPathDialog } from "@/components/dialogs/ProjectPathDialog";
import {
  PluginOnboardingSettingsSections,
  PluginSettingsSections,
} from "@/components/plugin/PluginSettingsSections";
import { useSetPluginEnabled } from "@/components/plugin/useSetPluginEnabled";
import {
  buildProviderCliIssue,
  hasProviderCliAction,
  useProviderCliInstallRunner,
} from "@/components/provider-cli/provider-cli-install";
import {
  openProviderCliInstallLog,
  providerCliJobKey,
} from "@/components/provider-cli/provider-cli-install-store";
import { AntigravitySignIn } from "@/components/pickers/AntigravitySignIn";
import { ThreadTerminalView } from "@/components/thread/terminal/ThreadTerminalView";
import { appToast } from "@/components/ui/app-toast";
import { useCreateProject } from "@/hooks/mutations/project-mutations";
import {
  useHostDiscoveredRepos,
  useHosts,
  usePrimaryHost,
} from "@/hooks/queries/host-queries";
import { useHostMacosPermissions } from "@/hooks/queries/macos-permissions-queries";
import { AccountStep } from "./AccountStep";
import { InterfaceStep } from "./InterfaceStep";
import { StorageStep } from "./StorageStep";
import { usePluginList } from "@/hooks/queries/plugin-settings-queries";
import { useSidebarNavigation } from "@/hooks/queries/sidebar-navigation-query";
import { terminalOutputTailQueryKey } from "@/hooks/queries/query-keys";
import {
  useHostProviderCliStatus,
  useSystemConfig,
  useSystemExecutionOptions,
  useSystemProviderStates,
  useSystemProviders,
} from "@/hooks/queries/system-queries";
import {
  useCloseTerminal,
  useCreateTerminal,
} from "@/hooks/queries/thread-terminal-queries";
import { useDesktopIsFullScreen } from "@/hooks/useDesktopIsFullScreen";
import { useHostDaemon } from "@/hooks/useHostDaemon";
import { useQuickCreateProjectController } from "@/hooks/useQuickCreateProject";
import {
  getOmnyoDesktopInfo,
  shouldReserveMacosTrafficLights,
} from "@/lib/omnyo-desktop";
import { decodeBase64Bytes } from "@/lib/base64-bytes";
import { copyToClipboardWithToast } from "@/lib/clipboard";
import { sdk } from "@/lib/sdk";
import {
  TEAM_CHAT_PLUGIN_ID,
  useCreateTeamInvite,
  useTeamMe,
  useUpdateWorkspaceName,
} from "@/lib/team";
import { formatRelativeTime } from "@/lib/relative-time";
import { openUrlInExternalBrowser } from "@/lib/url-open-routing";
import {
  AgentSignInGuide,
  AgentStep,
  AnalyticsStep,
  AutomationsStep,
  DevicesStep,
  OnboardingLayout,
  OnboardingPluginSections,
  OnboardingSlackImportDialog,
  ProjectsStep,
  TeamChatStep,
  type OnboardingAgent,
  type OnboardingRepo,
  type OnboardingStepChrome as StepChrome,
} from "./OnboardingViews";
import {
  ONBOARDING_PROVIDERS,
  detectedOnboardingProviders,
  initialOnboardingProviderSelected,
  matchesOnboardingProvider,
  onboardingProviderChanges,
  onboardingProviderEnabled,
  type OnboardingProviderId,
} from "./provider-selection";
import {
  OnboardingBrowserStep,
  browserLoginApi,
} from "./OnboardingBrowserStep";
import { OnboardingPermissionsStep } from "./OnboardingPermissionsStep";
import {
  AUTOMATIONS_PLUGIN_ID,
  CHAT_IMPORTER_PLUGIN_ID,
  CONNECT_PLUGIN_ID,
  ONBOARDING_STARTERS,
  SENTRY_MANIFEST_FILES,
  SENTRY_PLUGIN_ID,
  STORAGE_RETENTION_PLUGIN_ID,
  starterAutomationInput,
  usesSentrySdk,
  type OnboardingMode,
  type OnboardingStarterId,
  adjacentOnboardingStep,
  connectAccessUrl,
  defaultSelectedRepoPaths,
  hasReadyAgent,
  onboardingPluginGroups,
  onboardingSteps,
  parseSignInOutput,
  resolveAgentSetupState,
  resolveSignInCommand,
  shortRemoteName,
  type OnboardingStepId,
} from "./onboarding-model";
import {
  createOnboardingTelemetryBuffer,
  discardOnboardingTelemetryBuffer,
  emitBufferedOnboardingEvent,
  flushOnboardingTelemetryBuffer,
  type OnboardingEntry,
} from "./onboarding-telemetry";
import {
  readLocalOnboardingProgress,
  writeLocalOnboardingProgress,
} from "./onboarding-progress";
import { OnboardingIntro } from "./OnboardingIntro";
import { RecommendedSkillsStep } from "./RecommendedSkillsStep";
import {
  OnboardingStageContainer,
  type OnboardingProjectDraft,
} from "./OnboardingStageContainer";

const SIGN_IN_POLL_INTERVAL_MS = 3_000;

const SIGN_IN_TERMINAL_COLS = 200;

const SIGN_IN_TERMINAL_ROWS = 14;

const SIGN_IN_OUTPUT_POLL_INTERVAL_MS = 1_000;

const SIGN_IN_OUTPUT_TAIL_BYTES = 64 * 1024;

const SIGN_IN_TERMINAL_FALLBACK_DELAY_MS = 6_000;

const INSTALL_FAILED_MESSAGE = "Install failed";

function decodeTerminalChunks(chunks: readonly TerminalOutputChunk[]): string {
  const decoder = new TextDecoder();

  return chunks
    .map((chunk) =>
      decoder.decode(decodeBase64Bytes(chunk.dataBase64), { stream: true }),
    )
    .join("");
}

function encodeTerminalInput(text: string): string {
  return btoa(
    Array.from(new TextEncoder().encode(text), (byte) =>
      String.fromCharCode(byte),
    ).join(""),
  );
}

function AgentSignInContainer({
  agentName,
  session,
  alternate,
  onUseAlternate,
  onExit,
}: {
  agentName: string;
  session: TerminalSession;
  alternate: { label: string; method: SignInMethod } | null;
  onUseAlternate: (method: SignInMethod) => void;
  onExit: (exitCode: number | null) => void;
}) {
  const outputQuery = useQuery({
    queryKey: terminalOutputTailQueryKey(session.id),
    queryFn: ({ signal }) =>
      sdk.terminals.output({
        terminalId: session.id,
        tailBytes: SIGN_IN_OUTPUT_TAIL_BYTES,
        signal,
      }),
    refetchInterval: SIGN_IN_OUTPUT_POLL_INTERVAL_MS,
    gcTime: 0,
    retry: false,
  });

  const output = outputQuery.data;

  const guide = useMemo(
    () =>
      output === undefined
        ? null
        : parseSignInOutput(decodeTerminalChunks(output.chunks)),
    [output],
  );

  const [code, setCode] = useState("");
  const [codeSubmitted, setCodeSubmitted] = useState(false);
  const [terminalChoice, setTerminalChoice] = useState<boolean | null>(null);
  const [fallbackDue, setFallbackDue] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(
      () => setFallbackDue(true),
      SIGN_IN_TERMINAL_FALLBACK_DELAY_MS,
    );

    return () => window.clearTimeout(timer);
  }, []);

  const terminalVisible =
    terminalChoice ?? (fallbackDue && (guide === null || guide.url === null));

  const exited =
    output !== undefined && !isActiveTerminalSessionStatus(output.status);

  const exitCode = output?.exitCode ?? null;
  useEffect(() => {
    if (exited) onExit(exitCode);
  }, [exitCode, exited, onExit]);

  const submitCode = () => {
    const trimmed = code.trim();

    if (trimmed.length === 0) return;
    setCodeSubmitted(true);
    sdk.terminals
      .input({
        terminalId: session.id,
        dataBase64: encodeTerminalInput(`${trimmed}\r`),
      })
      .catch(() => {
        setCodeSubmitted(false);
        appToast.error("Couldn't send the code. Try again.");
      });
  };

  return (
    <AgentSignInGuide
      agentName={agentName}
      guide={guide}
      code={code}
      codeSubmitted={codeSubmitted}
      terminalVisible={terminalVisible}
      terminal={
        <ThreadTerminalView autoFocus={false} isPanelOpen session={session} />
      }
      onCodeChange={(next) => {
        setCode(next);
        setCodeSubmitted(false);
      }}
      onSubmitCode={submitCode}
      onOpenUrl={openUrlInExternalBrowser}
      onCopy={(text) => void copyToClipboardWithToast(text)}
      onToggleTerminal={() => setTerminalChoice(!terminalVisible)}
      alternateLabel={alternate?.label ?? null}
      onUseAlternate={() => {
        if (alternate !== null) onUseAlternate(alternate.method);
      }}
    />
  );
}

async function closeAbandonedSignInTerminals({
  hostId,
  title,
}: {
  hostId: string;
  title: string;
}): Promise<void> {
  const listing = await sdk.terminals
    .list({ scope: { kind: "host_path", hostId } })
    .catch(() => null);

  const abandoned = (listing?.sessions ?? []).filter(
    (session) =>
      session.title === title && isActiveTerminalSessionStatus(session.status),
  );

  await Promise.all(
    abandoned.map((session) =>
      sdk.terminals
        .close({ mode: "force", terminalId: session.id })
        .catch(() => null),
    ),
  );
}

type SignInMethod = "local" | "remote";

interface SignInSession {
  providerId: string;
  session: TerminalSession;
  method: SignInMethod;
  hasAlternateMethod: boolean;
}

type SignInFlowState =
  | { kind: "idle" }
  | { kind: "active"; signIn: SignInSession }
  | { kind: "antigravity"; hostId: string }
  | { kind: "failed"; providerId: string };

const accountPoolStatusSchema = z.object({
  enabledAccountCount: z.number().int().nonnegative(),
  routing: z.object({ claude: z.boolean(), codex: z.boolean() }),
});

function AgentStepContainer({
  chrome,
  entry,
  hostId,
  hostName,
  providerSelection,
  onProviderSelectionChange,
  onEmitEvent,
  onBack,
  onContinue,
}: {
  chrome: StepChrome;
  entry: OnboardingEntry;
  hostId: string | null;
  hostName: string | null;
  providerSelection: Partial<Record<OnboardingProviderId, boolean>>;
  onProviderSelectionChange: (
    id: OnboardingProviderId,
    enabled: boolean,
  ) => void;
  onEmitEvent: (event: RecordTelemetryEventRequest) => void;
  onBack?: () => void;
  onContinue: (ready: boolean) => void;
}) {
  const statesQuery = useSystemProviderStates({
    enabled: hostId !== null,
    ...(hostId === null ? {} : { hostId }),
  });

  const providersQuery = useSystemProviders(
    hostId === null ? { enabled: false } : { hostId },
  );

  const cliStatusQuery = useHostProviderCliStatus({ hostId });
  const pluginListQuery = usePluginList({ enabled: true });
  const setPluginEnabled = useSetPluginEnabled();
  const [savingProviders, setSavingProviders] = useState(false);
  const [setupApplied, setSetupApplied] = useState(false);

  const detectionQuery = useQuery({
    queryKey: ["onboarding-provider-detection", hostId],
    enabled: hostId !== null,
    queryFn: ({ signal }) => {
      if (hostId === null) throw new Error("A connected computer is required.");

      return sdk.hosts.detectProviderClis({ hostId, signal });
    },
    refetchOnWindowFocus: false,
    staleTime: 60_000,
    retry: false,
  });

  const accountPoolQuery = useQuery({
    queryKey: ["onboarding", "account-pool-status"],
    enabled:
      pluginListQuery.data?.plugins.some(
        (plugin) => plugin.id === "account-pool" && plugin.enabled,
      ) === true,
    queryFn: ({ signal }) =>
      sdk.plugins.callRpc({
        pluginId: "account-pool",
        method: "status.get",
        input: null,
        outputSchema: accountPoolStatusSchema,
        signal,
      }),
    refetchOnWindowFocus: false,
    staleTime: 60_000,
    retry: false,
  });

  const poolActive =
    accountPoolQuery.data !== undefined &&
    (accountPoolQuery.data.enabledAccountCount > 0 ||
      accountPoolQuery.data.routing.claude ||
      accountPoolQuery.data.routing.codex);

  const pooledProviderIds = new Set<OnboardingProviderId>();

  if (poolActive && accountPoolQuery.data) {
    if (
      accountPoolQuery.data.routing.claude ||
      accountPoolQuery.data.enabledAccountCount > 0
    ) {
      pooledProviderIds.add("claude-code");
    }

    if (
      accountPoolQuery.data.routing.codex ||
      accountPoolQuery.data.enabledAccountCount > 0
    ) {
      pooledProviderIds.add("codex");
    }
  }

  const installRunner = useProviderCliInstallRunner();
  const { isLocalDaemonHost } = useHostDaemon();
  const createTerminal = useCreateTerminal();
  const closeTerminal = useCloseTerminal();

  const [signInFlow, setSignInFlow] = useState<SignInFlowState>({
    kind: "idle",
  });

  const signInRef = useRef<SignInSession | null>(null);
  const { refetch: refetchStates } = statesQuery;
  const { mutate: closeTerminalMutate } = closeTerminal;
  const { mutateAsync: createTerminalAsync } = createTerminal;

  const endSignIn = useCallback(
    (
      outcome: "ready" | "exited" | "failed" | "cancelled" = "cancelled",
      failureReason?: "nonzero_exit" | "unknown",
    ) => {
      const current = signInRef.current;

      if (current === null) {
        if (outcome === "cancelled") {
          setSignInFlow((prev) =>
            prev.kind === "idle" ? prev : { kind: "idle" },
          );
        }

        return;
      }

      signInRef.current = null;
      onEmitEvent({
        name: "onboarding_sign_in",
        properties: {
          entry,
          outcome,
          ...(outcome === "failed"
            ? { failure_reason: failureReason ?? "unknown" }
            : {}),
        },
      });
      setSignInFlow(
        outcome === "failed"
          ? { kind: "failed", providerId: current.providerId }
          : { kind: "idle" },
      );
      closeTerminalMutate({ mode: "force", terminalId: current.session.id });
      void refetchStates();
    },
    [closeTerminalMutate, entry, onEmitEvent, refetchStates],
  );

  const signInRequestRef = useRef(0);
  useEffect(
    () => () => {
      signInRequestRef.current += 1;
      endSignIn();
    },
    [endSignIn],
  );

  const handleSignInExit = useCallback(
    (exitCode: number | null) => {
      endSignIn(
        exitCode === 0 ? "exited" : "failed",
        exitCode === null ? "unknown" : "nonzero_exit",
      );
    },
    [endSignIn],
  );

  const signIn = signInFlow.kind === "active" ? signInFlow.signIn : null;

  useEffect(() => {
    if (signIn === null) return;

    const interval = window.setInterval(() => {
      void refetchStates();
    }, SIGN_IN_POLL_INTERVAL_MS);

    return () => window.clearInterval(interval);
  }, [refetchStates, signIn]);

  const states = statesQuery.data?.providers;

  const agySignIn =
    signInFlow.kind === "antigravity" && signInFlow.hostId === hostId;

  const signingInProviderId = signIn?.providerId ?? null;

  const signingInProviderReady =
    signingInProviderId !== null &&
    states?.find((state) => state.providerId === signingInProviderId)
      ?.status === "ready";

  useEffect(() => {
    if (signingInProviderReady) endSignIn("ready");
  }, [endSignIn, signingInProviderReady]);

  const { runningJobKey } = installRunner;
  useEffect(() => {
    if (runningJobKey === null) void refetchStates();
  }, [refetchStates, runningJobKey]);

  const startSignIn = async (
    providerId: string,
    requestedMethod?: SignInMethod,
  ) => {
    const state = states?.find((entry) => entry.providerId === providerId);

    if (hostId === null || !state) return;

    const method =
      requestedMethod ?? (isLocalDaemonHost(hostId) ? "local" : "remote");

    const command = resolveSignInCommand(state, method === "local");

    if (command === null) return;
    endSignIn();
    signInRequestRef.current += 1;
    const request = signInRequestRef.current;
    onEmitEvent({
      name: "onboarding_sign_in",
      properties: { entry, outcome: "started" },
    });

    if (providerId === "acp-antigravity") {
      setSignInFlow({ kind: "antigravity", hostId });

      return;
    }

    const title = `Sign in to ${state.displayName}`;
    await closeAbandonedSignInTerminals({ hostId, title });
    let session: TerminalSession;

    try {
      session = await createTerminalAsync({
        cols: SIGN_IN_TERMINAL_COLS,
        rows: SIGN_IN_TERMINAL_ROWS,
        title,
        start: { mode: "command", command },
        target: { kind: "host_path", hostId, cwd: null },
      });
    } catch (error) {
      onEmitEvent({
        name: "onboarding_sign_in",
        properties: {
          entry,
          outcome: "failed",
          failure_reason: "start_rejected",
        },
      });
      setSignInFlow({ kind: "failed", providerId });
      appToast.error("Couldn't start sign-in.", {
        description:
          error instanceof Error && error.message.length > 0
            ? error.message
            : undefined,
      });

      return;
    }

    if (signInRequestRef.current !== request) {
      onEmitEvent({
        name: "onboarding_sign_in",
        properties: { entry, outcome: "cancelled" },
      });
      void sdk.terminals
        .close({ mode: "force", terminalId: session.id })
        .catch(() => null);

      return;
    }

    const next: SignInSession = {
      providerId,
      session,
      method,
      hasAlternateMethod:
        state.localLoginCommand !== null &&
        state.loginCommand !== null &&
        state.localLoginCommand !== state.loginCommand,
    };

    signInRef.current = next;
    setSignInFlow({ kind: "active", signIn: next });
  };

  const startInstall = (providerId: string) => {
    const status = cliStatusQuery.data?.[providerId];

    if (hostId === null || status === undefined) return;
    const issue = buildProviderCliIssue({ provider: providerId, status });

    if (issue === null || !hasProviderCliAction(issue)) return;
    installRunner.startInstall({ hostId, issue });
  };

  const viewInstallLog = (providerId: string) => {
    if (hostId === null) return;

    const failure = installRunner.failuresByJobKey.get(
      providerCliJobKey(hostId, providerId),
    );

    if (failure === undefined) return;
    openProviderCliInstallLog(failure.logDialogState);
  };

  const agents: OnboardingAgent[] | null =
    hostId === null || states === undefined
      ? null
      : states.map((health) => {
          const info = providersQuery.data?.find(
            (provider) => provider.id === health.providerId,
          );

          const jobKey = providerCliJobKey(hostId, health.providerId);

          const privateSignIn =
            agySignIn && health.providerId === "acp-antigravity";

          const signingIn =
            privateSignIn || signIn?.providerId === health.providerId;

          return {
            id: health.providerId,
            name: health.displayName,
            provider: info ?? { id: health.providerId, logoUrl: null },
            state: resolveAgentSetupState({
              health,
              cliStatus: cliStatusQuery.data?.[health.providerId],
              installing:
                installRunner.runningJobKey === jobKey ||
                installRunner.queuedJobKeys.has(jobKey),
              installFailure: installRunner.failuresByJobKey.has(jobKey)
                ? INSTALL_FAILED_MESSAGE
                : null,
              signingIn,
              signInFailed:
                signInFlow.kind === "failed" &&
                signInFlow.providerId === health.providerId,
              installInfoPending: cliStatusQuery.isPending,
            }),
            expanded: privateSignIn ? (
              <AntigravitySignIn
                key={hostId}
                hostId={hostId}
                hostName={hostName ?? undefined}
                autoStart
                onSuccess={() => {
                  setSignInFlow({ kind: "idle" });
                  onEmitEvent({
                    name: "onboarding_sign_in",
                    properties: { entry, outcome: "ready" },
                  });
                  void refetchStates();
                }}
              />
            ) : signingIn && signIn !== null ? (
              <AgentSignInContainer
                key={signIn.session.id}
                agentName={health.displayName}
                session={signIn.session}
                alternate={
                  signIn.hasAlternateMethod
                    ? signIn.method === "local"
                      ? {
                          label: "Use a one-time code instead",
                          method: "remote",
                        }
                      : {
                          label: "Use browser sign-in instead",
                          method: "local",
                        }
                    : null
                }
                onUseAlternate={(method) =>
                  void startSignIn(health.providerId, method)
                }
                onExit={handleSignInExit}
              />
            ) : undefined,
          };
        });

  const effectiveAgents: OnboardingAgent[] | null =
    agents === null
      ? null
      : poolActive
        ? agents.map((agent) =>
            agent.state.status === "signIn" &&
            [...pooledProviderIds].some((id) =>
              matchesOnboardingProvider(id, agent.id),
            )
              ? {
                  ...agent,
                  state: {
                    status: "ready",
                    detail: "Ready via Account Pooler",
                  },
                }
              : agent,
          )
        : agents;

  const installedPlugins = pluginListQuery.data?.plugins;
  const checkingProviders = hostId !== null && detectionQuery.isPending;

  const choices = ONBOARDING_PROVIDERS.map((definition) => {
    const detected = detectedOnboardingProviders(
      definition.id,
      detectionQuery.data,
      states,
    );

    const enabled = onboardingProviderEnabled(
      definition.id,
      installedPlugins ?? [],
    );

    const selected =
      providerSelection[definition.id] ??
      initialOnboardingProviderSelected({
        id: definition.id,
        replay: entry === "replay",
        detected,
        enabled,
      });

    const plugin = definition.pluginIds.flatMap(
      (id) => installedPlugins?.find((item) => item.id === id) ?? [],
    )[0];

    return {
      id: definition.id,
      name: definition.name,
      selected,
      disabled:
        installedPlugins === undefined ||
        plugin === undefined ||
        checkingProviders,
      detail:
        pluginListQuery.isError && installedPlugins === undefined
          ? "Couldn't load provider plugins"
          : plugin === undefined && installedPlugins !== undefined
            ? "Provider plugin unavailable"
            : detected === undefined
              ? detectionQuery.isError || hostId === null
                ? "Couldn't check this computer"
                : "Checking this computer…"
              : detected.length > 0
                ? definition.id === "acp"
                  ? `Detected: ${detected.join(", ")}`
                  : "Detected on this computer"
                : "Not detected on this computer",
      provider: providersQuery.data?.find(
        (provider) => provider.id === definition.id,
      ) ?? {
        id: definition.id,
        logoUrl: plugin?.compactIconUrl ?? plugin?.logoUrl ?? null,
      },
      agents: (effectiveAgents ?? []).filter((agent) =>
        matchesOnboardingProvider(definition.id, agent.id),
      ),
    };
  });

  const selectedAgentReady = (providerStates: typeof states) =>
    providerStates?.some((state) => {
      const readyViaPool =
        poolActive &&
        (state.status === "unauthenticated" || state.status === "expired") &&
        [...pooledProviderIds].some((id) =>
          matchesOnboardingProvider(id, state.providerId),
        );

      if (state.status !== "ready" && !readyViaPool) return false;

      const choice = choices.find((item) =>
        matchesOnboardingProvider(item.id, state.providerId),
      );

      return choice?.selected ?? true;
    }) ?? false;

  const saveProviders = async (skipSetup = false) => {
    if (installedPlugins === undefined) return;

    const persistChoices = async () => {
      for (const choice of choices) {
        onProviderSelectionChange(choice.id, choice.selected);

        for (const change of onboardingProviderChanges({
          id: choice.id,
          enabled: choice.selected,
          plugins: installedPlugins,
        })) {
          await setPluginEnabled(change.pluginId, change.enabled);
        }
      }
    };

    if (skipSetup) {
      onContinue(false);
      void persistChoices()
        .then(() => pluginListQuery.refetch())
        .catch((error: unknown) => {
          appToast.error(
            error instanceof Error
              ? error.message
              : "Couldn't update the selected providers.",
          );
          void pluginListQuery.refetch();
        });

      return;
    }

    if (savingProviders) return;
    setSavingProviders(true);

    try {
      await persistChoices();

      const [, refreshedStates] = await Promise.all([
        pluginListQuery.refetch(),
        refetchStates(),
        providersQuery.refetch(),
        cliStatusQuery.refetch(),
      ]);

      setSetupApplied(true);

      if (
        !choices.some((choice) => choice.selected) ||
        (refreshedStates.isSuccess &&
          selectedAgentReady(refreshedStates.data.providers))
      ) {
        onContinue(
          refreshedStates.isSuccess &&
            selectedAgentReady(refreshedStates.data.providers),
        );
      }
    } catch (error) {
      appToast.error(
        error instanceof Error
          ? error.message
          : "Couldn't update the selected providers.",
      );
      await pluginListQuery.refetch();
    } finally {
      setSavingProviders(false);
    }
  };

  const loadError =
    (pluginListQuery.isError && installedPlugins === undefined) ||
    (statesQuery.isError && states === undefined) ||
    detectionQuery.isError;

  return (
    <OnboardingLayout
      {...chrome}
      step="agent"
      title="Choose your coding agents"
      description="Choose the providers you want to use. Detected agents are selected for you."
      footerNote={
        loadError
          ? "Could not finish checking installed agents. Retry or skip for now."
          : setupApplied && !selectedAgentReady(states)
            ? "Install and sign in to an agent to start a chat."
            : null
      }
      primaryLabel="Continue"
      primaryDisabled={
        installedPlugins === undefined ||
        checkingProviders ||
        (setupApplied &&
          !selectedAgentReady(states) &&
          choices.some((choice) => choice.selected))
      }
      primaryBusy={savingProviders}
      onBack={onBack}
      onPrimary={() => void saveProviders()}
      secondaryLabel={
        setupApplied ||
        loadError ||
        installedPlugins === undefined ||
        checkingProviders
          ? "Skip for now"
          : undefined
      }
      onSecondary={() => {
        if (installedPlugins === undefined || checkingProviders) {
          onContinue(false);

          return;
        }

        void saveProviders(true);
      }}
    >
      <div className="flex flex-col gap-3">
        {poolActive ? (
          <div className="flex items-center gap-2 rounded-xl border border-success/30 bg-success/8 px-3.5 py-2.5 text-xs text-success-foreground">
            <Icon name="CircleCheck" aria-hidden className="size-4 shrink-0" />
            <span>
              Account Pooler connected for{" "}
              {[...pooledProviderIds]
                .map((id) => (id === "claude-code" ? "Claude Code" : "Codex"))
                .join(" and ")}
              . No separate sign-in needed.
            </span>
          </div>
        ) : null}
        <AgentStep
          machineName={hostName}
          agents={effectiveAgents}
          choices={choices.filter((choice) => {
            if (poolActive) return pooledProviderIds.has(choice.id);

            return (
              choice.id !== "acp" ||
              choice.selected ||
              choice.agents.some((agent) => agent.state.status !== "install")
            );
          })}
          onToggleProvider={(id, enabled) => {
            setSetupApplied(false);
            onProviderSelectionChange(id, enabled);
          }}
          onSignIn={(providerId) => void startSignIn(providerId)}
          onInstall={startInstall}
          onViewInstallLog={viewInstallLog}
          onCancelSignIn={() => endSignIn()}
          onRecheck={() => {
            void refetchStates();
            void cliStatusQuery.refetch();
            void detectionQuery.refetch();
            void pluginListQuery.refetch();
          }}
        />
        {choices.some((choice) =>
          poolActive
            ? !pooledProviderIds.has(choice.id)
            : choice.id === "acp" &&
              !choice.selected &&
              !choice.agents.some((agent) => agent.state.status !== "install"),
        ) ? (
          <details className="rounded-xl border border-border-hairline bg-surface-recessed/40 px-3 py-2">
            <summary className="cursor-pointer select-none text-xs font-medium text-muted-foreground hover:text-foreground">
              More agents
            </summary>
            <div className="pt-2.5">
              <AgentStep
                machineName={hostName}
                agents={effectiveAgents}
                choices={choices.filter((choice) =>
                  poolActive
                    ? !pooledProviderIds.has(choice.id)
                    : choice.id === "acp",
                )}
                onToggleProvider={(id, enabled) => {
                  setSetupApplied(false);
                  onProviderSelectionChange(id, enabled);
                }}
                onSignIn={(providerId) => void startSignIn(providerId)}
                onInstall={startInstall}
                onViewInstallLog={viewInstallLog}
                onCancelSignIn={() => endSignIn()}
                onRecheck={() => {
                  void refetchStates();
                  void cliStatusQuery.refetch();
                  void detectionQuery.refetch();
                  void pluginListQuery.refetch();
                }}
              />
            </div>
          </details>
        ) : null}
      </div>
    </OnboardingLayout>
  );
}

function ProjectsStepContainer({
  chrome,
  hostId,
  projectIdsAtOpen,
  onBack,
  onContinue,
  onSkip,
  onDraftChange,
}: {
  chrome: StepChrome;
  hostId: string | null;
  projectIdsAtOpen: ReadonlySet<string> | null;
  onBack?: () => void;
  onContinue: () => void;
  onSkip: () => void;
  onDraftChange: (draft: readonly OnboardingProjectDraft[]) => void;
}) {
  const reposQuery = useHostDiscoveredRepos(hostId);
  const createProject = useCreateProject();
  const quickCreateProject = useQuickCreateProjectController();
  const navigationQuery = useSidebarNavigation();
  const [selection, setSelection] = useState<ReadonlySet<string> | null>(null);
  const [importing, setImporting] = useState(false);
  const [rescanning, setRescanning] = useState(false);
  const [now] = useState(() => Date.now());

  const { refetch: refetchRepos } = reposQuery;
  const navigationProjects = navigationQuery.data?.projects;

  const hostProjects = useMemo(
    () =>
      hostId === null
        ? []
        : (navigationProjects ?? []).flatMap((project) => {
            const source = findLocalPathProjectSourceForHost(
              project.sources,
              hostId,
            );

            return source === undefined
              ? []
              : [{ id: project.id, name: project.name, path: source.path }];
          }),
    [hostId, navigationProjects],
  );

  const scannedRepos = reposQuery.data?.repos;

  const discovered = useMemo(
    () =>
      scannedRepos?.map((repo) =>
        repo.projectId !== null
          ? repo
          : {
              ...repo,
              projectId:
                hostProjects.find((project) => project.path === repo.path)
                  ?.id ?? null,
            },
      ),
    [hostProjects, scannedRepos],
  );

  const selectedPaths = useMemo(() => {
    const importable = new Set(
      (discovered ?? [])
        .filter((repo) => repo.projectId === null)
        .map((repo) => repo.path),
    );

    const chosen = selection ?? defaultSelectedRepoPaths(discovered ?? [], now);

    return new Set([...chosen].filter((path) => importable.has(path)));
  }, [discovered, now, selection]);

  const draft = useMemo(
    () =>
      (discovered ?? [])
        .filter((repo) => selectedPaths.has(repo.path))
        .map((repo) => ({ id: repo.path, name: repo.name })),
    [discovered, selectedPaths],
  );

  useEffect(() => onDraftChange(draft), [draft, onDraftChange]);
  useEffect(() => () => onDraftChange([]), [onDraftChange]);

  const repos = useMemo((): OnboardingRepo[] => {
    const discoveredPaths = new Set(
      (discovered ?? []).map((repo) => repo.path),
    );

    return [
      ...hostProjects
        .filter(
          (project) =>
            !discoveredPaths.has(project.path) &&
            projectIdsAtOpen !== null &&
            !projectIdsAtOpen.has(project.id),
        )
        .map((project) => ({
          id: `project:${project.id}`,
          name: project.name,
          path: project.path,
          lastActive: "",
          remote: null,
          added: true,
        })),
      ...(discovered ?? []).map((repo) => ({
        id: repo.path,
        name: repo.name,
        path: repo.path,
        lastActive: formatRelativeTime({
          timestamp: Date.parse(repo.lastActivityAt),
          now,
        }),
        remote: shortRemoteName(repo.originUrl),
        added: repo.projectId !== null,
      })),
    ];
  }, [discovered, hostProjects, now, projectIdsAtOpen]);

  const importSelected = async () => {
    if (hostId === null || discovered === undefined) return;

    const chosen = discovered.filter(
      (repo) => repo.projectId === null && selectedPaths.has(repo.path),
    );

    setImporting(true);

    try {
      for (const repo of chosen) {
        await createProject.mutateAsync({
          name: repo.name,
          source: { type: "local_path", hostId, path: repo.path },
        });
      }
    } catch {
      return;
    } finally {
      setImporting(false);
      void refetchRepos();
    }

    onContinue();
  };

  const scanning = hostId === null || reposQuery.isPending || rescanning;

  return (
    <OnboardingLayout
      {...chrome}
      step="projects"
      title="Add your projects"
      description="Git repos on this computer that you've worked in over the last 30 days."
      primaryLabel={
        scanning || selectedPaths.size === 0
          ? "Continue"
          : `Import ${selectedPaths.size} ${selectedPaths.size === 1 ? "project" : "projects"}`
      }
      primaryDisabled={scanning}
      primaryBusy={importing}
      secondaryLabel="Skip"
      onPrimary={() => {
        if (selectedPaths.size === 0) onContinue();
        else void importSelected();
      }}
      onSecondary={onSkip}
      onBack={onBack}
    >
      <ProjectsStep
        status={
          scanning
            ? { kind: "scanning" }
            : reposQuery.isError
              ? {
                  kind: "error",
                  message: "Omnyo couldn't scan this computer for git repos.",
                }
              : { kind: "results", truncated: reposQuery.data.truncated }
        }
        repos={repos}
        selectedIds={selectedPaths}
        busy={importing}
        onToggle={(path) => {
          const next = new Set(selectedPaths);

          if (next.has(path)) next.delete(path);
          else next.add(path);
          setSelection(next);
        }}
        onSelectAll={() =>
          setSelection(
            new Set(
              (discovered ?? [])
                .filter((repo) => repo.projectId === null)
                .map((repo) => repo.path),
            ),
          )
        }
        onSelectNone={() => setSelection(new Set())}
        onAddFolder={quickCreateProject.openCreateDialog}
        onRetry={() => {
          setRescanning(true);
          void refetchRepos().finally(() => setRescanning(false));
        }}
      />
      <ProjectPathDialog
        target={quickCreateProject.projectPathDialog.target}
        pending={quickCreateProject.isCreating}
        platform={quickCreateProject.platform}
        hostId={quickCreateProject.hostId}
        hostName={quickCreateProject.hostName}
        hosts={quickCreateProject.hosts}
        onOpenChange={quickCreateProject.projectPathDialog.onOpenChange}
        onSubmit={quickCreateProject.submitProjectPath}
      />
    </OnboardingLayout>
  );
}

function PluginsStepContainer({
  chrome,
  onBack,
  onContinue,
}: {
  chrome: StepChrome;
  onBack?: () => void;
  onContinue: () => void;
}) {
  const listQuery = usePluginList({ enabled: true, full: true });
  const setPluginEnabled = useSetPluginEnabled();
  const { refetch: refetchList } = listQuery;

  const [targets, setTargets] = useState<ReadonlyMap<string, boolean>>(
    () => new Map(),
  );

  const installed = listQuery.data?.plugins;

  const groups =
    installed === undefined ? null : onboardingPluginGroups(installed);

  const toggle = async (pluginId: string, enabled: boolean) => {
    setTargets((current) => new Map(current).set(pluginId, enabled));

    try {
      await setPluginEnabled(pluginId, enabled);
      await refetchList();
    } catch (error) {
      captureOnboardingError(error, {
        step: "plugins",
        action: "toggle_plugin",
        provider: pluginId,
        failureCode: "plugin_toggle_failed",
      });
      appToast.error(
        error instanceof Error ? error.message : "Couldn't change that plugin.",
      );
    } finally {
      setTargets((current) => {
        const next = new Map(current);
        next.delete(pluginId);

        return next;
      });
    }
  };

  const sections =
    groups === null
      ? null
      : groups.map((group) => ({
          id: group.id,
          label: group.label,
          plugins: group.plugins.map((plugin) => ({
            id: plugin.id,
            name: plugin.name ?? plugin.id,
            description: plugin.description,
            icon: plugin.icon,
            enabled: targets.get(plugin.id) ?? plugin.enabled,
            pending: targets.has(plugin.id),
          })),
        }));

  const rows = sections?.flatMap((section) => section.plugins) ?? [];
  const onCount = rows.filter((plugin) => plugin.enabled).length;
  const allOn = rows.length > 0 && onCount === rows.length;

  return (
    <OnboardingLayout
      {...chrome}
      step="plugins"
      title="Recommended plugins"
      description="Turn off anything you don't want."
      footerNote={
        sections === null || rows.length === 0
          ? null
          : `${onCount} of ${rows.length} on`
      }
      primaryLabel={allOn ? "Continue with recommended" : "Continue"}
      onPrimary={onContinue}
      onBack={onBack}
    >
      <OnboardingPluginSections
        sections={sections}
        compact={chrome.compact}
        onToggle={(pluginId, enabled) => void toggle(pluginId, enabled)}
      />
    </OnboardingLayout>
  );
}

const STARTER_ICONS: Record<OnboardingStarterId, string> = {
  briefing: "Coffee",
  dependencies: "PackageReceive",
};

const createdAutomationSchema = z.object({ id: z.string().min(1) });

const deletedAutomationSchema = z.object({ ok: z.literal(true) });

export type ScheduledStarters = Partial<
  Record<OnboardingStarterId, { projectId: string; automationId: string }>
>;

function decodeFileContent(file: {
  content: string;
  contentEncoding?: string;
}): string {
  if (file.contentEncoding !== "base64") return file.content;

  return new TextDecoder().decode(decodeBase64Bytes(file.content));
}

function AutomationsStepContainer({
  chrome,
  hostId,
  scheduled,
  contentFeedQueued,
  sentryEnabled,
  accountPoolEnabled,
  onScheduledChange,
  onContentFeedQueuedChange,
  onBack,
  onContinue,
}: {
  chrome: StepChrome;
  hostId: string | null;
  scheduled: ScheduledStarters;
  contentFeedQueued: boolean;
  sentryEnabled: boolean;
  accountPoolEnabled: boolean;
  onScheduledChange: (
    update: (current: ScheduledStarters) => ScheduledStarters,
  ) => void;
  onContentFeedQueuedChange: (queued: boolean) => void;
  onBack?: () => void;
  onContinue: () => void;
}) {
  const queryClient = useQueryClient();
  const navigation = useSidebarNavigation();
  const navigationProjects = navigation.data?.projects;
  const hostsQuery = useHosts();
  const quickCreate = useQuickCreateProjectController();
  const [chosenProjectId, setChosenProjectId] = useState<string | null>(null);
  const [chosenModel, setChosenModel] = useState<string | null>(null);

  const [optimisticTargets, setOptimisticTargets] = useState<
    ReadonlyMap<OnboardingStarterId, boolean>
  >(() => new Map());

  const [sentryOpen, setSentryOpen] = useState(false);

  const connectedHostIds = new Set(
    (hostsQuery.data ?? [])
      .filter((host) => host.status === "connected")
      .map((host) => host.id),
  );

  const projects = (navigationProjects ?? []).flatMap((project) => {
    const preferred =
      hostId === null
        ? undefined
        : findLocalPathProjectSourceForHost(project.sources, hostId);

    const anyConnected =
      preferred ??
      project.sources.find(
        (source) =>
          source.type === "local_path" && connectedHostIds.has(source.hostId),
      );

    if (anyConnected === undefined || anyConnected.type !== "local_path") {
      return [];
    }

    return [
      {
        id: project.id,
        name: project.name,
        path: anyConnected.path,
        hostId: anyConnected.hostId,
      },
    ];
  });

  const project =
    projects.find((entry) => entry.id === chosenProjectId) ??
    projects[0] ??
    null;

  const effectiveHostId = project?.hostId ?? hostId;

  const statesQuery = useSystemProviderStates({
    enabled: effectiveHostId !== null,
    poll: false,
    ...(effectiveHostId === null ? {} : { hostId: effectiveHostId }),
  });

  const accountPoolQuery = useQuery({
    queryKey: ["onboarding", "account-pool-status"],
    enabled: accountPoolEnabled,
    queryFn: ({ signal }) =>
      sdk.plugins.callRpc({
        pluginId: "account-pool",
        method: "status.get",
        input: null,
        outputSchema: accountPoolStatusSchema,
        signal,
      }),
    refetchOnWindowFocus: false,
    staleTime: 60_000,
    retry: false,
  });

  const poolActive =
    accountPoolQuery.data !== undefined &&
    (accountPoolQuery.data.enabledAccountCount > 0 ||
      accountPoolQuery.data.routing.claude ||
      accountPoolQuery.data.routing.codex);

  const pooledProviderIds = new Set<OnboardingProviderId>();

  if (poolActive && accountPoolQuery.data) {
    if (
      accountPoolQuery.data.routing.claude ||
      accountPoolQuery.data.enabledAccountCount > 0
    ) {
      pooledProviderIds.add("claude-code");
    }

    if (
      accountPoolQuery.data.routing.codex ||
      accountPoolQuery.data.enabledAccountCount > 0
    ) {
      pooledProviderIds.add("codex");
    }
  }

  const readyAgent =
    statesQuery.data?.providers.find(
      (state) =>
        state.status === "ready" ||
        (poolActive &&
          (state.status === "unauthenticated" || state.status === "expired") &&
          [...pooledProviderIds].some((id) =>
            matchesOnboardingProvider(id, state.providerId),
          )),
    ) ?? null;

  const modelsQuery = useSystemExecutionOptions({
    enabled: effectiveHostId !== null && readyAgent !== null,
    ...(effectiveHostId === null ? {} : { hostId: effectiveHostId }),
    ...(readyAgent === null ? {} : { providerId: readyAgent.providerId }),
  });

  const modelOptions = (modelsQuery.data?.models ?? []).map((entry) => ({
    id: entry.model,
    label: entry.displayName || entry.model,
  }));

  const defaultModel =
    chosenModel ??
    modelsQuery.data?.models.find((model) => model.isDefault)?.model ??
    modelsQuery.data?.models[0]?.model ??
    null;

  const sentryQuery = useQuery({
    queryKey: [
      "onboarding",
      "sentry-sdk",
      effectiveHostId,
      project?.path ?? null,
    ],
    enabled: sentryEnabled && effectiveHostId !== null && project !== null,
    staleTime: Infinity,
    queryFn: async ({ signal }) => {
      if (effectiveHostId === null || project === null) return false;

      const manifests = await Promise.all(
        SENTRY_MANIFEST_FILES.map((file) =>
          sdk.files
            .read({
              hostId: effectiveHostId,
              path: `${project.path}/${file}`,
              signal,
            })
            .then(
              (result) => ({ file, content: decodeFileContent(result) }),
              () => null,
            ),
        ),
      );

      return usesSentrySdk(
        manifests.flatMap((manifest) => (manifest === null ? [] : [manifest])),
      );
    },
  });

  const toggleStarter = async (id: OnboardingStarterId, enabled: boolean) => {
    const starter = ONBOARDING_STARTERS.find((entry) => entry.id === id);
    const existing = scheduled[id];

    if (starter === undefined) return;
    setOptimisticTargets((current) => new Map(current).set(id, enabled));

    try {
      if (enabled && existing === undefined) {
        if (
          effectiveHostId === null ||
          project === null ||
          readyAgent === null ||
          defaultModel === null
        )
          return;

        const created = await sdk.plugins.callRpc({
          pluginId: AUTOMATIONS_PLUGIN_ID,
          method: "automations_create",
          input: starterAutomationInput({
            starter,
            projectId: project.id,
            hostId: effectiveHostId,
            providerId: readyAgent.providerId,
            model: defaultModel,
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          }),
          outputSchema: createdAutomationSchema,
        });

        onScheduledChange((current) => ({
          ...current,
          [id]: { projectId: project.id, automationId: created.id },
        }));
      } else if (!enabled && existing !== undefined) {
        await sdk.plugins.callRpc({
          pluginId: AUTOMATIONS_PLUGIN_ID,
          method: "automations_delete",
          input: existing,
          outputSchema: deletedAutomationSchema,
        });
        onScheduledChange((current) => {
          const next = { ...current };
          delete next[id];

          return next;
        });
      }

      void queryClient.invalidateQueries({
        queryKey: ["plugins", AUTOMATIONS_PLUGIN_ID],
      });
    } catch (error) {
      captureOnboardingError(error, {
        step: "automations",
        action: "toggle_starter",
        provider: id,
        failureCode: "automation_toggle_failed",
      });
      appToast.error(
        error instanceof Error
          ? error.message
          : `Couldn't change ${starter.name}.`,
      );
    } finally {
      setOptimisticTargets((current) => {
        const next = new Map(current);
        next.delete(id);

        return next;
      });
    }
  };

  const agentName =
    readyAgent === null || defaultModel === null
      ? null
      : readyAgent.displayName;

  const isStarterEnabled = (id: OnboardingStarterId): boolean =>
    optimisticTargets.get(id) ?? scheduled[id] !== undefined;

  const scheduledCount = ONBOARDING_STARTERS.filter((starter) =>
    isStarterEnabled(starter.id),
  ).length;

  return (
    <OnboardingLayout
      {...chrome}
      step="automations"
      title="Put Omnyo to work"
      description="Each one runs on a schedule and uses your agent when it does."
      footerNote={scheduledCount === 0 ? null : `${scheduledCount} scheduled`}
      actionComplete={scheduledCount > 0}
      actionCompleteLabel={`${scheduledCount} scheduled`}
      primaryLabel="Continue"
      onPrimary={onContinue}
      onBack={onBack}
    >
      <AutomationsStep
        projects={projects}
        projectId={project?.id ?? null}
        agentName={agentName}
        modelOptions={modelOptions}
        selectedModel={defaultModel}
        onSelectModel={setChosenModel}
        onAddProjectFolder={quickCreate.openCreateDialog}
        addingProject={quickCreate.isCreating}
        starters={ONBOARDING_STARTERS.map((starter) => ({
          id: starter.id,
          name: starter.name,
          description: starter.description,
          scheduleLabel: starter.scheduleLabel,
          icon: STARTER_ICONS[starter.id],
          enabled: isStarterEnabled(starter.id),
          pending: optimisticTargets.has(starter.id),
        }))}
        sentry={
          sentryQuery.data === true && project !== null
            ? {
                status: "detected",
                projectName: project.name,
                open: sentryOpen,
                setup: <PluginSettingsSections pluginId={SENTRY_PLUGIN_ID} />,
              }
            : { status: "hidden" }
        }
        contentFeedQueued={contentFeedQueued}
        onSelectProject={setChosenProjectId}
        onToggleStarter={(id, enabled) => {
          const starter = ONBOARDING_STARTERS.find((entry) => entry.id === id);

          if (starter !== undefined) void toggleStarter(starter.id, enabled);
        }}
        onToggleSentrySetup={() => setSentryOpen((open) => !open)}
        onToggleContentFeed={onContentFeedQueuedChange}
      />
      <ProjectPathDialog
        target={quickCreate.projectPathDialog.target}
        pending={quickCreate.isCreating}
        platform={quickCreate.platform}
        hostId={quickCreate.hostId}
        hostName={quickCreate.hostName}
        hosts={quickCreate.hosts}
        onOpenChange={quickCreate.projectPathDialog.onOpenChange}
        onSubmit={quickCreate.submitProjectPath}
      />
    </OnboardingLayout>
  );
}

function ChatsStepContainer({
  chrome,
  onBack,
  onContinue,
  onSkip,
}: {
  chrome: StepChrome;
  onBack?: () => void;
  onContinue: () => void;
  onSkip: () => void;
}) {
  const [imported, setImported] = useState(false);

  useEffect(() => {
    const onImported = () => setImported(true);
    window.addEventListener("omnyo:onboarding-chats-imported", onImported);

    return () => {
      window.removeEventListener("omnyo:onboarding-chats-imported", onImported);
    };
  }, []);

  return (
    <OnboardingLayout
      {...chrome}
      step="chats"
      title="Pick up where you left off"
      description="Bring your recent Codex and Claude Code chats into Omnyo."
      actionComplete={imported}
      actionCompleteLabel="Chats imported"
      primaryLabel={imported ? "Continue" : "Skip"}
      primaryVariant={imported ? "default" : "outline"}
      onPrimary={imported ? onContinue : onSkip}
      onBack={onBack}
    >
      <PluginOnboardingSettingsSections
        pluginId={CHAT_IMPORTER_PLUGIN_ID}
        sectionId="onboarding-import"
      />
    </OnboardingLayout>
  );
}

function DevicesStepContainer({
  chrome,
  hostId,
  onBack,
  onContinue,
}: {
  chrome: StepChrome;
  hostId: string | null;
  onBack?: () => void;
  onContinue: () => void;
}) {
  const configQuery = useSystemConfig();
  const hostsQuery = useHosts();
  const [connectSetupOpen, setConnectSetupOpen] = useState(false);
  const [addMachineOpen, setAddMachineOpen] = useState(false);

  const otherMachineCount = (hostsQuery.data ?? []).filter(
    (host) => host.id !== hostId,
  ).length;

  return (
    <OnboardingLayout
      {...chrome}
      step="devices"
      title="Use Omnyo from anywhere"
      description={`All optional. Everything here also lives in Settings\u00a0→\u00a0Machines.`}
      primaryLabel="Continue"
      onPrimary={onContinue}
      onBack={onBack}
    >
      <DevicesStep
        connect={connectAccessUrl(configQuery.data?.serverAccess)}
        connectSetup={<PluginSettingsSections pluginId={CONNECT_PLUGIN_ID} />}
        connectSetupOpen={connectSetupOpen}
        otherMachineCount={otherMachineCount}
        onToggleConnectSetup={() => setConnectSetupOpen((open) => !open)}
        onCopyConnectUrl={(url) => void copyToClipboardWithToast(url)}
        onAddMachine={() => setAddMachineOpen(true)}
      />
      <AddMachineDialog
        open={addMachineOpen}
        onOpenChange={setAddMachineOpen}
      />
    </OnboardingLayout>
  );
}

export function TeamChatStepContainer({
  chrome,
  slackImportQueued,
  inviteUrl: inviteUrlProp,
  explicitlyEnabled: explicitlyEnabledProp,
  provisionallyEnabledRef,
  onSlackImportQueuedChange,
  onInviteUrlChange,
  onExplicitlyEnabledChange,
  onBack,
  onContinue,
  onSkip,
}: {
  chrome: StepChrome;
  slackImportQueued: boolean;
  inviteUrl?: string | null;
  explicitlyEnabled?: boolean;
  provisionallyEnabledRef: { current: boolean };
  onSlackImportQueuedChange: (queued: boolean) => void;
  onInviteUrlChange?: (url: string | null) => void;
  onExplicitlyEnabledChange?: (enabled: boolean) => void;
  onBack?: () => void;
  onContinue: () => void;
  onSkip: () => void;
}) {
  const configQuery = useSystemConfig();
  const pluginsQuery = usePluginList({ enabled: true });
  const teamMeQuery = useTeamMe();
  const setPluginEnabled = useSetPluginEnabled();
  const updateWorkspace = useUpdateWorkspaceName();
  const createInvite = useCreateTeamInvite();
  const [connectSetupOpen, setConnectSetupOpen] = useState(false);

  const [workspaceNameDraft, setWorkspaceNameDraft] = useState<string | null>(
    null,
  );

  const [localInviteUrl, setLocalInviteUrl] = useState<string | null>(null);
  const [localExplicitlyEnabled, setLocalExplicitlyEnabled] = useState(false);
  const inviteUrl = inviteUrlProp ?? localInviteUrl;
  const setInviteUrl = onInviteUrlChange ?? setLocalInviteUrl;
  const explicitlyEnabled = explicitlyEnabledProp ?? localExplicitlyEnabled;

  const setExplicitlyEnabled =
    onExplicitlyEnabledChange ?? setLocalExplicitlyEnabled;

  const [teamBusy, setTeamBusy] = useState(false);
  const [teamError, setTeamError] = useState<string | null>(null);
  const [slackDialogOpen, setSlackDialogOpen] = useState(false);

  useEffect(() => {
    const onImported = () => onSlackImportQueuedChange(true);
    window.addEventListener("omnyo:onboarding-slack-imported", onImported);

    return () => {
      window.removeEventListener("omnyo:onboarding-slack-imported", onImported);
    };
  }, [onSlackImportQueuedChange]);

  const teamChatPlugin = (pluginsQuery.data?.plugins ?? []).find(
    (plugin) => plugin.id === TEAM_CHAT_PLUGIN_ID,
  );

  const teamChatEnabled = teamChatPlugin?.enabled === true;

  const effectiveWorkspaceName =
    workspaceNameDraft ?? teamMeQuery.data?.workspaceName ?? "Team";

  const ensureTeamChatEnabled = async (): Promise<void> => {
    if (teamChatPlugin !== undefined && !teamChatPlugin.enabled) {
      provisionallyEnabledRef.current = true;
      await setPluginEnabled(TEAM_CHAT_PLUGIN_ID, true);
      await pluginsQuery.refetch();
    }
  };

  const handleToggleTeamChat = async (enabled: boolean) => {
    setTeamBusy(true);
    setTeamError(null);

    try {
      if (enabled) {
        if (!teamChatEnabled) {
          provisionallyEnabledRef.current = true;
        }

        setExplicitlyEnabled(true);
      } else {
        provisionallyEnabledRef.current = false;
        setExplicitlyEnabled(false);
        setInviteUrl(null);
        onSlackImportQueuedChange(false);
      }

      await setPluginEnabled(TEAM_CHAT_PLUGIN_ID, enabled);
      await pluginsQuery.refetch();
    } catch (error) {
      setTeamError(
        error instanceof Error ? error.message : "Couldn't update Team Chat.",
      );
    } finally {
      setTeamBusy(false);
    }
  };

  const handleEnableTeamChatAndInvite = async () => {
    setTeamBusy(true);
    setTeamError(null);

    try {
      await ensureTeamChatEnabled();

      const trimmedName = effectiveWorkspaceName.trim();

      if (trimmedName.length > 0) {
        await updateWorkspace.mutateAsync({ name: trimmedName });
      }

      const created = await createInvite.mutateAsync({});
      setInviteUrl(created.joinUrl);
    } catch (error) {
      setTeamError(
        error instanceof Error
          ? error.message
          : "Couldn't create a team invite.",
      );
    } finally {
      setTeamBusy(false);
    }
  };

  const handleOpenSlackImportNow = async () => {
    setTeamBusy(true);
    setTeamError(null);

    try {
      await ensureTeamChatEnabled();
      setSlackDialogOpen(true);
    } catch (error) {
      captureOnboardingError(error, {
        step: "team-chat",
        action: "open_slack_importer",
        failureCode: "slack_open_failed",
      });
      setTeamError(
        error instanceof Error
          ? error.message
          : "Couldn't open the Slack Importer.",
      );
    } finally {
      setTeamBusy(false);
    }
  };

  const handleSkip = () => {
    setTeamError(null);
    setExplicitlyEnabled(false);
    setInviteUrl(null);
    onSlackImportQueuedChange(false);

    if (provisionallyEnabledRef.current) {
      provisionallyEnabledRef.current = false;
      void setPluginEnabled(TEAM_CHAT_PLUGIN_ID, false);
    }

    onSkip();
  };

  const handleContinue = () => {
    setTeamError(null);
    provisionallyEnabledRef.current = false;
    onContinue();
  };

  const readyToContinue =
    slackImportQueued || inviteUrl !== null || explicitlyEnabled;

  return (
    <OnboardingLayout
      {...chrome}
      step="team-chat"
      title="Set up Team Chat"
      description="Optional. Invite teammates over GitHub or import from Slack."
      actionComplete={slackImportQueued}
      actionCompleteLabel="Slack imported"
      primaryLabel={readyToContinue ? "Continue" : "Skip"}
      primaryVariant={readyToContinue ? "default" : "outline"}
      primaryBusy={teamBusy}
      onPrimary={readyToContinue ? handleContinue : handleSkip}
      onBack={onBack}
    >
      <TeamChatStep
        connect={connectAccessUrl(configQuery.data?.serverAccess)}
        connectSetup={<PluginSettingsSections pluginId={CONNECT_PLUGIN_ID} />}
        connectSetupOpen={connectSetupOpen}
        workspaceName={effectiveWorkspaceName}
        hasTeam={teamMeQuery.data?.hasTeam === true}
        teamChatEnabled={teamChatEnabled}
        inviteUrl={inviteUrl}
        slackImportQueued={slackImportQueued}
        busy={teamBusy}
        error={teamError}
        onToggleConnectSetup={() => setConnectSetupOpen((open) => !open)}
        onToggleTeamChat={(enabled) => {
          void handleToggleTeamChat(enabled);
        }}
        onWorkspaceNameChange={setWorkspaceNameDraft}
        onEnableTeamChatAndInvite={() => {
          void handleEnableTeamChatAndInvite();
        }}
        onCopyInviteUrl={(url) => void copyToClipboardWithToast(url)}
        onOpenSlackImportNow={() => {
          void handleOpenSlackImportNow();
        }}
      />
      <OnboardingSlackImportDialog
        open={slackDialogOpen}
        onOpenChange={setSlackDialogOpen}
      >
        <PluginOnboardingSettingsSections
          pluginId={TEAM_CHAT_PLUGIN_ID}
          sectionId="slack-import-embedded"
        />
      </OnboardingSlackImportDialog>
    </OnboardingLayout>
  );
}

function AnalyticsStepContainer({
  chrome,
  onOptInFlush,
  onDeclineDiscard,
  onBack,
  onFinish,
}: {
  chrome: StepChrome;
  onOptInFlush: () => void;
  onDeclineDiscard: () => void;
  onBack?: () => void;
  onFinish: (outcome: "completed" | "skipped") => void;
}) {
  const usage = useUsagePrivacy();
  const [pending, setPending] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const reason = usage.data?.product.reason;
  const buildDisabled = reason === "disabled" || reason === "not-configured";

  const handleOptIn = async () => {
    setSaveError(null);

    if (!buildDisabled) {
      setPending(true);

      try {
        await usage.choose("product", true, "onboarding");
        onOptInFlush();
      } catch (error) {
        const message =
          error instanceof Error
            ? error.message
            : "Could not save analytics preference.";

        setSaveError(message);
        captureOnboardingError(error, {
          step: "analytics",
          action: "opt_in",
          failureCode: "consent_save_failed",
        });

        return;
      } finally {
        setPending(false);
      }
    }

    onFinish("completed");
  };

  const handleDecline = async () => {
    if (saveError !== null) {
      onDeclineDiscard();
      onFinish("skipped");

      return;
    }

    setSaveError(null);

    if (!buildDisabled && usage.data?.product.effective === true) {
      setPending(true);

      try {
        await usage.choose("product", false, "onboarding");
      } catch (error) {
        const message =
          error instanceof Error
            ? error.message
            : "Could not save analytics preference.";

        setSaveError(message);
        captureOnboardingError(error, {
          step: "analytics",
          action: "decline",
          failureCode: "consent_save_failed",
        });

        return;
      } finally {
        setPending(false);
      }
    }

    onDeclineDiscard();
    onFinish("skipped");
  };

  return (
    <OnboardingLayout
      {...chrome}
      step="analytics"
      title="Help improve Omnyo"
      description="Optional. Share anonymous usage data so we can make Omnyo better."
      primaryLabel="Share & finish"
      primaryVariant="outline"
      secondaryLabel={saveError !== null ? "Finish anyway" : "Not now"}
      primaryBusy={pending}
      primaryDisabled={pending}
      onPrimary={() => {
        void handleOptIn();
      }}
      onSecondary={() => {
        void handleDecline();
      }}
      onBack={onBack}
    >
      <AnalyticsStep
        buildDisabled={buildDisabled}
        error={saveError ?? usage.error}
      />
    </OnboardingLayout>
  );
}

const INTRO_PLAYED_STORAGE_KEY = "omnyo.onboarding.intro-played";

function readIntroPlayed(): boolean {
  try {
    return window.sessionStorage.getItem(INTRO_PLAYED_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function rememberIntroPlayed(): void {
  try {
    window.sessionStorage.setItem(INTRO_PLAYED_STORAGE_KEY, "1");
  } catch {
    return;
  }
}

export function OnboardingFlow({
  initialStep,
  entry,
  onClose,
}: {
  initialStep: OnboardingStepId;
  entry: OnboardingEntry;
  onClose: () => void;
}) {
  const [step, setStep] = useState<OnboardingStepId>(initialStep);
  const [mode, setMode] = useState<OnboardingMode>("standalone");
  const customized = useAtomValue(customizedAtom);
  const requestPreset = useSetAtom(pendingPresetAtom);
  const [interfaceDetail, setInterfaceDetail] = useAtom(interfaceDetailAtom);

  const [completedSteps, setCompletedSteps] = useState<
    ReadonlySet<OnboardingStepId>
  >(
    () =>
      new Set(
        (readLocalOnboardingProgress()?.completedSteps ??
          []) as OnboardingStepId[],
      ),
  );

  const [startedAt] = useState(
    () => readLocalOnboardingProgress()?.startedAt ?? new Date().toISOString(),
  );

  const [signedInToAccount, setSignedInToAccount] = useState(false);
  const [accountAlreadyConnected, setAccountAlreadyConnected] = useState(false);
  const [storageConfigured, setStorageConfigured] = useState(false);
  const [skillLabels, setSkillLabels] = useState<readonly string[]>([]);

  const [providerSelection, setProviderSelection] = useState<
    Partial<Record<OnboardingProviderId, boolean>>
  >({});

  const [previousStep, setPreviousStep] = useState<OnboardingStepId | null>(
    null,
  );

  const [introPlaying, setIntroPlaying] = useState(
    () => entry === "first_run" && !readIntroPlayed(),
  );

  const [projectDraft, setProjectDraft] = useState<
    readonly OnboardingProjectDraft[]
  >([]);

  const [browserConnected, setBrowserConnected] = useState(false);

  const [scheduledStarters, setScheduledStarters] = useState<ScheduledStarters>(
    {},
  );

  const [contentFeedQueued, setContentFeedQueued] = useState(false);
  const [slackImportQueued, setSlackImportQueued] = useState(false);

  const [teamChatInviteUrl, setTeamChatInviteUrl] = useState<string | null>(
    null,
  );

  const [teamChatExplicitlyEnabled, setTeamChatExplicitlyEnabled] =
    useState(false);

  const teamChatProvisionallyEnabledRef = useRef(false);
  const setPluginEnabled = useSetPluginEnabled();
  const updateSettings = useUpdateGeneralSettings();
  const configQuery = useSystemConfig();
  const navigate = useNavigate();

  useEffect(() => {
    const getServerMode = window.omnyoDesktop?.onboardingAccount?.getServerMode;

    if (!getServerMode) return;
    let active = true;
    void getServerMode()
      .then((serverMode) => {
        if (!active) return;

        if (serverMode.kind === "connect") {
          setAccountAlreadyConnected(true);
        }
      })
      .catch(() => undefined);

    return () => {
      active = false;
    };
  }, []);

  const showStep = (next: OnboardingStepId) => {
    setPreviousStep(step);
    setStep(next);
  };

  useEffect(() => {
    if (entry !== "first_run") return;

    const progress = {
      step,
      completedSteps: [...completedSteps],
      startedAt,
    };

    writeLocalOnboardingProgress(progress);

    const settings = configQuery.data?.generalSettings;

    if (settings === undefined || settings.onboardingCompletedAt !== null) {
      return;
    }

    const timer = setTimeout(() => {
      updateSettings.mutate({
        ...settings,
        onboardingProgress: progress,
      });
    }, 250);

    return () => clearTimeout(timer);

    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [completedSteps, entry, startedAt, step]);

  const navigationProjects = useSidebarNavigation().data?.projects;

  const [projectIdsAtOpen, setProjectIdsAtOpen] =
    useState<ReadonlySet<string> | null>(null);

  if (projectIdsAtOpen === null && navigationProjects !== undefined) {
    setProjectIdsAtOpen(
      new Set(navigationProjects.map((project) => project.id)),
    );
  }

  const primaryHost = usePrimaryHost();
  const hostId = primaryHost?.id ?? null;

  const macosPermissionsQuery = useHostMacosPermissions(hostId, {
    enabled: primaryHost?.status === "connected" && hostId !== null,
  });

  const { refetch: refetchMacosPermissions } = macosPermissionsQuery;

  const handleRecheckMacosPermissions = useCallback(() => {
    void refetchMacosPermissions();
  }, [refetchMacosPermissions]);

  const agentStatesQuery = useSystemProviderStates({
    enabled: hostId !== null,
    poll: false,
    ...(hostId === null ? {} : { hostId }),
  });

  const sessionFunnelRef = useRef(createOnboardingTelemetryBuffer());

  const emitOnboardingEvent = useCallback(
    (event: RecordTelemetryEventRequest) => {
      emitBufferedOnboardingEvent(sessionFunnelRef.current, event);
    },
    [],
  );

  const flushOnboardingHistory = useCallback(() => {
    flushOnboardingTelemetryBuffer(sessionFunnelRef.current);
  }, []);

  const discardOnboardingHistory = useCallback(() => {
    discardOnboardingTelemetryBuffer(sessionFunnelRef.current);
  }, []);

  const agentStates = agentStatesQuery.data?.providers;
  const agentStateRef = useRef<string | null>(null);
  useEffect(() => {
    if (agentStates === undefined && !agentStatesQuery.isError) return;
    const knownStates = agentStatesQuery.isError ? undefined : agentStates;

    const hasUnknown =
      knownStates?.some((state) => state.status === "unknown") ?? true;

    const installed =
      knownStates?.some(
        (state) =>
          state.status !== "not_installed" && state.status !== "unknown",
      ) ?? false;

    const properties = {
      entry,
      agent_installed: installed ? true : hasUnknown ? null : false,
      agent_ready: hasReadyAgent(knownStates)
        ? true
        : hasUnknown
          ? null
          : false,
    };

    const key = JSON.stringify(properties);

    if (agentStateRef.current === key) return;
    agentStateRef.current = key;
    emitOnboardingEvent({ name: "onboarding_agent_state", properties });
  }, [agentStates, agentStatesQuery.isError, emitOnboardingEvent, entry]);
  const startReportedRef = useRef(entry !== "first_run");
  useEffect(() => {
    if (startReportedRef.current || agentStates === undefined) return;
    startReportedRef.current = true;
    emitOnboardingEvent({
      name: "onboarding_started",
      properties: {
        agent_installed: agentStates.some(
          (state) =>
            state.status !== "not_installed" && state.status !== "unknown",
        ),
        agent_ready: hasReadyAgent(agentStates),
      },
    });
  }, [agentStates, emitOnboardingEvent]);
  const reachedStepsRef = useRef(new Set<OnboardingStepId>());
  useEffect(() => {
    if (reachedStepsRef.current.has(step)) return;
    reachedStepsRef.current.add(step);
    emitOnboardingEvent({
      name: "onboarding_step_reached",
      properties: { step, entry },
    });
  }, [emitOnboardingEvent, entry, step]);
  const finishedRef = useRef(false);

  const close = (
    outcome: "completed" | "skipped",
    options: { aborted?: boolean } = {},
  ) => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    const aborted = options.aborted === true;

    if (aborted) {
      setSlackImportQueued(false);
      setTeamChatInviteUrl(null);
      setTeamChatExplicitlyEnabled(false);

      if (teamChatProvisionallyEnabledRef.current) {
        teamChatProvisionallyEnabledRef.current = false;
        void setPluginEnabled(TEAM_CHAT_PLUGIN_ID, false);
      }
    } else {
      teamChatProvisionallyEnabledRef.current = false;
    }

    emitOnboardingEvent({
      name:
        outcome === "completed"
          ? "onboarding_step_completed"
          : "onboarding_step_skipped",
      properties: { step, entry },
    });

    emitOnboardingEvent({
      name: "onboarding_finished",
      properties: {
        outcome: aborted ? "skipped" : "completed",
        entry,
        last_step: step,
      },
    });

    if (!aborted && contentFeedQueued) {
      void navigate(
        getPluginPanelRoutePath({
          pluginId: AUTOMATIONS_PLUGIN_ID,
          path: "automations",
          subPath: "import",
        }),
      );
    }

    onClose();
  };

  const compact = useMediaQuery("(max-width: 640px)");
  const showStage = useMediaQuery("(min-width: 1100px)");
  const [desktopInfo] = useState(getOmnyoDesktopInfo);
  const [browserLogins] = useState(() => browserLoginApi(desktopInfo));
  const windowState = { isFullScreen: useDesktopIsFullScreen() };

  const pluginListQuery = usePluginList({ enabled: true });
  const pluginList = pluginListQuery.data?.plugins;

  const chatImporterEnabled =
    pluginList === undefined
      ? !pluginListQuery.isError
      : pluginList.some(
          (plugin) => plugin.id === CHAT_IMPORTER_PLUGIN_ID && plugin.enabled,
        );

  const pluginEnabled = (pluginId: string) =>
    pluginList?.some((plugin) => plugin.id === pluginId && plugin.enabled) ??
    false;

  const teamChatAvailable =
    pluginList === undefined
      ? !pluginListQuery.isError
      : pluginList.some((plugin) => plugin.id === TEAM_CHAT_PLUGIN_ID);

  const fdaGranted =
    macosPermissionsQuery.data?.fullDiskAccess.status === "granted";

  const steps = onboardingSteps({
    mode,
    accountAlreadyConnected,
    fullDiskAccessGranted:
      fdaGranted &&
      step !== "permissions" &&
      !completedSteps.has("permissions"),
    browserAlreadyConnected:
      browserConnected && step !== "browser" && !completedSteps.has("browser"),
    macosPermissions:
      desktopInfo?.platform === "macos" ||
      macosPermissionsQuery.data?.platform === "darwin",
    browserLogins: browserLogins !== null,
    chatImporterEnabled,
    automationsEnabled: pluginEnabled(AUTOMATIONS_PLUGIN_ID),
    teamChatAvailable,
    signedInToAccount,
    slackImported: slackImportQueued && step !== "team-chat",
  });

  const chrome: StepChrome = {
    compact,
    entry,
    reserveMacosTrafficLights: shouldReserveMacosTrafficLights({
      desktopInfo,
      windowState,
    }),
    steps,
    previousStep,
    onSelectStep: showStep,
    onSkipAll: () => close("skipped", { aborted: true }),
  };

  const autoSkippedRef = useRef(new Set<OnboardingStepId>());
  useEffect(() => {
    if (
      steps.length === 0 ||
      steps.some((candidate) => candidate.id === step)
    ) {
      return;
    }

    if (!autoSkippedRef.current.has(step)) {
      autoSkippedRef.current.add(step);
      emitOnboardingEvent({
        name: "onboarding_step_auto_skipped",
        properties: { step, entry },
      });
    }

    const fallback =
      adjacentOnboardingStep({ steps, step, direction: 1 }) ?? steps[0]?.id;

    if (fallback !== undefined && fallback !== step) {
      showStep(fallback);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entry, step, steps]);

  const previousVisibleStep = adjacentOnboardingStep({
    steps,
    step,
    direction: -1,
  });

  const handleBack =
    previousVisibleStep !== null
      ? () => showStep(previousVisibleStep)
      : undefined;

  const goTo = (direction: 1 | -1) => () => {
    const next = adjacentOnboardingStep({ steps, step, direction });

    if (next !== null) showStep(next);
  };

  const advance = (outcome: "completed" | "skipped") => () => {
    if (outcome === "completed") {
      setCompletedSteps((current) => new Set(current).add(step));
    }

    emitOnboardingEvent({
      name:
        outcome === "completed"
          ? "onboarding_step_completed"
          : "onboarding_step_skipped",
      properties: { step, entry },
    });
    goTo(1)();
  };

  const stepContent = () => {
    switch (step) {
      case "account":
        return (
          <AccountStep
            chrome={chrome}
            onGitHubSignedIn={() => setSignedInToAccount(true)}
            onSignedInStandalone={() => {
              setSignedInToAccount(true);
              advance("completed")();
            }}
            onLinkedRemote={(nextMode) => {
              setSignedInToAccount(true);
              setAccountAlreadyConnected(true);
              setMode(nextMode);
              setCompletedSteps((current) => new Set(current).add("account"));

              const nextSteps = onboardingSteps({
                mode: nextMode,
                accountAlreadyConnected: true,
                fullDiskAccessGranted: fdaGranted,
                browserAlreadyConnected: browserConnected,
                macosPermissions:
                  desktopInfo?.platform === "macos" ||
                  macosPermissionsQuery.data?.platform === "darwin",
                browserLogins: browserLogins !== null,
                chatImporterEnabled,
                automationsEnabled: pluginEnabled(AUTOMATIONS_PLUGIN_ID),
                teamChatAvailable,
                signedInToAccount: true,
                slackImported: slackImportQueued,
              });

              const target = nextSteps[0]?.id ?? "interface";
              showStep(target);
            }}
            onContinueStandalone={advance(
              signedInToAccount ? "completed" : "skipped",
            )}
            onActionTelemetry={(action, outcome, failureCode) => {
              emitOnboardingEvent({
                name: "onboarding_action",
                properties: {
                  step: "account",
                  action,
                  outcome,
                  ...(failureCode ? { failure_code: failureCode } : {}),
                },
              });
            }}
          />
        );
      case "agent":
        return (
          <AgentStepContainer
            chrome={chrome}
            entry={entry}
            hostId={hostId}
            hostName={primaryHost?.name ?? null}
            providerSelection={providerSelection}
            onProviderSelectionChange={(id, enabled) =>
              setProviderSelection((current) => ({ ...current, [id]: enabled }))
            }
            onEmitEvent={emitOnboardingEvent}
            onBack={handleBack}
            onContinue={(ready) => advance(ready ? "completed" : "skipped")()}
          />
        );
      case "interface":
        return (
          <InterfaceStep
            chrome={chrome}
            value={interfaceDetail}
            onChange={(next) => {
              if (customized) requestPreset(next);
              else setInterfaceDetail(next);
            }}
            onBack={handleBack}
            onContinue={advance("completed")}
          />
        );
      case "permissions":
        return (
          <OnboardingPermissionsStep
            chrome={chrome}
            hostId={hostId}
            permissions={macosPermissionsQuery.data ?? null}
            checking={macosPermissionsQuery.isFetching}
            onRecheck={handleRecheckMacosPermissions}
            onBack={handleBack}
            onContinue={advance("completed")}
            onSkip={advance("skipped")}
          />
        );
      case "projects":
        return (
          <ProjectsStepContainer
            chrome={chrome}
            hostId={hostId}
            projectIdsAtOpen={projectIdsAtOpen}
            onBack={handleBack}
            onContinue={advance("completed")}
            onSkip={advance("skipped")}
            onDraftChange={setProjectDraft}
          />
        );
      case "chats":
        return (
          <ChatsStepContainer
            chrome={chrome}
            onBack={handleBack}
            onContinue={advance("completed")}
            onSkip={advance("skipped")}
          />
        );
      case "browser":
        return browserLogins === null ? null : (
          <OnboardingBrowserStep
            chrome={chrome}
            browser={browserLogins}
            permissionNote={
              desktopInfo?.platform === "macos"
                ? "If macOS asks, choose Always Allow so Omnyo stays in sync."
                : null
            }
            onBack={handleBack}
            onContinue={advance("completed")}
            onSkip={advance("skipped")}
            onConnectedChange={setBrowserConnected}
          />
        );
      case "storage":
        return (
          <StorageStep
            chrome={chrome}
            storagePluginEnabled={pluginEnabled(STORAGE_RETENTION_PLUGIN_ID)}
            isMacos={desktopInfo?.platform === "macos"}
            onOpenSpotlight={
              desktopInfo?.platform === "macos" &&
              window.omnyoDesktop?.browser?.openMacosSpotlightSettings
                ? () =>
                    window.omnyoDesktop?.browser?.openMacosSpotlightSettings?.()
                : undefined
            }
            onBack={handleBack}
            onSkip={advance("skipped")}
            onContinue={() => {
              if (pluginEnabled(STORAGE_RETENTION_PLUGIN_ID)) {
                setStorageConfigured(true);
              }

              advance("completed")();
            }}
          />
        );
      case "plugins":
        return (
          <PluginsStepContainer
            chrome={chrome}
            onBack={handleBack}
            onContinue={advance("completed")}
          />
        );
      case "skills":
        return (
          <RecommendedSkillsStep
            chrome={chrome}
            hostId={primaryHost?.status === "connected" ? hostId : null}
            onBack={handleBack ?? (() => undefined)}
            onContinue={() => {
              setSkillLabels(["Poteto Mode", "RTK"]);
              advance("completed")();
            }}
            onSkip={advance("skipped")}
          />
        );
      case "automations":
        return (
          <AutomationsStepContainer
            chrome={chrome}
            hostId={hostId}
            scheduled={scheduledStarters}
            contentFeedQueued={contentFeedQueued}
            sentryEnabled={pluginEnabled(SENTRY_PLUGIN_ID)}
            accountPoolEnabled={pluginEnabled("account-pool")}
            onScheduledChange={setScheduledStarters}
            onContentFeedQueuedChange={setContentFeedQueued}
            onBack={handleBack}
            onContinue={advance(
              Object.keys(scheduledStarters).length > 0 || contentFeedQueued
                ? "completed"
                : "skipped",
            )}
          />
        );
      case "devices":
        return (
          <DevicesStepContainer
            chrome={chrome}
            hostId={hostId}
            onBack={handleBack}
            onContinue={advance("completed")}
          />
        );
      case "team-chat":
        return (
          <TeamChatStepContainer
            chrome={chrome}
            slackImportQueued={slackImportQueued}
            inviteUrl={teamChatInviteUrl}
            explicitlyEnabled={teamChatExplicitlyEnabled}
            provisionallyEnabledRef={teamChatProvisionallyEnabledRef}
            onSlackImportQueuedChange={setSlackImportQueued}
            onInviteUrlChange={setTeamChatInviteUrl}
            onExplicitlyEnabledChange={setTeamChatExplicitlyEnabled}
            onBack={handleBack}
            onContinue={advance("completed")}
            onSkip={advance("skipped")}
          />
        );
      case "analytics":
        return (
          <AnalyticsStepContainer
            chrome={chrome}
            onOptInFlush={flushOnboardingHistory}
            onDeclineDiscard={discardOnboardingHistory}
            onBack={handleBack}
            onFinish={(outcome) => close(outcome, { aborted: false })}
          />
        );
    }
  };

  return (
    <>
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">{stepContent()}</div>
        {showStage && !compact ? (
          <OnboardingStageContainer
            className="w-[46%] shrink-0"
            step={step}
            completedSteps={completedSteps}
            interfaceDetail={interfaceDetail}
            fullDiskAccessGranted={fdaGranted}
            storageConfigured={storageConfigured}
            skillLabels={skillLabels}
            teamChatReady={
              slackImportQueued ||
              teamChatInviteUrl !== null ||
              teamChatExplicitlyEnabled
            }
            hostId={hostId}
            hostName={primaryHost?.name ?? null}
            projectDraft={projectDraft}
            browserConnected={browserConnected}
            scheduled={ONBOARDING_STARTERS.flatMap((starter) =>
              scheduledStarters[starter.id] === undefined
                ? []
                : [
                    {
                      id: starter.id,
                      name: starter.name,
                      scheduleLabel: starter.scheduleLabel,
                    },
                  ],
            )}
          />
        ) : null}
      </div>
      {introPlaying ? (
        <OnboardingIntro
          onDone={() => {
            rememberIntroPlayed();
            setIntroPlaying(false);
          }}
        />
      ) : null}
    </>
  );
}
