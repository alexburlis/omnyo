import { useEffect, useRef, useState } from "react";
import type { OmnyoDesktopConnectServer } from "@omnyo/desktop-contract";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { captureOnboardingError } from "@/lib/web-error-reporting";
import { OnboardingLayout, type OnboardingStepChrome } from "./OnboardingViews";
import { SuccessCheck } from "./SuccessCheck";
import type { OnboardingMode } from "./onboarding-model";

type AccountPhase =
  | { kind: "idle" }
  | { kind: "signing-in" }
  | { kind: "choose-mode"; servers: readonly OmnyoDesktopConnectServer[] }
  | { kind: "linking"; mode: "controller-only" | "linked-worker" }
  | { kind: "linked"; mode: OnboardingMode; serverName: string | null }
  | { kind: "error"; message: string };

export function AccountStep({
  chrome,
  onGitHubSignedIn,
  onSignedInStandalone,
  onLinkedRemote,
  onContinueStandalone,
  onActionTelemetry,
}: {
  chrome: OnboardingStepChrome;
  onGitHubSignedIn?: () => void;
  onSignedInStandalone: () => void;
  onLinkedRemote: (
    mode: "controller-only" | "linked-worker",
    serverName: string,
  ) => void;
  onContinueStandalone: () => void;
  onActionTelemetry: (
    action: string,
    outcome: "started" | "succeeded" | "failed" | "skipped",
    failureCode?: string,
  ) => void;
}) {
  const [phase, setPhase] = useState<AccountPhase>({ kind: "idle" });
  const [selectedHandle, setSelectedHandle] = useState<string | null>(null);
  const isMountedRef = useRef(true);
  useEffect(() => {
    isMountedRef.current = true;

    return () => {
      isMountedRef.current = false;
    };
  }, []);
  const desktopAccount = window.omnyoDesktop?.onboardingAccount;

  const selectedServer =
    phase.kind === "choose-mode"
      ? (phase.servers.find((server) => server.handle === selectedHandle) ??
        phase.servers[0] ??
        null)
      : null;

  const handleGitHubSignIn = async () => {
    if (!desktopAccount) {
      onActionTelemetry("github_signin", "skipped", "desktop_unavailable");
      onContinueStandalone();

      return;
    }

    setPhase({ kind: "signing-in" });
    onActionTelemetry("github_signin", "started");

    try {
      const result = await desktopAccount.signInAndDiscoverServers();

      if (!isMountedRef.current) return;

      if (result.cancelled) {
        setPhase({ kind: "idle" });
        onActionTelemetry("github_signin", "skipped", "cancelled");

        return;
      }

      if (!result.signedIn) {
        const message =
          result.error ?? "GitHub sign-in could not be completed.";

        setPhase({ kind: "error", message });
        onActionTelemetry("github_signin", "failed", "signin_failed");
        captureOnboardingError(new Error(message), {
          step: "account",
          action: "github_signin",
          failureCode: "signin_failed",
        });

        return;
      }

      onActionTelemetry("github_signin", "succeeded");
      onGitHubSignedIn?.();

      if (result.servers.length > 0) {
        setSelectedHandle(result.servers[0]?.handle ?? null);
        setPhase({ kind: "choose-mode", servers: result.servers });

        return;
      }

      setPhase({ kind: "linked", mode: "standalone", serverName: null });
      onSignedInStandalone();
    } catch (error) {
      if (!isMountedRef.current) return;

      const message =
        error instanceof Error
          ? error.message
          : "Could not sign in with GitHub.";

      setPhase({ kind: "error", message });
      onActionTelemetry("github_signin", "failed", "exception");
      captureOnboardingError(error, {
        step: "account",
        action: "github_signin",
        failureCode: "exception",
      });
    }
  };

  const handleLinkMode = async (
    mode: "controller-only" | "linked-worker",
    server: OmnyoDesktopConnectServer,
  ) => {
    if (!desktopAccount) return;
    setPhase({ kind: "linking", mode });
    onActionTelemetry(mode, "started");

    try {
      const result =
        mode === "controller-only"
          ? await desktopAccount.connectControllerOnly(server)
          : await desktopAccount.connectAndLinkWorker(server);

      if (!isMountedRef.current) return;

      if (!result.ok) {
        setPhase({ kind: "error", message: result.error });
        onActionTelemetry(mode, "failed", "link_failed");
        captureOnboardingError(new Error(result.error), {
          step: "account",
          action: mode,
          failureCode: "link_failed",
        });

        return;
      }

      onActionTelemetry(mode, "succeeded");
      setPhase({ kind: "linked", mode, serverName: server.name });
      onLinkedRemote(mode, server.name);
    } catch (error) {
      if (!isMountedRef.current) return;

      const message =
        error instanceof Error
          ? error.message
          : `Could not connect to ${server.name}.`;

      setPhase({ kind: "error", message });
      onActionTelemetry(mode, "failed", "exception");
      captureOnboardingError(error, {
        step: "account",
        action: mode,
        failureCode: "exception",
      });
    }
  };

  const completed = phase.kind === "linked";
  const busy = phase.kind === "signing-in" || phase.kind === "linking";

  return (
    <OnboardingLayout
      {...chrome}
      step="account"
      title={
        phase.kind === "choose-mode"
          ? "Existing workspace found"
          : "Welcome to Omnyo"
      }
      description={
        phase.kind === "choose-mode"
          ? `Sync settings, models, and plugins from ${selectedServer?.name ?? "your main machine"}.`
          : phase.kind === "linking"
            ? "Connecting to your workspace…"
            : "Sign in with GitHub to sync with your existing Omnyo devices, or set up this Mac standalone."
      }
      primaryLabel={completed ? "Continue" : "Skip"}
      primaryVariant={completed ? "default" : "outline"}
      primaryBusy={busy}
      onPrimary={onContinueStandalone}
    >
      <div className="flex flex-col gap-3">
        {phase.kind === "choose-mode" && selectedServer ? (
          <div className="flex flex-col gap-3">
            {phase.servers.length > 1 ? (
              <div
                className="flex flex-wrap gap-1.5"
                role="tablist"
                aria-label="Workspaces"
              >
                {phase.servers.map((server) => {
                  const active = server.handle === selectedServer.handle;

                  return (
                    <button
                      key={server.handle}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setSelectedHandle(server.handle)}
                      className={cn(
                        "rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                        active
                          ? "border-foreground bg-foreground text-background"
                          : "border-border text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {server.name}
                    </button>
                  );
                })}
              </div>
            ) : null}
            <div className="rounded-xl border border-border bg-card px-4 py-3 text-xs text-muted-foreground">
              Your main workspace settings, models, and plugins stay synced from{" "}
              <span className="font-medium text-foreground">
                {selectedServer.name}
              </span>
              .
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <button
                type="button"
                onClick={() =>
                  void handleLinkMode("controller-only", selectedServer)
                }
                className="flex flex-col gap-1.5 rounded-xl border border-border bg-card p-3.5 text-left transition-colors hover:border-foreground/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                  <Icon name="Laptop" aria-hidden className="size-4" />
                  <span>Controller only</span>
                </div>
                <p className="text-xs text-muted-foreground">
                  Control your existing Omnyo workspace from this Mac. No local
                  agents run here.
                </p>
              </button>
              <button
                type="button"
                onClick={() =>
                  void handleLinkMode("linked-worker", selectedServer)
                }
                className="flex flex-col gap-1.5 rounded-xl border border-border bg-card p-3.5 text-left transition-colors hover:border-foreground/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                  <Icon name="ComputerCloud" aria-hidden className="size-4" />
                  <span>Linked worker</span>
                </div>
                <p className="text-xs text-muted-foreground">
                  Join this Mac to your workspace so it can also run local
                  agents and projects.
                </p>
              </button>
            </div>
          </div>
        ) : phase.kind === "linking" ? (
          <div className="flex items-center gap-2.5 rounded-xl border border-border bg-card px-4 py-3.5 text-sm text-muted-foreground">
            <Icon
              name="Spinner"
              aria-hidden
              className="size-4 shrink-0 animate-spin"
            />
            <span>
              {phase.mode === "controller-only"
                ? "Connecting as controller…"
                : "Linking this machine as a worker…"}
            </span>
          </div>
        ) : completed ? (
          <div className="rounded-xl border border-border bg-card px-4 py-3.5">
            <SuccessCheck
              label={
                phase.serverName
                  ? `Connected to ${phase.serverName}`
                  : "Signed in with GitHub"
              }
            />
          </div>
        ) : (
          <div className="flex flex-col items-start gap-2.5">
            <Button
              type="button"
              disabled={busy}
              onClick={() => void handleGitHubSignIn()}
              className="w-full sm:w-auto"
            >
              {busy ? (
                <Icon name="Spinner" aria-hidden className="animate-spin" />
              ) : (
                <Icon name="Github" aria-hidden />
              )}
              {phase.kind === "signing-in"
                ? "Waiting for GitHub…"
                : "Continue with GitHub"}
            </Button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                onActionTelemetry("standalone", "skipped");
                onContinueStandalone();
              }}
              className="text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline disabled:pointer-events-none disabled:opacity-50"
            >
              Set up this Mac standalone
            </button>
          </div>
        )}

        {phase.kind === "error" ? (
          <p role="alert" className="text-xs text-destructive-text">
            {phase.message}
          </p>
        ) : null}
      </div>
    </OnboardingLayout>
  );
}
