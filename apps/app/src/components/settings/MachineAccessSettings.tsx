import type { Host, HostSharingAudience } from "@omnyo/domain";
import type { ServerAccessStatus } from "@omnyo/server-contract";
import { isLocalOnlyUrl } from "@/lib/loopback-hostname";
import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Button } from "@omnyo/shared-ui/button";
import { Checkbox } from "@omnyo/shared-ui/checkbox";
import { DelayedLoading } from "@omnyo/shared-ui/delayed-loading";
import { FOCUS_RING_CLASS } from "@omnyo/shared-ui/focus-ring";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { CONTROL_HOVER_TRANSITION } from "@omnyo/shared-ui/motion";
import {
  getPluginConfigurationRoutePath,
  getSettingsRoutePath,
} from "@/lib/route-paths";
import { Icon } from "@omnyo/shared-ui/icon";
import { Input } from "@omnyo/shared-ui/input";
import { RadioGroup, RadioGroupItem } from "@omnyo/shared-ui/radio-group";
import { CollapsibleSection } from "@omnyo/shared-ui/section-header";
import { StatusBadge, type StatusTone } from "@omnyo/shared-ui/status-row";
import { COARSE_POINTER_INPUT_HEIGHT_CLASS } from "@omnyo/shared-ui/coarse-pointer-sizing";
import { OptionPicker } from "@/components/pickers/OptionPicker";
import { useSystemConfig } from "@/hooks/queries/system-queries";
import {
  useUpdateHostSharing,
  type HostSharingSavePhase,
} from "@/hooks/mutations/host-mutations";
import { useUpdateGeneralSettings } from "@/hooks/mutations/settings-mutations";
import { getMutationErrorMessage } from "@/lib/mutation-errors";
import {
  SettingsSection,
  SettingsWithControl,
} from "@/components/ui/settings-section";
import { machineServerAccessBlockedReason } from "@/components/machines/machine-server-access";

function parseUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

export interface MachineAccessState {
  access: ServerAccessStatus | undefined;
  disabled: boolean;
  draft: string | null;
  error: string | null;
  effective: ServerAccessStatus["providers"][number] | undefined;
  configurationMessage: string | null;
  saving: boolean;
  selected: string;
  value: string;
  editDraft: (next: string) => void;
  selectProvider: (providerId: string) => void;
  commitUrl: () => Promise<void>;
}

function useMachineAccess(): MachineAccessState {
  const config = useSystemConfig();
  const updateProvider = useUpdateGeneralSettings();
  const updateUrl = useUpdateGeneralSettings({ showErrorToast: false });
  const settings = config.data?.generalSettings;
  const access = config.data?.serverAccess;
  const value = settings?.machineServerUrl ?? "";
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const disabled = !settings;
  const savedProviderId = access?.defaultProviderId ?? "direct";

  const [selectedProviderId, setSelectedProviderId] = useState<string | null>(
    null,
  );

  useEffect(() => {
    if (selectedProviderId === savedProviderId) setSelectedProviderId(null);
  }, [savedProviderId, selectedProviderId]);
  const selected = selectedProviderId ?? savedProviderId;

  const effective = access?.providers.find(
    (provider) => provider.id === selected,
  );

  return {
    access,
    disabled,
    draft,
    error,
    effective,
    configurationMessage: machineServerAccessBlockedReason(access, selected),
    saving: updateUrl.isPending,
    selected,
    value,
    editDraft: (next: string) => {
      setDraft(next);
      setError(null);
    },
    selectProvider: (providerId: string) => {
      if (!settings || providerId === selected) return;
      setSelectedProviderId(providerId);
      updateProvider.mutate(
        { defaultMachineAccess: providerId },
        { onError: () => setSelectedProviderId(null) },
      );
    },
    commitUrl: async () => {
      if (!settings || draft === null) return;
      const url = draft.trim();

      if (url) {
        const parsed = parseUrl(url);

        if (
          parsed === null ||
          !["http:", "https:"].includes(parsed.protocol) ||
          parsed.username ||
          parsed.password
        ) {
          setError("Enter a valid HTTP or HTTPS URL without credentials");

          return;
        }

        if (isLocalOnlyUrl(url)) {
          setError(
            "Other machines cannot reach localhost. Use a domain or shared-network address.",
          );

          return;
        }
      }

      try {
        await updateUrl.mutateAsync({ machineServerUrl: url || null });
      } catch (saveError) {
        setError(
          getMutationErrorMessage({
            error: saveError,
            fallbackMessage: "Couldn't save the address.",
          }),
        );

        return;
      }

      setDraft(null);
      setError(null);
    },
  };
}

export function MachineAccessSettings({
  children,
  title = "Machine access",
}: {
  children?: (pluginId: string | null) => ReactNode;
  title?: string;
}) {
  const machineAccess = useMachineAccess();

  return (
    <MachineAccessSettingsContent machineAccess={machineAccess} title={title}>
      {children?.(
        machineAccess.selected === "direct"
          ? null
          : (machineAccess.effective?.pluginId ?? null),
      )}
    </MachineAccessSettingsContent>
  );
}

export function MachineAccessSettingsContent({
  machineAccess,
  children,
  title = "Machine access",
}: {
  machineAccess: MachineAccessState;
  children?: ReactNode;
  title?: string;
}) {
  return (
    <section aria-label={title} className="w-full space-y-3">
      <div>
        <h2 className="text-sm font-semibold">{title}</h2>
        <p className="mt-1 text-xs text-subtle-foreground">
          Choose how your devices reach this Omnyo server.
        </p>
      </div>
      <div className="overflow-hidden rounded-2xl border border-border bg-card">
        <div className="px-4 py-3">
          {machineAccess.access === undefined ? (
            <div className="h-8">
              <DelayedLoading>
                <p
                  role="status"
                  className="flex h-8 items-center gap-2 text-xs text-subtle-foreground"
                >
                  <Icon name="Spinner" className="size-3.5 animate-spin" />
                  Loading connection settings…
                </p>
              </DelayedLoading>
            </div>
          ) : (
            <>
              {machineAccess.selected !== "direct" &&
              machineAccess.effective ? (
                <MachineAccessStatus
                  machineAccess={machineAccess}
                  methodPicker={
                    <MachineAccessMethodPicker
                      machineAccess={machineAccess}
                      align="start"
                    />
                  }
                />
              ) : (
                <div className="space-y-3">
                  <div className="flex">
                    <MachineAccessMethodPicker
                      machineAccess={machineAccess}
                      align="start"
                    />
                  </div>
                  <MachineAccessDetails machineAccess={machineAccess} />
                </div>
              )}
              {children}
            </>
          )}
        </div>
      </div>
    </section>
  );
}

export function MachineAccessControls({
  onNavigate,
}: {
  onNavigate?: () => void;
}) {
  const machineAccess = useMachineAccess();

  return (
    <MachineAccessControlsContent
      machineAccess={machineAccess}
      onNavigate={onNavigate}
    />
  );
}

export function MachineAccessControlsContent({
  machineAccess,
  onNavigate,
}: {
  machineAccess: MachineAccessState;
  onNavigate?: () => void;
}) {
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm font-normal text-foreground">
          Connection method
        </span>
        <MachineAccessMethodPicker machineAccess={machineAccess} />
      </div>
      <MachineAccessDetails
        machineAccess={machineAccess}
        onNavigate={onNavigate}
      />
    </div>
  );
}

function MachineAccessMethodPicker({
  machineAccess,
  align = "end",
  className,
}: {
  machineAccess: MachineAccessState;
  align?: "start" | "end";
  className?: string;
}) {
  const { access, disabled, selected } = machineAccess;

  return (
    <OptionPicker
      modal={false}
      label="Connection method"
      value={selected}
      displayOverride={
        access && !machineAccess.effective
          ? { label: "Unavailable method" }
          : undefined
      }
      disabled={disabled}
      showChevronWhenDisabled
      align={align}
      className={cn(align === "start" && "-ml-1", className)}
      options={(access?.providers ?? []).map((provider) => ({
        value: provider.id,
        label: provider.displayName,
        description: provider.description,
      }))}
      onChange={machineAccess.selectProvider}
    />
  );
}

export function MachineAccessInline() {
  const machineAccess = useMachineAccess();

  return <MachineAccessInlineContent machineAccess={machineAccess} />;
}

export function MachineAccessInlineContent({
  machineAccess,
}: {
  machineAccess: MachineAccessState;
}) {
  const {
    access,
    configurationMessage,
    disabled,
    draft,
    effective,
    error,
    saving,
    selected,
    value,
  } = machineAccess;

  if (access === undefined) {
    return (
      <div className="min-h-6">
        <DelayedLoading>
          <p
            role="status"
            className="flex min-h-6 items-center gap-2 text-xs text-subtle-foreground"
          >
            <Icon name="Spinner" className="size-3.5 animate-spin" />
            Loading connection settings…
          </p>
        </DelayedLoading>
      </div>
    );
  }

  const ready = configurationMessage === null;

  const setup =
    effective?.availability?.status === "setup-required" &&
    effective.pluginId !== null;

  const pluginAction =
    selected === "direct" ||
    effective === undefined ||
    effective.pluginId === null ? null : setup ? (
      <Button variant="default" size="xs" className="shrink-0" asChild>
        <Link
          to={getPluginConfigurationRoutePath({
            pluginId: effective.pluginId,
          })}
        >
          Set up {effective.displayName}
          <Icon name="ArrowRight" />
        </Link>
      </Button>
    ) : (
      <Link
        to={getPluginConfigurationRoutePath({
          pluginId: effective.pluginId,
        })}
        className={cn(
          "shrink-0 rounded-sm text-xs text-subtle-foreground outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring",
          CONTROL_HOVER_TRANSITION,
        )}
      >
        Manage
      </Link>
    );

  const serverUrl =
    effective?.availability?.status === "available"
      ? effective.availability.serverUrl
      : null;

  return (
    <div className="space-y-2 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-subtle-foreground">
            Devices connect through
          </span>
          <MachineAccessMethodPicker
            machineAccess={machineAccess}
            align="start"
            className="h-6 px-1.5 text-xs font-medium text-foreground"
          />
          {selected !== "direct" && effective === undefined ? (
            <span className="text-subtle-foreground">
              This connection method is not installed. Choose another method.
            </span>
          ) : null}
          {selected !== "direct" && effective !== undefined && setup ? (
            <span className="min-w-0 break-words text-subtle-foreground [overflow-wrap:anywhere]">
              {configurationMessage ?? effective.description}
            </span>
          ) : null}
          {selected !== "direct" && effective !== undefined && !setup ? (
            <>
              <span className="inline-flex shrink-0 items-center gap-1.5 font-medium text-foreground">
                {ready ? (
                  <span
                    className="size-1.5 shrink-0 rounded-full bg-success"
                    aria-hidden="true"
                  />
                ) : null}
                {ready ? "Ready" : "Unavailable"}
              </span>
              <span className="min-w-0 break-words text-subtle-foreground [overflow-wrap:anywhere]">
                {configurationMessage ??
                  serverUrl ??
                  "Ready to connect devices."}
              </span>
            </>
          ) : null}
        </div>
        {pluginAction}
      </div>
      {selected === "direct" ? (
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              className="h-7 min-w-0 flex-1 basis-48 text-xs"
              aria-label="Server address"
              aria-invalid={error !== null}
              value={draft ?? value}
              placeholder={access.effectiveUrl ?? "https://omnyo.example.com"}
              disabled={disabled}
              onChange={(event) => machineAccess.editDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void machineAccess.commitUrl();
              }}
            />
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={disabled || draft === null || draft.trim() === value}
              onClick={() => void machineAccess.commitUrl()}
            >
              {saving ? "Saving…" : "Save"}
            </Button>
          </div>
          {error !== null ? (
            <p role="alert" className="mt-1.5 text-xs text-destructive-text">
              {error}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function MachineAccessDetails({
  machineAccess,
  onNavigate,
}: {
  machineAccess: MachineAccessState;
  onNavigate?: () => void;
}) {
  const { access, disabled, draft, effective, error, saving, selected, value } =
    machineAccess;

  return (
    <>
      {selected !== "direct" && effective !== undefined && (
        <MachineAccessStatus
          machineAccess={machineAccess}
          onNavigate={onNavigate}
        />
      )}
      {selected !== "direct" && effective === undefined && (
        <p className="text-xs text-subtle-foreground">
          This connection method is not installed. Choose another method above.
        </p>
      )}
      {selected === "direct" && (
        <SettingsWithControl
          label="Server address"
          description="Use your own domain or an address on a shared network. Your devices must be able to reach this address; localhost won’t work."
          controlPlacement="below"
        >
          <div className="flex flex-wrap items-center gap-2">
            <Input
              className="min-w-0 flex-1 basis-48"
              aria-label="Server address"
              aria-invalid={error !== null}
              value={draft ?? value}
              placeholder={access?.effectiveUrl ?? "https://omnyo.example.com"}
              disabled={disabled}
              onChange={(event) => machineAccess.editDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void machineAccess.commitUrl();
              }}
            />
            <Button
              variant="outline"
              className={COARSE_POINTER_INPUT_HEIGHT_CLASS}
              disabled={disabled || draft === null || draft.trim() === value}
              onClick={() => void machineAccess.commitUrl()}
            >
              {saving ? "Saving…" : "Save"}
            </Button>
          </div>
          {error !== null && (
            <p role="alert" className="mt-2 text-xs text-destructive-text">
              {error}
            </p>
          )}
        </SettingsWithControl>
      )}
    </>
  );
}

function MachineAccessStatus({
  machineAccess,
  onNavigate,
  methodPicker,
}: {
  machineAccess: MachineAccessState;
  onNavigate?: () => void;
  methodPicker?: ReactNode;
}) {
  const { effective, configurationMessage } = machineAccess;

  if (!effective) return null;
  const ready = configurationMessage === null;

  const setup =
    effective.availability?.status === "setup-required" &&
    effective.pluginId !== null;

  const action =
    effective.pluginId === null ? null : (
      <Button
        variant={setup ? "default" : "link"}
        size="sm"
        className={
          setup
            ? "shrink-0"
            : cn(
                "-mr-3 h-7 shrink-0 px-3 font-normal text-subtle-foreground no-underline hover:text-muted-foreground hover:no-underline",
                methodPicker === undefined && "-my-1.5 ml-auto",
              )
        }
        asChild
      >
        <Link
          onClick={onNavigate}
          to={getPluginConfigurationRoutePath({
            pluginId: effective.pluginId,
          })}
        >
          {setup ? (
            <>
              Set up {effective.displayName}
              <Icon name="ArrowRight" />
            </>
          ) : (
            "Manage"
          )}
        </Link>
      </Button>
    );

  const actionInStatusRow = !setup && methodPicker === undefined;

  return (
    <div className="space-y-0">
      {actionInStatusRow ? null : (
        <div
          className={
            setup
              ? "flex flex-col items-start gap-2"
              : "flex min-h-7 items-center justify-between gap-3"
          }
        >
          {methodPicker}
          {setup && (
            <p className="max-w-xl text-xs text-subtle-foreground">
              {effective.description} {configurationMessage}
            </p>
          )}
          {action}
        </div>
      )}
      {!setup && (
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs">
          <p className="inline-flex shrink-0 items-center gap-1.5 font-medium">
            {ready ? (
              <span
                className="size-1.5 shrink-0 rounded-full bg-success"
                aria-hidden="true"
              />
            ) : null}
            {ready ? "Ready" : "Unavailable"}
          </p>
          <p className="min-w-0 break-words text-subtle-foreground [overflow-wrap:anywhere]">
            {configurationMessage ??
              (effective.availability?.status === "available"
                ? effective.availability.serverUrl
                : null) ??
              "Ready to connect devices."}
          </p>
          {actionInStatusRow ? action : null}
        </div>
      )}
    </div>
  );
}

export interface MachineTeammate {
  userId: string;
  name: string;
}

export interface MachineSharingTarget {
  audience: HostSharingAudience;
  allowedUserIds: string[];
}

export interface MachineSharingSummary {
  label: string;
  tone: StatusTone;
  detail: string;
  audienceLabel: string;
  shared: boolean;
}

function sharedWithLabel(
  host: Host,
  teammates: readonly MachineTeammate[],
): string {
  const sharing = host.sharing;

  if (sharing === undefined || sharing.audience === "personal")
    return "Only you";

  if (sharing.audience === "workspace") return "Everyone on the team";

  const names = sharing.allowedUserIds.flatMap((userId) => {
    const teammate = teammates.find((candidate) => candidate.userId === userId);

    return teammate === undefined ? [] : [teammate.name];
  });

  const count = sharing.allowedUserIds.length;

  if (names.length !== count || count > 2)
    return `${count} ${count === 1 ? "teammate" : "teammates"}`;

  return names.join(" and ");
}

export function machineSharingSummary(
  host: Host,
  teammates: readonly MachineTeammate[] = [],
): MachineSharingSummary | null {
  const sharing = host.sharing;

  if (sharing === undefined) return null;

  const connected = host.status === "connected";
  const audienceLabel = sharedWithLabel(host, teammates);

  if (sharing.audience === "personal") {
    return {
      label: "Only you",
      tone: "neutral",
      audienceLabel,
      shared: false,
      detail: !connected
        ? `Only you run chats on ${host.name}.`
        : sharing.sandboxed
          ? `Only you run chats on ${host.name}. Its sandbox is ready, so teammates you add stay apart from your files and sign-ins.`
          : `Only you run chats on ${host.name}. Teammates can be added once this machine turns on its teammate sandbox.`,
    };
  }

  if (!connected) {
    return {
      label: "Shared with teammates",
      tone: "neutral",
      audienceLabel,
      shared: true,
      detail: `${audienceLabel} can run chats here once ${host.name} is back online and its sandbox is confirmed.`,
    };
  }

  if (!sharing.sandboxed) {
    return {
      label: "Teammate access paused",
      tone: "warning",
      audienceLabel,
      shared: true,
      detail: `The teammate sandbox on ${host.name} is off, so teammates can't run chats here until it is back on. Your own chats are not affected.`,
    };
  }

  return {
    label: "Sandboxed for teammates",
    tone: "success",
    audienceLabel,
    shared: true,
    detail: `${audienceLabel} can run chats on ${host.name}. Their chats run in a sandbox, apart from your files, sign-ins and other chats, and show as "Runs on ${host.name} (Sandboxed)". Your own chats keep full access.`,
  };
}

const SHARING_OPTIONS: ReadonlyArray<{
  value: HostSharingAudience;
  label: string;
  description: string;
}> = [
  {
    value: "personal",
    label: "Only you",
    description: "Private to you. Nobody else can run chats here.",
  },
  {
    value: "restricted",
    label: "Chosen teammates",
    description: "Pick who may run sandboxed chats here.",
  },
  {
    value: "workspace",
    label: "Everyone on the team",
    description: "Includes teammates who join later.",
  },
];

export function MachineTeammateAccess({
  host,
  teammates,
}: {
  host: Host;
  teammates: readonly MachineTeammate[];
}) {
  const updateSharing = useUpdateHostSharing();

  const [lastTarget, setLastTarget] = useState<MachineSharingTarget | null>(
    null,
  );

  const save = (target: MachineSharingTarget) => {
    setLastTarget(target);
    updateSharing.mutate({
      hostId: host.id,
      sandboxed: host.sharing?.sandboxed ?? false,
      ...target,
    });
  };

  return (
    <MachineTeammateAccessContent
      host={host}
      teammates={teammates}
      phase={updateSharing.phase}
      error={
        updateSharing.isError
          ? getMutationErrorMessage({
              error: updateSharing.error,
              fallbackMessage: `Couldn't change who can use ${host.name}.`,
            })
          : null
      }
      onChange={save}
      onRetry={lastTarget === null ? undefined : () => save(lastTarget)}
    />
  );
}

export function MachineTeammateAccessContent({
  host,
  teammates,
  phase,
  error,
  onChange,
  onRetry,
}: {
  host: Host;
  teammates: readonly MachineTeammate[];
  phase: HostSharingSavePhase;
  error: string | null;
  onChange: (target: MachineSharingTarget) => void;
  onRetry?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const sharing = host.sharing;
  const summary = machineSharingSummary(host, teammates);

  if (sharing === undefined || summary === null) return null;

  const checking = phase === "checking";
  const canStartSharing = host.status === "connected" && sharing.sandboxed;
  const sharingLocked = sharing.audience === "personal" && !canStartSharing;

  const selected: HostSharingAudience =
    sharing.audience === "personal" && picking && !sharingLocked
      ? "restricted"
      : sharing.audience;

  const allowed = new Set(sharing.allowedUserIds);

  const selectAudience = (audience: HostSharingAudience) => {
    if (audience === "restricted") {
      setPicking(true);

      if (sharing.audience === "workspace" && teammates.length > 0)
        onChange({
          audience: "restricted",
          allowedUserIds: teammates.map((teammate) => teammate.userId),
        });

      return;
    }

    setPicking(false);

    if (audience !== sharing.audience)
      onChange({ audience, allowedUserIds: [] });
  };

  const toggleTeammate = (userId: string, checked: boolean) => {
    const next = teammates
      .map((teammate) => teammate.userId)
      .filter((candidate) =>
        candidate === userId ? checked : allowed.has(candidate),
      );

    setPicking(true);
    onChange(
      next.length === 0
        ? { audience: "personal", allowedUserIds: [] }
        : { audience: "restricted", allowedUserIds: next },
    );
  };

  return (
    <SettingsSection
      title="Teammate access"
      description="Choose who else may run chats on this machine. Your own chats always keep full access."
    >
      <div className="space-y-2.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <StatusBadge tone={summary.tone}>{summary.label}</StatusBadge>
          {checking ? (
            <span
              role="status"
              className="inline-flex items-center gap-1.5 text-xs text-subtle-foreground"
            >
              <Icon name="Spinner" className="size-3.5 animate-spin" />
              Checking status…
            </span>
          ) : null}
        </div>
        <p className="text-xs leading-5 text-muted-foreground">
          {summary.detail}
        </p>
        {error === null ? null : (
          <div
            role="alert"
            className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-destructive-text"
          >
            <span className="min-w-0 break-words">{error}</span>
            {onRetry === undefined ? null : (
              <Button type="button" size="xs" variant="soft" onClick={onRetry}>
                Try again
              </Button>
            )}
          </div>
        )}
        <CollapsibleSection
          title="Manage access"
          description={summary.audienceLabel}
          open={open}
          onOpenChange={setOpen}
          className="-mx-1.5 border-t border-border pt-2"
          contentClassName="space-y-3 px-1.5 pt-2 pb-1"
        >
          <RadioGroup
            aria-label={`Who can run chats on ${host.name}`}
            value={selected}
            disabled={checking}
            onValueChange={(value) =>
              selectAudience(value as HostSharingAudience)
            }
            className="gap-2.5"
          >
            {SHARING_OPTIONS.map((option) => {
              const id = `machine-sharing-${host.id}-${option.value}`;
              const locked = sharingLocked && option.value !== "personal";

              return (
                <div key={option.value} className="flex items-start gap-2.5">
                  <RadioGroupItem
                    id={id}
                    value={option.value}
                    disabled={locked}
                    className="mt-0.5 shrink-0"
                  />
                  <label htmlFor={id} className="min-w-0 flex-1">
                    <span
                      className={cn(
                        "block text-sm",
                        locked ? "text-muted-foreground" : "text-foreground",
                      )}
                    >
                      {option.label}
                    </span>
                    <span className="mt-0.5 block text-xs leading-snug text-subtle-foreground">
                      {option.description}
                    </span>
                  </label>
                </div>
              );
            })}
          </RadioGroup>
          {sharingLocked ? (
            <p className="text-xs leading-5 text-subtle-foreground">
              {host.status === "connected"
                ? `Sharing needs the teammate sandbox, which is off on ${host.name}. It is turned on from that machine's own Omnyo setup.`
                : `Connect ${host.name} to confirm its sandbox before sharing it.`}
            </p>
          ) : null}
          {selected === "restricted" ? (
            teammates.length === 0 ? (
              <p className="text-xs leading-5 text-subtle-foreground">
                Nobody else is on the team yet.{" "}
                <Link
                  to={getSettingsRoutePath("team")}
                  className={cn(
                    "rounded-sm text-foreground underline underline-offset-2",
                    FOCUS_RING_CLASS,
                  )}
                >
                  Invite a teammate
                </Link>
              </p>
            ) : (
              <div
                role="group"
                aria-label="Teammates who can run chats here"
                className="ml-6.5 space-y-2 border-l border-border pl-3"
              >
                {teammates.map((teammate) => {
                  const id = `machine-sharing-${host.id}-user-${teammate.userId}`;

                  return (
                    <div
                      key={teammate.userId}
                      className="flex items-center gap-2.5"
                    >
                      <Checkbox
                        id={id}
                        checked={allowed.has(teammate.userId)}
                        disabled={checking}
                        onCheckedChange={(checked) =>
                          toggleTeammate(teammate.userId, checked === true)
                        }
                      />
                      <label
                        htmlFor={id}
                        className="min-w-0 truncate text-sm text-foreground"
                      >
                        {teammate.name}
                      </label>
                    </div>
                  );
                })}
                {allowed.size === 0 ? (
                  <p className="text-xs leading-5 text-subtle-foreground">
                    Nobody is chosen yet, so this machine stays private.
                  </p>
                ) : null}
              </div>
            )
          ) : null}
        </CollapsibleSection>
      </div>
    </SettingsSection>
  );
}
