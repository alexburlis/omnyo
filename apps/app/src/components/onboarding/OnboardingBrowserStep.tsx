import { useEffect, useReducer, useRef } from "react";
import {
  COOKIE_SYNC_FAILURE_COPY,
  type OmnyoDesktopApi,
  type OmnyoDesktopBrowserApi,
  type OmnyoDesktopBrowserCookieSyncStatus,
} from "@omnyo/desktop-contract";
import {
  recommendedCandidate,
  sourceKey,
  syncCandidates,
  type SyncCandidate,
} from "@/components/settings/browser-import-wizard";
import { appToast } from "@/components/ui/app-toast";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { captureOnboardingError } from "@/lib/web-error-reporting";
import {
  BrowserStep,
  OnboardingLayout,
  type OnboardingStepChrome,
} from "./OnboardingViews";

export type BrowserLoginApi = OmnyoDesktopBrowserApi &
  Required<
    Pick<
      OmnyoDesktopBrowserApi,
      "listImportSources" | "configureCookieSync" | "cookieSyncStatus"
    >
  >;

export function browserLoginApi(
  desktopInfo: OmnyoDesktopApi | null,
): BrowserLoginApi | null {
  const browser = desktopInfo?.browser;

  if (
    (desktopInfo?.platform !== "macos" && desktopInfo?.platform !== "linux") ||
    !browser?.listImportSources ||
    !browser.configureCookieSync ||
    !browser.cookieSyncStatus
  )
    return null;

  return {
    ...browser,
    listImportSources: browser.listImportSources,
    configureCookieSync: browser.configureCookieSync,
    cookieSyncStatus: browser.cookieSyncStatus,
  };
}

type OnboardingBrowserActivity =
  | { kind: "idle"; error: string | null; failedConnect: boolean }
  | { kind: "connecting"; failedConnect: boolean }
  | { kind: "skipping"; failedConnect: boolean };

type OnboardingBrowserStepState =
  | { kind: "loading" }
  | { kind: "error" }
  | {
      kind: "ready";
      candidates: SyncCandidate[];
      recommended: SyncCandidate | null;
      syncing: OmnyoDesktopBrowserCookieSyncStatus["source"];
      chosenKey: string | null;
      activity: OnboardingBrowserActivity;
    };

type OnboardingBrowserStepAction =
  | {
      type: "loaded";
      candidates: SyncCandidate[];
      recommended: SyncCandidate | null;
      syncing: OmnyoDesktopBrowserCookieSyncStatus["source"];
    }
  | { type: "load-failed" }
  | { type: "select-source"; key: string }
  | { type: "connect-started" }
  | { type: "connect-failed"; message: string }
  | {
      type: "connect-settled";
      syncing?: OmnyoDesktopBrowserCookieSyncStatus["source"];
    }
  | { type: "skip-started" }
  | { type: "skip-failed"; message: string };

const INITIAL_ONBOARDING_BROWSER_STATE: OnboardingBrowserStepState = {
  kind: "loading",
};

function onboardingBrowserReducer(
  state: OnboardingBrowserStepState,
  action: OnboardingBrowserStepAction,
): OnboardingBrowserStepState {
  switch (action.type) {
    case "loaded":
      return {
        kind: "ready",
        candidates: action.candidates,
        recommended: action.recommended,
        syncing: action.syncing,
        chosenKey: null,
        activity: { kind: "idle", error: null, failedConnect: false },
      };

    case "load-failed":
      return { kind: "error" };

    case "select-source":
      if (state.kind !== "ready") {
        return state;
      }

      return {
        ...state,
        chosenKey: action.key,
        activity:
          state.activity.kind === "idle"
            ? { ...state.activity, error: null }
            : state.activity,
      };

    case "connect-started":
      if (state.kind !== "ready" || state.activity.kind !== "idle") {
        return state;
      }

      return {
        ...state,
        activity: {
          kind: "connecting",
          failedConnect: state.activity.failedConnect,
        },
      };

    case "connect-failed":
      if (state.kind !== "ready") {
        return state;
      }

      return {
        ...state,
        activity: {
          kind: "idle",
          error: action.message,
          failedConnect: true,
        },
      };

    case "connect-settled":
      if (state.kind !== "ready" || state.activity.kind !== "connecting") {
        return state;
      }

      return {
        ...state,
        syncing: action.syncing ?? state.syncing,
        activity: {
          kind: "idle",
          error: null,
          failedConnect: false,
        },
      };

    case "skip-started":
      if (state.kind !== "ready" || state.activity.kind !== "idle") {
        return state;
      }

      return {
        ...state,
        activity: {
          kind: "skipping",
          failedConnect: state.activity.failedConnect,
        },
      };

    case "skip-failed":
      if (state.kind !== "ready") {
        return state;
      }

      return {
        ...state,
        activity: {
          kind: "idle",
          error: action.message,
          failedConnect: state.activity.failedConnect,
        },
      };
  }
}

export function OnboardingBrowserStep({
  chrome,
  browser,
  permissionNote,
  onBack,
  onContinue,
  onSkip,
  onConnectedChange,
}: {
  chrome: OnboardingStepChrome;
  browser: BrowserLoginApi;
  permissionNote: string | null;
  onBack?: () => void;
  onContinue: () => void;
  onSkip: () => void;
  onConnectedChange: (connected: boolean) => void;
}) {
  const [state, dispatch] = useReducer(
    onboardingBrowserReducer,
    INITIAL_ONBOARDING_BROWSER_STATE,
  );

  useEffect(() => {
    let active = true;
    Promise.all([browser.listImportSources(), browser.cookieSyncStatus()])
      .then(([listing, status]) => {
        if (!active) return;
        const candidates = syncCandidates(listing.sources);
        dispatch({
          type: "loaded",
          candidates,
          recommended: recommendedCandidate(
            candidates,
            listing.recommended ?? null,
          ),
          syncing: status.source,
        });
      })
      .catch(() => {
        if (active) dispatch({ type: "load-failed" });
      });

    return () => {
      active = false;
    };
  }, [browser]);

  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;

    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const ready = state.kind === "ready" ? state : null;
  const chosenKey = ready?.chosenKey ?? null;
  const pending = ready !== null && ready.activity.kind !== "idle";

  const failedConnect = ready !== null && ready.activity.failedConnect;

  const error =
    ready !== null && ready.activity.kind === "idle"
      ? ready.activity.error
      : null;

  const syncingKey = ready?.syncing ? sourceKey(ready.syncing) : null;
  const selectedKey = chosenKey ?? syncingKey ?? ready?.recommended?.key;

  const selected =
    ready === null
      ? null
      : (ready.candidates.find((candidate) => candidate.key === selectedKey) ??
        ready.candidates[0] ??
        null);

  const connected =
    selected !== null && syncingKey === selected.key && !failedConnect;

  useEffect(() => onConnectedChange(connected), [connected, onConnectedChange]);

  const connect = () => {
    if (selected === null || state.kind !== "ready" || pending) return;
    dispatch({ type: "connect-started" });
    browser
      .configureCookieSync(selected.source)
      .then((status) => {
        if (!isMountedRef.current) return;

        if (status.lastRun?.ok === false) {
          dispatch({
            type: "connect-failed",
            message: COOKIE_SYNC_FAILURE_COPY[status.lastRun.reason],
          });

          return;
        }

        dispatch({
          type: "connect-settled",
          syncing: status.source ?? selected.source,
        });
        onConnectedChange(true);
        onContinue();
      })
      .catch((error: unknown) => {
        if (!isMountedRef.current) return;

        captureOnboardingError(error, {
          step: "browser",
          action: "connect_browser",
          failureCode: "connect_failed",
        });
        dispatch({
          type: "connect-failed",
          message: `Could not connect ${selected.browserName}.`,
        });
      });
  };

  const skip = () => {
    if (state.kind !== "ready") {
      onSkip();

      return;
    }

    if (!failedConnect) {
      onSkip();

      return;
    }

    if (pending) return;
    dispatch({ type: "skip-started" });
    browser
      .configureCookieSync(null)
      .then(() => {
        if (isMountedRef.current) onSkip();
      })
      .catch((error: unknown) => {
        if (isMountedRef.current) {
          captureOnboardingError(error, {
            step: "browser",
            action: "skip_browser",
            failureCode: "skip_failed",
          });
          appToast.error(
            "Could not turn off login sync. You can change it later in Settings.",
          );
          dispatch({
            type: "skip-failed",
            message: "Could not turn off login sync.",
          });
          onSkip();
        }
      });
  };

  const connectLabel =
    selected === null
      ? "Connect"
      : failedConnect
        ? "Try again"
        : chrome.compact
          ? "Connect"
          : `Connect ${selected.browserName}`;

  return (
    <OnboardingLayout
      {...chrome}
      step="browser"
      title="Use your browser's logins"
      description="Stay signed in to your sites. Logins stay on this computer."
      actionComplete={connected}
      actionCompleteLabel="Browser connected"
      primaryLabel={connected ? "Continue" : "Skip"}
      primaryVariant={connected ? "default" : "outline"}
      primaryBusy={pending}
      primaryDisabled={pending}
      onPrimary={connected ? onContinue : skip}
      onBack={onBack}
    >
      <div className="flex flex-col gap-3">
        <BrowserStep
          loading={state.kind === "loading"}
          note={permissionNote}
          selected={selected}
          choices={ready?.candidates ?? []}
          selectedIsDefault={
            selected !== null && selected.key === ready?.recommended?.key
          }
          connected={connected}
          error={
            state.kind === "error"
              ? "Could not check the browsers on this computer."
              : error
          }
          disabled={pending}
          onSelect={(key) => {
            dispatch({ type: "select-source", key });
          }}
        />
        {selected !== null && !connected ? (
          <div>
            <Button
              type="button"
              disabled={pending || state.kind === "loading"}
              onClick={connect}
            >
              {pending ? (
                <Icon name="Spinner" aria-hidden className="animate-spin" />
              ) : null}
              {connectLabel}
            </Button>
          </div>
        ) : null}
      </div>
    </OnboardingLayout>
  );
}
