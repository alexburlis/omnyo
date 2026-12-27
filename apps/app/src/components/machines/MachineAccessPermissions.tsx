import { CrossProjectCommands } from "./CrossProjectCommands";
import { MachineRowSwitch } from "./MachineRowControls";
import { Switch } from "@omnyo/shared-ui/switch";
import { createContext, useContext, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import type { useTeamMe } from "@/lib/team";
import type { Host } from "@omnyo/domain";
import type {
  MachineAccessEvent,
  MachineAccessGrant,
  MachineAccessState,
} from "@omnyo/server-contract";
import { Button } from "@omnyo/shared-ui/button";
import { DelayedLoading } from "@omnyo/shared-ui/delayed-loading";
import {
  SettingsRow,
  SettingsRowList,
  SettingsWithControl,
} from "@/components/ui/settings-section";
import {
  useMachineAccess,
  useMachineAccessAction,
} from "@/hooks/cache-owners/machine-access-cache-owner";
import {
  accessKinds,
  MachineAccessRecovery,
  MachineAccessRequestCard,
  MachineAccessSummary,
} from "./MachineAccessRequestCard";

type Automation = MachineAccessState["automations"][number];

const decisions: Record<MachineAccessEvent["decision"], string> = {
  once: "Allowed once",
  chat: "Allowed for this chat",
  project: "Allowed for all project chats",
  automation: "Allowed for this automation",
  deny: "Denied",
  expired: "Expired",
  revoke: "Revoked",
};

function Grant({ entry }: { entry: MachineAccessGrant }) {
  const { pending, submit, failed } = useMachineAccessAction(entry.id);

  return (
    <SettingsRow>
      <div className="min-w-0 flex-1">
        <MachineAccessSummary entry={entry} />
        <p className="text-xs">{decisions[entry.scope]}</p>
        {failed && (
          <p role="alert" className="text-xs">
            Couldn’t confirm revocation. Check the grant and try again.
          </p>
        )}
      </div>
      <Button
        type="button"
        size="xs"
        variant="soft"
        disabled={pending}
        onClick={() => submit({ kind: "revoke", json: { id: entry.id } })}
      >
        Revoke
      </Button>
    </SettingsRow>
  );
}

const selectClass =
  "block w-full rounded-md border border-input bg-background p-1.5 text-sm";

const capabilities: Exclude<MachineAccessGrant["capability"], "spawn">[] = [
  "command",
  "read",
  "write",
  "inspect",
];

function unavailableReason(host: Host) {
  if (host.lifecycle.phase !== "active") return "This machine is inactive.";

  if (host.availability !== "available") return "This machine is away.";

  if (host.executionEnabled === false) return "Agent execution is off.";

  if (host.maxPermissionMode !== "full") return "This requires Full Access.";

  if (host.sharing?.sandboxed)
    return "Sandboxed machines require separate approval.";

  return null;
}

function AutomationPermission({
  automation,
  hosts,
  grants,
  onGranted,
}: {
  automation: Automation;
  hosts: readonly Host[];
  grants: MachineAccessGrant[];
  onGranted: () => void;
}) {
  const { automationId, fingerprint, sourceHostId } = automation;
  const { pending, submit, failed } = useMachineAccessAction(automationId);
  const [targetId, setTargetId] = useState("");
  const [selection, setSelection] = useState("");

  const targets = hosts.filter(
    (host) => host.id !== sourceHostId && unavailableReason(host) === null,
  );

  const target = targets.find((host) => host.id === targetId);
  const capability = capabilities.find((value) => value === selection);

  const granted = grants.some(
    (grant) =>
      grant.scope === "automation" &&
      grant.automationId === automationId &&
      grant.sourceHostId === sourceHostId &&
      grant.targetHostId === targetId &&
      grant.capability === capability,
  );

  return (
    <div className="space-y-2">
      <div className="grid gap-2 @min-[28rem]/settings:grid-cols-2">
        <label className="min-w-0">
          Target machine
          <select
            className={selectClass}
            value={target?.id ?? ""}
            disabled={pending}
            onChange={(event) => setTargetId(event.target.value)}
          >
            <option value="">
              {targets.length ? "Select a machine" : "No available machines"}
            </option>
            {targets.map((host) => (
              <option key={host.id} value={host.id}>
                {host.name} · {host.id}
              </option>
            ))}
          </select>
        </label>
        <label className="min-w-0">
          Access
          <select
            className={selectClass}
            value={selection}
            disabled={pending}
            onChange={(event) => setSelection(event.target.value)}
          >
            <option value="">Select access</option>
            {capabilities.map((value) => (
              <option key={value} value={value}>
                {accessKinds[value].label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {capability ? (
        <p>
          {accessKinds[capability].warning}{" "}
          {capability === "command"
            ? "Future runs can issue any command on this machine."
            : "This applies across the target machine on future runs."}
        </p>
      ) : null}
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={pending || !capability || !target || granted}
        onClick={() => {
          if (!target || !capability || granted) return;

          submit(
            {
              kind: "authorize",
              json: {
                automationId,
                fingerprint,
                sourceHostId,
                targetHostId: target.id,
                capability,
              },
            },
            { onSuccess: onGranted },
          );
        }}
      >
        {granted ? "Already allowed" : "Allow automation"}
      </Button>
      {failed ? (
        <p role="alert">
          Couldn’t confirm access. Check the automation and try again.
        </p>
      ) : null}
    </div>
  );
}

function automationKey(entry: Automation) {
  return JSON.stringify([
    entry.automationId,
    entry.sourceHostId,
    entry.fingerprint,
  ]);
}

function AutomationAccess({
  state,
  hosts,
}: {
  state: MachineAccessState;
  hosts: readonly Host[];
}) {
  const [key, setKey] = useState("");

  const automation = state.automations.find(
    (entry) => automationKey(entry) === key,
  );

  const source = hosts.find((host) => host.id === automation?.sourceHostId);

  return (
    <div className="space-y-2 text-xs">
      <h3 className="text-sm font-medium">Preapprove an automation</h3>
      <label className="block">
        Automation
        <select
          className={selectClass}
          value={automation ? key : ""}
          onChange={(event) => setKey(event.target.value)}
        >
          <option value="">Select an automation</option>
          {state.automations.map((entry) => (
            <option key={automationKey(entry)} value={automationKey(entry)}>
              {entry.name} · {entry.automationId}
            </option>
          ))}
        </select>
      </label>
      {automation && (
        <>
          <p className="wrap-anywhere">
            From <bdi>{source?.name}</bdi> <bdi>{automation.sourceHostId}</bdi>{" "}
            · Project <bdi>{automation.projectId}</bdi>
          </p>
          <AutomationPermission
            key={key}
            automation={automation}
            hosts={hosts}
            grants={state.grants}
            onGranted={() => setKey("")}
          />
        </>
      )}
    </div>
  );
}

const AccessContext = createContext<MachineAccessState | null>(null);

export function MachineAutomaticAccess({
  host,
  detail = false,
}: {
  host: Host;
  detail?: boolean;
}) {
  const state = useContext(AccessContext);

  if (!state?.automatic || host.type !== "persistent") return null;
  const grant = state.automatic.find((entry) => entry.targetHostId === host.id);

  return (
    <AutomaticAccessControl
      host={host}
      detail={detail}
      grantId={grant?.id}
      globalEnabled={Boolean(state.globalAutomatic?.grantId)}
    />
  );
}

function useAutomaticAccess({
  target,
  grantId,
  label,
  help,
  disabled,
}: {
  target: Host | "all";
  grantId: string | null | undefined;
  label: string;
  help: string;
  disabled?: boolean;
}) {
  const { pending, submit, failed } = useMachineAccessAction(
    target === "all" ? "global-automatic" : "automatic:" + target.id,
  );

  const control = (
    <Switch
      checked={Boolean(grantId)}
      disabled={pending || disabled}
      aria-label={label}
      aria-description={help}
      onCheckedChange={(checked) => {
        if (checked && !grantId)
          submit({
            kind: "automatic",
            json:
              target === "all"
                ? { allMachines: true }
                : { targetHostId: target.id },
          });
        else if (!checked && grantId)
          submit({ kind: "revoke", json: { id: grantId } });
      }}
    />
  );

  const error = failed && (
    <p role="alert" className="mt-1 text-xs text-destructive-text">
      Couldn’t update access. Try again.
    </p>
  );

  return { control, error };
}

function GlobalAutomaticAccess({ grantId }: { grantId: string | null }) {
  const label = "Auto access for all machines";

  const help =
    "Visible chats can inspect tools, manage files and run any command on current and future persistent machines with Full Access. This approves pending requests too. Automations and child launches still need approval. Turning this off keeps individual rules.";

  const { control, error } = useAutomaticAccess({
    target: "all",
    grantId,
    label,
    help,
  });

  return (
    <div
      id="automatic-machine-access"
      className="rounded-xl border border-border bg-card p-3.5"
    >
      <SettingsWithControl label={label} description={help}>
        {control}
      </SettingsWithControl>
      {error}
    </div>
  );
}

function AutomaticAccessControl({
  host,
  detail,
  grantId,
  globalEnabled,
}: {
  host: Host;
  detail: boolean;
  grantId: string | undefined;
  globalEnabled: boolean;
}) {
  const reason = unavailableReason(host);

  const description = globalEnabled
    ? "Auto access is on for all machines. This rule applies when you turn it off in Settings → Machines."
    : "Chats in all projects can inspect tools, manage files and run any command here. Off keeps saved rules. Automations and child launches need separate approval.";

  const help = reason ? (grantId ? "Paused. " : "") + reason : description;

  const { control, error } = useAutomaticAccess({
    target: host,
    grantId,
    help,
    label: globalEnabled
      ? "Keep auto access to " + host.name + " when global access is off"
      : "Automatic access to " + host.name,
    disabled: !grantId && reason !== null,
  });

  return (
    <div
      data-row-action
      className={detail ? "min-w-0" : "flex-1 @min-[40rem]/settings:flex-none"}
    >
      {detail ? (
        <SettingsWithControl
          label={
            globalEnabled
              ? "Keep auto access when global access is off"
              : "Automatic access from other machines"
          }
          description={help}
        >
          {control}
        </SettingsWithControl>
      ) : (
        <MachineRowSwitch
          label={
            reason && grantId
              ? "Auto access paused"
              : globalEnabled
                ? "Keep auto access"
                : "Auto access"
          }
          help={help}
        >
          {control}
        </MachineRowSwitch>
      )}
      {error}
    </div>
  );
}

function RecentDecisions({ state }: { state: MachineAccessState }) {
  const history = [
    ...state.audit,
    ...(state.automaticAudit ?? []),
    ...(state.globalAutomatic?.audit ?? []).map((entry) => ({
      ...entry,
      targetName: "All machines",
    })),
  ].sort((a, b) => b.createdAt - a.createdAt);

  return (
    <details className="text-sm open:space-y-2">
      <summary className="cursor-pointer">
        Recent decisions ({history.length})
      </summary>
      <div className="max-h-80 overflow-y-auto">
        <SettingsRowList>
          {history.map((entry) => (
            <SettingsRow key={entry.id} className="flex-col items-start gap-1">
              {"decision" in entry ? (
                <>
                  <MachineAccessSummary entry={entry} />
                  <p className="text-xs">{decisions[entry.decision]}</p>
                </>
              ) : (
                <p className="text-sm">
                  Automatic access {entry.enabled ? "enabled" : "disabled"} ·{" "}
                  <bdi>{entry.targetName}</bdi>
                </p>
              )}
              <time className="text-xs text-muted-foreground">
                {new Date(entry.createdAt).toLocaleString()}
              </time>
            </SettingsRow>
          ))}
        </SettingsRowList>
      </div>
    </details>
  );
}

export function MachineAccessPermissions({
  profile,
  hosts,
  children,
  targetId,
}: {
  profile: ReturnType<typeof useTeamMe>;
  hosts: readonly Host[];
  children?: ReactNode;
  targetId?: string;
}) {
  const ownerId =
    profile.isSuccess && profile.data.role === "owner"
      ? profile.data.userId
      : null;

  const query = useMachineAccess(ownerId, "settings");
  const state = ownerId && query.isSuccess ? query.data : null;

  const requests =
    state?.requests.filter(
      (entry) => !targetId || entry.targetHostId === targetId,
    ) ?? [];

  return (
    <AccessContext.Provider value={state}>
      {profile.isError && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
          Couldn’t load your profile to check machine access.
          <Button
            size="sm"
            type="button"
            variant="outline"
            disabled={profile.isFetching}
            onClick={() => void profile.refetch()}
          >
            Retry
          </Button>
        </div>
      )}
      {ownerId && query.isError && <MachineAccessRecovery query={query} />}
      {ownerId && query.isPending && (
        <DelayedLoading>Loading permissions…</DelayedLoading>
      )}
      {state?.globalAutomatic && !targetId && (
        <GlobalAutomaticAccess grantId={state.globalAutomatic.grantId} />
      )}
      {requests.length > 0 && (
        <section
          id="pending-machine-requests"
          aria-label="Pending requests"
          className="space-y-3 rounded-xl border border-border bg-card p-3.5"
        >
          <h3 className="text-sm font-medium">Pending requests</h3>
          {requests.map((entry) => (
            <MachineAccessRequestCard key={entry.id} entry={entry} />
          ))}
        </section>
      )}
      {children}
      {state && !targetId && (
        <div className="divide-y divide-border rounded-xl border border-border bg-card px-3.5">
          {requests.length > 0 && (
            <Link
              className="block py-3 text-sm font-medium underline underline-offset-4"
              to="#pending-machine-requests"
            >
              Review pending requests
            </Link>
          )}
          {state.crossProject && (
            <CrossProjectCommands policy={state.crossProject} hosts={hosts} />
          )}
          <details className="py-3 text-sm open:space-y-3">
            <summary className="cursor-pointer font-medium">
              Saved rules ({state.grants.length})
            </summary>
            {state.grants.length ? (
              <SettingsRowList>
                {state.grants.map((entry) => (
                  <Grant key={entry.id} entry={entry} />
                ))}
              </SettingsRowList>
            ) : (
              <p className="text-xs text-subtle-foreground">
                No saved permissions.
              </p>
            )}
          </details>
          {state.automations.length > 0 && (
            <details className="py-3 text-sm open:space-y-3">
              <summary className="cursor-pointer font-medium">
                Automation access
              </summary>
              <AutomationAccess state={state} hosts={hosts} />
            </details>
          )}
          <div className="py-3">
            <RecentDecisions state={state} />
          </div>
        </div>
      )}
    </AccessContext.Provider>
  );
}
