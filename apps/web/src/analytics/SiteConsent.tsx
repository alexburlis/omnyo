import { useRouterState } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

import {
  ConsentBanner,
  type ConsentChoice,
} from "../components/consent/ConsentBanner";
import {
  browserObjects,
  type ConsentDefault,
} from "../components/consent/consent-region";
import { watchConsentWithdrawal } from "../components/consent/consent-withdrawal";
import { startBrowserErrors, stopBrowserErrors } from "./browser-errors";
import { CONSENT_CHANNEL } from "./config";
import {
  consentGrants,
  loadConsentDefault,
  removePosthogStorage,
  savePurposeChoices,
  storedChoice,
  type ConsentGrants,
} from "./consent";
import { sendSiteUsage, siteRoute, stopSiteUsage } from "./usage";

const NO_GRANTS: ConsentGrants = { analytics: false, diagnostics: false };

const SETTINGS_TRIGGER = "[data-cookie-settings]";

function stopOptionalTools(): void {
  stopSiteUsage();
  stopBrowserErrors();
}

function focusDialog(): void {
  requestAnimationFrame(() => {
    document
      .querySelector<HTMLElement>("[data-consent-dialog]")
      ?.focus({ preventScroll: true });
  });
}

interface SiteConsentState {
  saved: ConsentChoice | null;
  regionDefault: ConsentDefault;
  granted: ConsentGrants;
  objecting: boolean;
  banner: { kind: "closed" } | { kind: "open"; failed: boolean };
  pageHasControl: boolean;
}

export function SiteConsent() {
  const [state, setState] = useState<SiteConsentState>({
    saved: null,
    regionDefault: null,
    granted: NO_GRANTS,
    objecting: false,
    banner: { kind: "closed" },
    pageHasControl: true,
  });

  const opener = useRef<HTMLElement | null>(null);

  const pathname = useRouterState({
    select: (routerState) => routerState.location.pathname,
  });

  const changeOpen = (next: boolean) => {
    setState((current) => ({
      ...current,
      banner: next
        ? {
            kind: "open",
            failed:
              current.banner.kind === "open" ? current.banner.failed : false,
          }
        : { kind: "closed" },
    }));

    if (next) return;
    const target = opener.current;
    opener.current = null;

    if (target?.isConnected === true)
      requestAnimationFrame(() => target.focus({ preventScroll: true }));
  };

  useEffect(() => {
    const pageHasControl = document.querySelector(SETTINGS_TRIGGER) !== null;
    setState((current) =>
      current.pageHasControl === pageHasControl
        ? current
        : { ...current, pageHasControl },
    );
  }, [pathname]);

  useEffect(() => {
    const choice = storedChoice();
    const current = consentGrants();
    const objecting = browserObjects();

    setState((prev) => ({
      ...prev,
      saved: choice,
      granted: current,
      objecting,
    }));

    removePosthogStorage();

    if (choice !== null) return;
    let disposed = false;

    void loadConsentDefault().then((value) => {
      if (disposed) return;

      setState((prev) => ({
        ...prev,
        regionDefault: value,
        banner:
          prev.banner.kind === "open"
            ? prev.banner
            : value === null
              ? { kind: "open", failed: false }
              : { kind: "closed" },
      }));
    });

    return () => {
      disposed = true;
    };
  }, []);

  useEffect(() => {
    if (!state.granted.analytics && !state.granted.diagnostics) return;

    if (state.granted.diagnostics) startBrowserErrors();

    const stopWatching = watchConsentWithdrawal({
      channelName: CONSENT_CHANNEL,
      isAccepted: () => {
        const now = consentGrants();

        return (
          (!state.granted.analytics || now.analytics) &&
          (!state.granted.diagnostics || now.diagnostics)
        );
      },
      onWithdraw: () => {
        const now = consentGrants();

        if (!now.analytics) stopSiteUsage();

        if (!now.diagnostics) stopBrowserErrors();

        setState((prev) => ({
          ...prev,
          granted: now,
          saved: storedChoice(),
          objecting: browserObjects(),
        }));
      },
    });

    return () => {
      stopWatching();
    };
  }, [state.granted]);

  useEffect(() => {
    const openFromPage = (event: MouseEvent) => {
      if (!(event.target instanceof Element)) return;
      const control = event.target.closest(SETTINGS_TRIGGER);

      if (control === null) return;
      event.preventDefault();
      opener.current = control instanceof HTMLElement ? control : null;
      changeOpen(true);
      focusDialog();
    };

    document.addEventListener("click", openFromPage);

    return () => document.removeEventListener("click", openFromPage);
  }, []);

  useEffect(() => {
    if (state.granted.analytics)
      sendSiteUsage({ name: "route_view", route: siteRoute(pathname) });
  }, [pathname, state.granted.analytics]);

  const save = (next: ConsentGrants) => {
    const withdrew =
      (state.granted.analytics && !next.analytics) ||
      (state.granted.diagnostics && !next.diagnostics);

    try {
      savePurposeChoices(next);
    } catch {
      stopOptionalTools();
      setState((prev) => ({
        ...prev,
        granted: NO_GRANTS,
        banner: { kind: "open", failed: true },
      }));

      return;
    }

    if (withdrew) {
      if (!next.analytics) stopSiteUsage();

      if (!next.diagnostics) stopBrowserErrors();
    }

    setState((prev) => ({
      ...prev,
      saved: storedChoice(),
      granted: consentGrants(),
      banner: { kind: "closed" },
    }));

    const target = opener.current;
    opener.current = null;

    if (target?.isConnected === true)
      requestAnimationFrame(() => target.focus({ preventScroll: true }));
  };

  return (
    <ConsentBanner
      key={`${state.granted.analytics}:${state.granted.diagnostics}`}
      choice={
        state.saved ?? (state.regionDefault === "rejected" ? "rejected" : null)
      }
      open={state.banner.kind === "open"}
      onOpenChange={changeOpen}
      classes={
        state.pageHasControl ? { trigger: "omnyo-consent-page-control" } : {}
      }
      onChoose={(value) =>
        save({
          analytics: value === "accepted",
          diagnostics: value === "accepted",
        })
      }
      labels={{
        region: "Cookie settings",
        settings: "Cookie settings",
        reject: "Reject all",
        accept: "Accept all",
        close: "Close cookie settings",
      }}
      status={
        state.objecting
          ? "Your browser asks sites not to track you, so these stay off."
          : undefined
      }
      description="Burlis Management GmbH would like to count use of this website and receive browser error reports. With usage analytics, we also get an email with the file and time when you click a homepage download. No visitor ID or search text. The site works the same either way."
      error={
        state.banner.kind === "open" && state.banner.failed
          ? "Your choice couldn’t be saved. Allow cookies for this site and try again."
          : undefined
      }
      links={
        <>
          <a href="/privacy">Privacy</a>
          <a href="/cookies">Cookies</a>
        </>
      }
      preferences={{
        label: "Choose purposes",
        save: "Save choices",
        onSave: (values) =>
          save({
            analytics: values.analytics === true,
            diagnostics: values.diagnostics === true,
          }),
        purposes: [
          {
            id: "analytics",
            label: "Usage analytics",
            enabled: state.granted.analytics,
            description:
              "Counts page sections, download clicks, result-count ranges and interest in kinds of public listings. PostHog EU receives totals. Homepage download clicks can email us the file and time. No recordings, visitor ID or search terms.",
          },
          {
            id: "diagnostics",
            label: "Error reports",
            enabled: state.granted.diagnostics,
            description:
              "Sentry (EU) receives the technical details of an error in your browser, such as the failing code and your browser version, so we can fix it.",
          },
        ],
        disclosure: (
          <p>
            We remember your choice for 180 days. The privacy policy lists
            providers, retention and your rights.
          </p>
        ),
      }}
    />
  );
}
