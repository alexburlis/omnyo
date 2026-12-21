import { useState } from "react";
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
  SettingsSection,
} from "@/components/ui/settings-section";
import {
  useMachineAccess,
  useMachineAccessAction,
} from "@/hooks/cache-owners/machine-access-cache-owner";
import {
  accessKinds,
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

const capabilities: MachineAccessGrant["capability"][] = [
  "command",
  "read",
  "write",
  "inspect",
];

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
    (host) =>
      host.id !== sourceHostId &&
      host.availability === "available" &&
      host.lifecycle.phase === "active" &&
      host.executionEnabled !== false &&
      host.maxPermissionMode === "full" &&
      !host.sharing?.sandboxed,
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

export function MachineAccessPermissions({
  ownerId,
  hosts,
}: {
  ownerId: string;
  hosts: readonly Host[];
}) {
  const query = useMachineAccess(ownerId, "settings");
  const state = query.data;

  return (
    <SettingsSection
      title="Cross-machine access"
      description="Saved permissions apply to the entire target machine for the selected action."
      bodyClassName="space-y-4"
    >
      {query.isError ? (
        <p role="alert" className="text-sm">
          Couldn’t load machine access. Retrying…
        </p>
      ) : !state ? (
        <DelayedLoading>Loading permissions…</DelayedLoading>
      ) : (
        <>
          {state.requests.length > 0 && (
            <div className="space-y-3">
              <h3 className="text-sm font-medium">Pending requests</h3>
              {state.requests.map((entry) => (
                <MachineAccessRequestCard key={entry.id} entry={entry} />
              ))}
            </div>
          )}
          <div className="space-y-2">
            <h3 className="text-sm font-medium">Current permissions</h3>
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
          </div>
          {state.automations.length > 0 && (
            <AutomationAccess state={state} hosts={hosts} />
          )}
          <details className="space-y-2 text-sm">
            <summary>Recent decisions ({state.audit.length})</summary>
            <div className="max-h-80 overflow-y-auto">
              <SettingsRowList>
                {state.audit.map((entry) => (
                  <SettingsRow
                    key={entry.id}
                    className="flex-col items-start gap-1"
                  >
                    <MachineAccessSummary entry={entry} />
                    <p className="text-xs">
                      {decisions[entry.decision]} ·{" "}
                      {new Date(entry.createdAt).toLocaleString()}
                    </p>
                  </SettingsRow>
                ))}
              </SettingsRowList>
            </div>
          </details>
        </>
      )}
    </SettingsSection>
  );
}
