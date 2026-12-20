import {
  Suspense,
  lazy,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  UNSAFE_LocationContext as RouterLocationContext,
  UNSAFE_NavigationContext as RouterNavigationContext,
} from "react-router-dom";
import { useSetAtom } from "jotai";
import { persistAppBootCacheNow } from "@/lib/app-boot";
import { interfaceDetailPreferenceAtom } from "@/lib/interface-detail";
import { useUpdateGeneralSettings } from "@/hooks/mutations/settings-mutations";
import { usePluginList } from "@/hooks/queries/plugin-settings-queries";
import { useSystemConfig } from "@/hooks/queries/system-queries";
import { getSettingsRoutePath } from "@/lib/route-paths";
import {
  TEAM_CHAT_PLUGIN_ID,
  TEAM_CHAT_ROUTE_PATH,
  useTeamMe,
  useUpdateTeamMe,
} from "@/lib/team";
import { ONBOARDING_STEPS, type OnboardingStepId } from "./onboarding-model";
import {
  clearLocalOnboardingProgress,
  clearOnboardingSeen,
  readLocalOnboardingProgress,
  readOnboardingSeen,
  rememberOnboardingSeen,
} from "./onboarding-progress";

const OnboardingFlow = lazy(() =>
  import("./OnboardingFlow").then((module) => ({
    default: module.OnboardingFlow,
  })),
);

const ONBOARDING_SCREEN_CLASS =
  "flex h-dvh w-full flex-col bg-background pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[var(--omnyo-effective-safe-bottom,var(--omnyo-safe-area-bottom,env(safe-area-inset-bottom)))] pl-[env(safe-area-inset-left)]";

function OnboardingLoading({
  error,
  onRetry,
  onContinueAnyway,
}: {
  error?: boolean;
  onRetry?: () => void;
  onContinueAnyway?: () => void;
}) {
  return (
    <div className={ONBOARDING_SCREEN_CLASS}>
      <div className="m-auto flex flex-col items-center gap-3 text-center">
        <p role="status" className="text-sm text-muted-foreground">
          {error ? "Could not load setup progress." : "Opening Omnyo…"}
        </p>
        {error && (onRetry || onContinueAnyway) ? (
          <div className="flex items-center gap-2">
            {onRetry ? (
              <button
                type="button"
                onClick={onRetry}
                className="rounded-md border border-border px-3 py-1.5 text-xs font-medium text-foreground hover:bg-muted"
              >
                Try again
              </button>
            ) : null}
            {onContinueAnyway ? (
              <button
                type="button"
                onClick={onContinueAnyway}
                className="rounded-md border border-transparent px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                Open Omnyo anyway
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

export function OnboardingGate({ children }: { children: ReactNode }) {
  const configQuery = useSystemConfig();
  const teamMeQuery = useTeamMe();
  const pluginListQuery = usePluginList({ enabled: true });
  const updateSettings = useUpdateGeneralSettings();
  const updateTeamMe = useUpdateTeamMe();
  const routerLocation = useContext(RouterLocationContext);
  const routerNavigation = useContext(RouterNavigationContext);
  const [firstRunClosed, setFirstRunClosed] = useState(false);
  const [bypassedStartupError, setBypassedStartupError] = useState(false);
  const [seenBefore] = useState(readOnboardingSeen);
  const [localProgress] = useState(readLocalOnboardingProgress);
  const memberCompletedSentRef = useRef(false);
  const memberRedirectedRef = useRef(false);

  const teamMe = teamMeQuery.data;
  const isMember = teamMe !== undefined && teamMe.role !== "owner";
  const memberNeedsFirstRun = isMember && teamMe.onboardingCompletedAt === null;

  const teamChatDisabled =
    pluginListQuery.data !== undefined &&
    !pluginListQuery.data.plugins.some(
      (plugin) => plugin.id === TEAM_CHAT_PLUGIN_ID && plugin.enabled,
    );

  useEffect(() => {
    if (!isMember || !memberNeedsFirstRun) return;
    rememberOnboardingSeen();

    if (!memberCompletedSentRef.current) {
      memberCompletedSentRef.current = true;
      updateTeamMe.mutate({ onboardingCompleted: true });
    }

    if (!memberRedirectedRef.current && routerNavigation?.navigator) {
      const currentPath = routerLocation?.location.pathname ?? "/";

      if (
        !currentPath.startsWith("/plugins/team-chat") &&
        !currentPath.startsWith("/settings")
      ) {
        memberRedirectedRef.current = true;
        routerNavigation.navigator.replace(
          teamChatDisabled
            ? getSettingsRoutePath("machines")
            : TEAM_CHAT_ROUTE_PATH,
        );
      }
    }
  }, [
    isMember,
    memberNeedsFirstRun,
    routerLocation?.location.pathname,
    routerNavigation,
    teamChatDisabled,
    updateTeamMe,
  ]);

  const settings = configQuery.data?.generalSettings;
  const completedAt = settings?.onboardingCompletedAt;
  const setInterfaceDetail = useSetAtom(interfaceDetailPreferenceAtom);

  const firstSetup = isMember
    ? memberNeedsFirstRun
    : !(teamMe === undefined && teamMeQuery.isFetching) && completedAt === null;

  useEffect(() => {
    if (firstSetup && !seenBefore)
      setInterfaceDetail((saved) => saved ?? "minimalist");
  }, [firstSetup, seenBefore, setInterfaceDetail]);
  useEffect(() => {
    if (typeof completedAt === "string") {
      clearLocalOnboardingProgress();
      rememberOnboardingSeen();
    } else if (completedAt === null) {
      clearOnboardingSeen();
    }
  }, [completedAt]);

  if (firstRunClosed && typeof completedAt === "string") {
    setFirstRunClosed(false);
  }

  if (isMember) {
    return children;
  }

  const hasSavedProgress = localProgress !== null;

  const couldShowFirstRun =
    (hasSavedProgress || !seenBefore) &&
    (settings === undefined ||
      (settings.onboardingCompletedAt === null && !firstRunClosed));

  if (couldShowFirstRun && teamMe === undefined && teamMeQuery.isFetching) {
    return <OnboardingLoading />;
  }

  if (settings === undefined) {
    if (hasSavedProgress && !bypassedStartupError) {
      const failed = configQuery.isError || configQuery.failureCount > 0;

      return (
        <OnboardingLoading
          error={failed}
          onRetry={failed ? () => void configQuery.refetch() : undefined}
          onContinueAnyway={
            failed ? () => setBypassedStartupError(true) : undefined
          }
        />
      );
    }

    return seenBefore ||
      bypassedStartupError ||
      configQuery.isError ||
      configQuery.failureCount > 0 ? (
      children
    ) : (
      <OnboardingLoading />
    );
  }

  const firstRun = settings.onboardingCompletedAt === null && !firstRunClosed;

  if (!firstRun) return children;

  const restoredProgress = settings.onboardingProgress ?? localProgress;
  const candidateStep = restoredProgress?.step;

  const restoredStep: OnboardingStepId = ONBOARDING_STEPS.some(
    (entry) => entry.id === candidateStep,
  )
    ? (candidateStep as OnboardingStepId)
    : "account";

  return (
    <Suspense fallback={<OnboardingLoading />}>
      <div className={ONBOARDING_SCREEN_CLASS}>
        <OnboardingFlow
          initialStep={restoredStep}
          entry={seenBefore && !hasSavedProgress ? "replay" : "first_run"}
          onClose={() => {
            setFirstRunClosed(true);
            clearLocalOnboardingProgress();
            rememberOnboardingSeen();
            updateSettings.mutate(
              {
                ...settings,
                onboardingCompletedAt: new Date().toISOString(),
                onboardingProgress: null,
              },
              {
                onSuccess: () => {
                  persistAppBootCacheNow();
                },
                onError: () => {
                  setFirstRunClosed(false);
                },
              },
            );
          }}
        />
      </div>
    </Suspense>
  );
}
