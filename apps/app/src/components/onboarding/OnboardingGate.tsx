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

const OnboardingFlow = lazy(() =>
  import("./OnboardingFlow").then((module) => ({
    default: module.OnboardingFlow,
  })),
);

const ONBOARDING_SEEN_STORAGE_KEY = "omnyo.onboarding.seen";

const ONBOARDING_SCREEN_CLASS =
  "flex h-dvh w-full flex-col bg-background pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[var(--omnyo-effective-safe-bottom,var(--omnyo-safe-area-bottom,env(safe-area-inset-bottom)))] pl-[env(safe-area-inset-left)]";

function OnboardingLoading() {
  return (
    <div className={ONBOARDING_SCREEN_CLASS}>
      <p role="status" className="m-auto text-sm text-muted-foreground">
        Opening Omnyo…
      </p>
    </div>
  );
}

function readOnboardingSeen(): boolean {
  try {
    return window.localStorage.getItem(ONBOARDING_SEEN_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function rememberOnboardingSeen(): void {
  try {
    window.localStorage.setItem(ONBOARDING_SEEN_STORAGE_KEY, "1");
  } catch {
    return;
  }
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
  const [seenBefore] = useState(readOnboardingSeen);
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
    if (typeof completedAt === "string") rememberOnboardingSeen();
  }, [completedAt]);

  if (firstRunClosed && typeof completedAt === "string") {
    setFirstRunClosed(false);
  }

  if (isMember) {
    return children;
  }

  const couldShowFirstRun =
    !seenBefore &&
    (settings === undefined ||
      (settings.onboardingCompletedAt === null && !firstRunClosed));

  if (couldShowFirstRun && teamMe === undefined && teamMeQuery.isFetching) {
    return <OnboardingLoading />;
  }

  if (settings === undefined) {
    return seenBefore || configQuery.isError || configQuery.failureCount > 0 ? (
      children
    ) : (
      <OnboardingLoading />
    );
  }

  const firstRun = settings.onboardingCompletedAt === null && !firstRunClosed;

  if (!firstRun) return children;

  return (
    <Suspense fallback={<OnboardingLoading />}>
      <div className={ONBOARDING_SCREEN_CLASS}>
        <OnboardingFlow
          initialStep="agent"
          entry={seenBefore ? "replay" : "first_run"}
          onClose={() => {
            setFirstRunClosed(true);
            updateSettings.mutate(
              {
                ...settings,
                onboardingCompletedAt: new Date().toISOString(),
              },
              {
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
