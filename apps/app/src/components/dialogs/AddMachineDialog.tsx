import { nanoid } from "nanoid";
import { MachineAccessControls } from "@/components/settings/MachineAccessSettings";
import { useSystemConfig } from "@/hooks/queries/system-queries";
import { machineServerAccessReady } from "@/components/machines/machine-server-access";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useMutation } from "@tanstack/react-query";
import type { Host } from "@omnyo/domain";
import { Button } from "@omnyo/shared-ui/button";
import { DelayedLoading } from "@omnyo/shared-ui/delayed-loading";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@omnyo/shared-ui/dialog";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  SegmentedControl,
  type SegmentedControlOption,
} from "@omnyo/shared-ui/segmented-control";
import { MachineStatusDot } from "@/components/machines/MachineStatusDot";
import { useHosts } from "@/hooks/queries/host-queries";
import {
  useHostMacosPermissions,
  workerSetupProgress,
  type WorkerSetupPhase,
} from "@/hooks/queries/macos-permissions-queries";
import { sdk } from "@/lib/sdk";
import { useClipboardCopy } from "@/lib/clipboard";
import { Link } from "react-router-dom";
import {
  getMacosPermissionsRoutePath,
  getSettingsMachineRoutePath,
} from "@/lib/route-paths";
import { getMutationErrorMessage } from "@/lib/mutation-errors";

const MANUAL_MACHINE_PROVIDER_ID = "manual";

export function AddMachineDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const close = (next: boolean) => {
    onOpenChange(next);
  };

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        {open && <AddMachineContent onOpenChange={close} />}
      </DialogContent>
    </Dialog>
  );
}

export function AddMachineContent({
  onOpenChange,
}: {
  onOpenChange: (open: boolean) => void;
}) {
  const config = useSystemConfig();
  const hosts = useHosts();
  const accessReady = machineServerAccessReady(config.data?.serverAccess);

  if (!accessReady) {
    return (
      <MachineAccessGate
        state={
          config.isPending
            ? { status: "checking" }
            : config.isError
              ? { status: "failed", onRetry: () => void config.refetch() }
              : { status: "blocked" }
        }
      >
        <MachineAccessControls onNavigate={() => onOpenChange(false)} />
      </MachineAccessGate>
    );
  }

  const serverPrimaryHostId = config.data?.primaryHostId ?? null;

  const serverMachineName =
    hosts.data?.find((host) => host.id === serverPrimaryHostId)?.name ?? null;

  return (
    <ManualMachineSetup
      serverMachineName={serverMachineName}
      onOpenChange={onOpenChange}
    />
  );
}

function serverMachineNotice(serverMachineName: string | null): string {
  return serverMachineName === null
    ? "The new machine will connect to your Omnyo server. Keep the server machine on so the new machine can keep working."
    : `The new machine will connect to the Omnyo server on ${serverMachineName}. Keep that computer on so the new machine can keep working.`;
}

export type MachineAccessGateState =
  | { status: "checking" }
  | { status: "failed"; onRetry: () => void }
  | { status: "blocked" };

export function MachineAccessGate({
  state,
  children,
}: {
  state: MachineAccessGateState;
  children: ReactNode;
}) {
  if (state.status === "checking") {
    return (
      <>
        <DialogTitle className="sr-only">Add a machine</DialogTitle>
        <div className="min-h-5">
          <DelayedLoading>
            <p role="status" className="text-sm text-subtle-foreground">
              Checking machine access…
            </p>
          </DelayedLoading>
        </div>
      </>
    );
  }

  if (state.status === "failed") {
    return (
      <>
        <DialogHeader>
          <DialogTitle>Add a machine</DialogTitle>
          <DialogDescription className="text-destructive-text">
            Couldn’t check whether machines can reach this server.
          </DialogDescription>
        </DialogHeader>
        <div className="flex justify-end">
          <Button variant="outline" size="sm" onClick={state.onRetry}>
            Try again
          </Button>
        </div>
      </>
    );
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Set up machine access</DialogTitle>
        <DialogDescription>
          A new machine has to reach this server over the network. Choose the
          address it should use.
        </DialogDescription>
      </DialogHeader>
      {children}
    </>
  );
}

export interface EnrollmentCommand {
  value: string;
  windowsValue: string;
  windowsSignInCommand?: string;
  expiresAt: number;
  shortCommand: ShortEnrollmentCommand | null;
  unavailable: boolean;
}

export interface ShortEnrollmentCommand {
  code: string;
  command: string;
  windowsCommand: string;
  windowsSignInCommand?: string;
  pageUrl?: string;
  expiresAt: number;
}

function typedPageUrl(pageUrl: string): string {
  return pageUrl.replace(/^https:\/\//u, "");
}

export function ManualMachineSetup({
  serverMachineName,
  onOpenChange,
}: {
  serverMachineName: string | null;
  onOpenChange: (open: boolean) => void;
}) {
  const createController = useRef<AbortController | null>(null);
  const createKey = useRef<string | null>(null);
  const pendingHostIds = useRef(new Set<string>());
  const lifecycleGeneration = useRef(0);
  const [command, setCommand] = useState<EnrollmentCommand | null>(null);
  const [connectedHost, setConnectedHost] = useState<Host | null>(null);
  const setup = useHostMacosPermissions(connectedHost?.id ?? null);
  useEffect(
    () => () => {
      lifecycleGeneration.current += 1;
      createController.current?.abort();
      createKey.current = null;

      for (const hostId of pendingHostIds.current) {
        void sdk.hosts.delete({ hostId }).catch(() => undefined);
      }

      pendingHostIds.current.clear();
    },
    [],
  );

  const createMachine = useMutation({
    meta: { showErrorToast: false },
    mutationFn: async (options: { replaceLaunch: boolean }) => {
      const generation = lifecycleGeneration.current;

      if (options.replaceLaunch) {
        createController.current?.abort();
        createController.current = null;
        const ids = [...pendingHostIds.current];
        pendingHostIds.current.clear();
        await Promise.all(ids.map((hostId) => sdk.hosts.delete({ hostId })));
        createKey.current = null;
      }

      setCommand(null);
      const controller = new AbortController();
      createController.current = controller;
      createKey.current ??= nanoid();

      try {
        let host = await sdk.hosts.experimental_create({
          key: createKey.current,
          machineProviderId: MANUAL_MACHINE_PROVIDER_ID,
          inputs: null,
          wait: false,
          signal: controller.signal,
        });

        pendingHostIds.current.add(host.id);

        if (generation !== lifecycleGeneration.current) {
          pendingHostIds.current.delete(host.id);
          await sdk.hosts.delete({ hostId: host.id });
          throw new Error("Machine setup closed");
        }

        let enrollment: Awaited<
          ReturnType<typeof sdk.hosts.experimental_getEnrollmentCommand>
        > = null;

        while (host.lifecycle.phase === "creating") {
          controller.signal.throwIfAborted();

          const currentEnrollment =
            await sdk.hosts.experimental_getEnrollmentCommand({
              hostId: host.id,
              signal: controller.signal,
            });

          if (currentEnrollment !== null) {
            enrollment = currentEnrollment;
            setCommand({
              value: currentEnrollment.command,
              windowsValue: currentEnrollment.windowsCommand,
              windowsSignInCommand: currentEnrollment.windowsSignInCommand,
              expiresAt: currentEnrollment.expiresAt,
              shortCommand: currentEnrollment.shortCommand ?? null,
              unavailable: false,
            });
          } else if (enrollment !== null) {
            const usedEnrollment = enrollment;
            setCommand((previous) =>
              previous?.unavailable
                ? previous
                : {
                    value: usedEnrollment.command,
                    windowsValue: usedEnrollment.windowsCommand,
                    windowsSignInCommand: usedEnrollment.windowsSignInCommand,
                    expiresAt: usedEnrollment.expiresAt,
                    shortCommand: usedEnrollment.shortCommand ?? null,
                    unavailable: true,
                  },
            );
          }

          await new Promise<void>((resolve) => setTimeout(resolve, 1_000));
          controller.signal.throwIfAborted();
          host = await sdk.hosts.get({
            hostId: host.id,
            signal: controller.signal,
          });
        }

        createKey.current = null;
        pendingHostIds.current.delete(host.id);

        if (host.lifecycle.phase !== "active") {
          throw new Error(host.lifecycle.message ?? "Machine setup cancelled");
        }

        return host;
      } finally {
        if (createController.current === controller)
          createController.current = null;
      }
    },
    onSuccess: (host: Host) => {
      createKey.current = null;
      setConnectedHost(host);
    },
  });

  const start = createMachine.mutate;
  useEffect(() => {
    start({ replaceLaunch: false });
  }, [start]);

  return (
    <ManualMachineSetupView
      command={command}
      connectedHost={connectedHost}
      setupPhase={setup.data?.workerSetup}
      serverMachineName={serverMachineName}
      errorMessage={
        createMachine.isError
          ? getMutationErrorMessage({
              error: createMachine.error,
              fallbackMessage: "Couldn't prepare an enrollment command.",
            })
          : null
      }
      onRetry={() => createMachine.mutate({ replaceLaunch: false })}
      onRegenerate={() => createMachine.mutate({ replaceLaunch: true })}
      onOpenMachine={() => onOpenChange(false)}
    />
  );
}

export function ManualMachineSetupView({
  command,
  connectedHost,
  setupPhase,
  serverMachineName,
  errorMessage,
  onRetry,
  onRegenerate,
  onOpenMachine,
}: {
  command: EnrollmentCommand | null;
  connectedHost: Host | null;
  setupPhase?: WorkerSetupPhase | undefined;
  serverMachineName: string | null;
  errorMessage: string | null;
  onRetry: () => void;
  onRegenerate: () => void;
  onOpenMachine: () => void;
}) {
  return (
    <>
      <DialogHeader>
        <DialogTitle>Add a machine</DialogTitle>
        <DialogDescription
          className={
            errorMessage === null ? undefined : "text-destructive-text"
          }
        >
          {errorMessage ??
            (setupPhase && connectedHost
              ? workerSetupProgress(setupPhase, connectedHost.name).detail
              : "Run this command on the machine you want to add. It installs Omnyo and keeps the machine connected to this server.")}
        </DialogDescription>
      </DialogHeader>
      {errorMessage === null ? null : (
        <div className="flex justify-end">
          <Button variant="outline" size="sm" onClick={onRetry}>
            Try again
          </Button>
        </div>
      )}
      {command === null ? null : (
        <MachineLaunchCommand
          key={command.value}
          windowsSignInCommand={command.windowsSignInCommand}
          command={command.value}
          windowsCommand={command.windowsValue}
          expiresAt={command.expiresAt}
          shortCommand={command.shortCommand}
          unavailable={command.unavailable}
          onRegenerate={onRegenerate}
        />
      )}
      {errorMessage === null ? (
        <div
          className={cn(
            "flex items-center gap-2.5 rounded-md px-3 py-2.5",
            connectedHost === null ? "bg-muted/40" : "bg-success/10",
          )}
        >
          {connectedHost === null ? (
            <>
              <Icon
                name="Spinner"
                className="size-4 shrink-0 animate-spin text-muted-foreground"
              />
              <span role="status" className="text-sm text-muted-foreground">
                {command === null
                  ? "Preparing an enrollment command…"
                  : "Waiting for the machine to connect…"}
              </span>
            </>
          ) : (
            <>
              <MachineStatusDot connected />
              <span
                role="status"
                className="min-w-0 flex-1 truncate text-sm text-foreground"
              >
                {connectedHost.name} connected
              </span>
              <Button
                asChild
                size="sm"
                variant="ghost"
                className="h-7 shrink-0 px-2 text-xs"
              >
                <Link
                  to={
                    setupPhase && setupPhase !== "complete"
                      ? getMacosPermissionsRoutePath(connectedHost.id)
                      : getSettingsMachineRoutePath(connectedHost.id)
                  }
                  onClick={onOpenMachine}
                >
                  {setupPhase && setupPhase !== "complete"
                    ? "Mac setup"
                    : "Open machine"}
                  <Icon name="ArrowRight" />
                </Link>
              </Button>
            </>
          )}
        </div>
      ) : null}
      {errorMessage === null ? (
        <p className="text-xs text-subtle-foreground">
          {serverMachineNotice(serverMachineName)}
        </p>
      ) : null}
    </>
  );
}

function formatCountdown(remainingMs: number): string {
  const totalSeconds = Math.max(0, Math.floor(remainingMs / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;

  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

type MachineLaunchPlatform = "posix" | "windows";

const MACHINE_LAUNCH_PLATFORMS: readonly SegmentedControlOption<MachineLaunchPlatform>[] =
  [
    { value: "posix", label: "macOS or Linux" },
    { value: "windows", label: "Windows" },
  ];

const EXPIRY_WARNING_MS = 60_000;

function coarseExpiryAnnouncement(remainingMs: number): string {
  if (remainingMs <= EXPIRY_WARNING_MS) {
    return "Command expires in under 1 minute";
  }

  if (remainingMs <= 5 * 60_000) {
    return "Command expires in under 5 minutes";
  }

  return "Command expires in over 5 minutes";
}

export function MachineLaunchCommand({
  command,
  windowsCommand,
  windowsSignInCommand,
  expiresAt,
  shortCommand = null,
  unavailable = false,
  onRegenerate,
}: {
  command: string;
  windowsCommand: string;
  windowsSignInCommand?: string;
  expiresAt: number;
  shortCommand?: ShortEnrollmentCommand | null;
  unavailable?: boolean;
  onRegenerate: () => void;
}) {
  const [platform, setPlatform] = useState<MachineLaunchPlatform>("posix");
  const [signInOnly, setSignInOnly] = useState(false);

  const allowStartupChoice =
    windowsSignInCommand !== undefined &&
    (shortCommand === null || shortCommand.windowsSignInCommand !== undefined);

  const windows = platform === "windows";
  const useSignIn = windows && allowStartupChoice && signInOnly;

  const fullCommand = useSignIn
    ? windowsSignInCommand
    : windows
      ? windowsCommand
      : command;

  const shownCommand =
    shortCommand === null
      ? fullCommand
      : useSignIn
        ? (shortCommand.windowsSignInCommand ?? fullCommand)
        : windows
          ? shortCommand.windowsCommand
          : shortCommand.command;

  const { copied, copy } = useClipboardCopy({ text: shownCommand });
  const fullCopy = useClipboardCopy({ text: fullCommand });
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);

    return () => clearInterval(timer);
  }, []);
  const remaining = (shortCommand?.expiresAt ?? expiresAt) - now;
  const expired = remaining <= 0;
  const fullExpired = expiresAt - now <= 0;

  return (
    <div className="overflow-hidden rounded-md border border-border bg-muted/30">
      <div className="flex items-center gap-2 border-b border-border px-2 py-1.5">
        <SegmentedControl
          ariaLabel="Machine operating system"
          size="sm"
          value={platform}
          onValueChange={setPlatform}
          options={MACHINE_LAUNCH_PLATFORMS}
        />
        {platform === "windows" ? (
          <span className="ml-auto text-xs text-subtle-foreground">
            Run in PowerShell
          </span>
        ) : null}
      </div>
      {platform === "windows" && allowStartupChoice ? (
        <div className="space-y-1 border-b border-border px-3 py-2 text-xs">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={!signInOnly}
              onChange={(event) => setSignInOnly(!event.target.checked)}
            />
            Start before sign-in
          </label>
          <p className="text-subtle-foreground">
            {signInOnly
              ? "Copy this command for setup without administrator approval. Omnyo starts when you sign in."
              : "Approve setup once in Windows. Omnyo runs with limited permissions after each restart."}
          </p>
        </div>
      ) : null}
      {shortCommand === null ? (
        <pre className="overflow-x-auto whitespace-pre-wrap break-all p-3 font-mono text-xs text-foreground">
          {shownCommand}
        </pre>
      ) : (
        <>
          <div className="flex flex-col items-center gap-1 border-b border-border px-3 py-3">
            <span className="text-xs text-subtle-foreground">Setup code</span>
            <span
              aria-label="Setup code"
              className="select-all font-mono text-xl font-semibold tracking-widest text-foreground"
            >
              {shortCommand.code}
            </span>
          </div>
          <pre className="overflow-x-auto whitespace-pre-wrap break-all p-3 font-mono text-sm text-foreground">
            {shownCommand}
          </pre>
          {shortCommand.pageUrl === undefined ||
          useSignIn ||
          expired ||
          unavailable ? null : (
            <p className="px-3 pb-3 text-xs text-subtle-foreground">
              Or open{" "}
              <span
                aria-label="Setup page"
                className="select-all font-mono text-foreground"
              >
                {typedPageUrl(shortCommand.pageUrl)}
              </span>{" "}
              in a browser on that machine and copy the command there.
            </p>
          )}
        </>
      )}
      <div className="flex flex-wrap items-center gap-2 border-t border-border px-3 py-2">
        {unavailable ? (
          <span role="status" className="text-xs text-subtle-foreground">
            Command used
          </span>
        ) : expired ? (
          <>
            <span role="status" className="text-xs text-subtle-foreground">
              Command expired
            </span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs"
              onClick={onRegenerate}
            >
              Generate a new command
            </Button>
          </>
        ) : (
          <>
            <span role="status" className="sr-only">
              {coarseExpiryAnnouncement(remaining)}
            </span>
            <span
              aria-hidden="true"
              className={cn(
                "text-xs tabular-nums",
                remaining <= EXPIRY_WARNING_MS
                  ? "font-medium text-warning-text"
                  : "text-subtle-foreground",
              )}
            >
              Command expires in {formatCountdown(remaining)}
            </span>
          </>
        )}
        <div className="ml-auto flex items-center gap-2">
          {shortCommand === null ? null : (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs"
              disabled={fullExpired || unavailable}
              onClick={() => void fullCopy.copy()}
            >
              {fullCopy.copied ? "Copied full command" : "Copy full command"}
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            className="h-7 gap-1.5 px-2.5 text-xs"
            disabled={expired || unavailable}
            onClick={() => void copy()}
          >
            <Icon name={copied ? "Check" : "Copy"} aria-hidden />
            {copied ? "Copied" : "Copy"}
          </Button>
        </div>
      </div>
    </div>
  );
}
