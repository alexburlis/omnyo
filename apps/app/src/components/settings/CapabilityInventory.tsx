import { useState, useEffect } from "react";
import { Link } from "react-router-dom";
import type { Host, Environment } from "@omnyo/domain";
import type { EnvironmentCapabilities } from "@omnyo/server-contract";
import { Button } from "@omnyo/shared-ui/button";
import { useTeamMe } from "@/lib/team";
import { sdk } from "@/lib/sdk";
import { wsManager } from "@/lib/ws";

const evidence = [
  ["installed", "Installed"],
  ["configured", "Configured"],
  ["authorized", "Authorized"],
  ["interactive", "Interactive"],
  ["unattended", "Unattended"],
  ["observed", "Observed working"],
] as const;

const stateMessage = {
  offline: "Machine offline. Reconnect to check capabilities.",
  unsupported: "This machine needs an update to report capabilities.",
  changed: "Settings changed during the check. Refresh to try again.",
  unavailable: "Could not check this environment. Verify access and refresh.",
};

type Mode = "interactive" | "unattended";

type Observation = Extract<EnvironmentCapabilities, { state: "current" }>;

type State = EnvironmentCapabilities | { state: "checking" };

export function CapabilityDetails({
  data,
  mode,
  historical,
}: {
  data: Observation;
  mode: Mode;
  historical: boolean;
}) {
  return (
    <div className="min-w-0 space-y-2 break-words text-sm">
      <p className="text-muted-foreground">
        {historical ? "Historical observation" : "Checked"}{" "}
        {new Date(data.observedAt).toLocaleString()} · Permission limit{" "}
        {data.maximumPermission}
      </p>
      {data.rows.map((row, index) => (
        <details key={row.source + index} className="rounded-md border p-2">
          <summary className="cursor-pointer break-words font-medium">
            {row.label} ·{" "}
            {historical
              ? "Historical"
              : row[mode] === "yes"
                ? "Eligible for " + mode + " work"
                : row[mode] === "no"
                  ? "Unavailable for " + mode + " work"
                  : mode + " access unknown"}
          </summary>
          <p className="py-1 text-muted-foreground">
            {row.source} · {row.account} · {row.version ?? "Version unknown"}
          </p>
          <dl className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-1">
            {evidence.map(([key, title]) => (
              <div key={key}>
                <dt>{title}</dt>
                <dd className="capitalize text-muted-foreground">
                  {historical &&
                  (key === "interactive" ||
                    key === "unattended" ||
                    key === "authorized")
                    ? "unknown"
                    : row[key]}
                </dd>
              </div>
            ))}
          </dl>
          <p className="mt-1">
            {historical ? "Refresh when connected." : row.next}
          </p>
        </details>
      ))}
    </div>
  );
}

function InventoryProbe({
  host,
  environmentId,
  mode,
}: {
  host: Host;
  environmentId: string;
  mode: Mode;
}) {
  const [state, setState] = useState<State>({ state: "checking" });
  const [refresh, setRefresh] = useState(0);
  const [last, setLast] = useState<Observation | null>(null);
  const online = host.status === "connected";
  useEffect(() => {
    if (!online) {
      setState({ state: "offline" });

      return;
    }

    const controller = new AbortController();

    const discard = () => {
      controller.abort();
      setLast(null);
      setState({ state: "changed" });
    };

    const unsubscribe = wsManager.onChanged((message) => {
      if (
        (message.entity === "system" &&
          message.changes.some((change) =>
            [
              "config-changed",
              "provider-registrations-changed",
              "plugins-changed",
              "team-changed",
            ].includes(change),
          )) ||
        (message.entity === "environment" && message.id === environmentId)
      )
        discard();
    });

    setState({ state: "checking" });
    void sdk.environments
      .capabilities({ environmentId, signal: controller.signal })
      .then((response) => {
        if (controller.signal.aborted) return;
        setState(response);

        if (response.state === "current") setLast(response);
        else if (response.state !== "offline") setLast(null);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setLast(null);
          setState({ state: "unavailable" });
        }
      });

    return () => {
      controller.abort();
      unsubscribe();
    };
  }, [
    environmentId,
    online,
    refresh,
    host.maxPermissionMode,
    host.runtimeVersion,
    host.lastRejectedProtocolVersion,
    host.availability,
    host.lifecycle.phase,
  ]);
  const display = online ? state : { state: "offline" as const };

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setRefresh((i) => i + 1)}
          disabled={!online}
        >
          Refresh
        </Button>
        <Link className="underline" to="/settings/providers">
          Provider settings
        </Link>
      </div>
      <p role="status">
        {display.state === "checking"
          ? "Checking capabilities…"
          : display.state === "current"
            ? "Showing " + mode + " readiness. Each launch checks access again."
            : stateMessage[display.state]}
      </p>
      {display.state === "current" ? (
        <CapabilityDetails data={display} mode={mode} historical={false} />
      ) : display.state === "offline" && last ? (
        <CapabilityDetails data={last} mode={mode} historical />
      ) : null}
    </>
  );
}

function MachineInventory({
  projectId,
  host,
  mode,
}: {
  projectId: string;
  host: Host;
  mode: Mode;
}) {
  const [environments, setEnvironments] = useState<Environment[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [chosen, setChosen] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    void sdk.environments
      .list({
        projectId,
        hostId: host.id,
        status: "ready",
        signal: controller.signal,
      })
      .then((data) => {
        if (!controller.signal.aborted)
          setEnvironments(
            data.filter(
              (e) => e.hostId === host.id && e.projectId === projectId,
            ),
          );
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });

    return () => controller.abort();
  }, [host.id, projectId]);

  if (failed)
    return <p role="status">Could not list environments. Reopen to retry.</p>;

  if (!environments) return <p role="status">Loading environments…</p>;
  const env = environments.find((e) => e.id === chosen) ?? environments[0];

  if (!env)
    return <p role="status">Select a machine with a ready environment.</p>;

  return (
    <>
      <label className="block">
        Environment
        <select
          className="ml-1 max-w-full rounded-md border bg-background p-1"
          value={env.id}
          onChange={(e) => setChosen(e.target.value)}
        >
          {environments.map((e, i) => (
            <option key={e.id} value={e.id}>
              {e.name || e.branchName || "Checkout " + (i + 1)}
            </option>
          ))}
        </select>
      </label>
      <InventoryProbe
        key={env.id}
        host={host}
        environmentId={env.id}
        mode={mode}
      />
    </>
  );
}

export function CapabilityInventory({
  projectId,
  hosts,
}: {
  projectId: string;
  hosts: Host[];
}) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState("");
  const [mode, setMode] = useState<Mode>("interactive");
  const owner = useTeamMe({ enabled: open }).data;

  const host =
    hosts.find((h) => h.id === selected) ?? (selected ? undefined : hosts[0]);

  return (
    <details
      onToggle={(e) => setOpen(e.currentTarget.open)}
      className="min-w-0 space-y-3 rounded-md border p-3 text-sm"
    >
      <summary className="cursor-pointer font-medium">
        Machine capabilities
      </summary>
      {open && owner?.role === "owner" ? (
        <>
          <label className="block">
            Machine
            <select
              className="ml-1 max-w-full rounded-md border bg-background p-1"
              value={host?.id ?? ""}
              onChange={(e) => setSelected(e.target.value)}
            >
              {!host && <option value="">Select a machine</option>}
              {hosts.map((h) => (
                <option key={h.id} value={h.id}>
                  {h.name}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            Mode{" "}
            <select
              className="rounded-md border bg-background p-1"
              value={mode}
              onChange={(e) =>
                setMode(
                  e.target.value === "interactive"
                    ? "interactive"
                    : "unattended",
                )
              }
            >
              <option value="interactive">Interactive chat</option>
              <option value="unattended">Unattended work</option>
            </select>
          </label>
          {host ? (
            <MachineInventory
              key={JSON.stringify([
                owner.userId,
                owner.relayUserId,
                host.id,
                projectId,
              ])}
              projectId={projectId}
              host={host}
              mode={mode}
            />
          ) : (
            <p>Select a machine to check its tools.</p>
          )}
        </>
      ) : open ? (
        <p>
          {owner
            ? "Only the owner can inspect capabilities."
            : "Checking access…"}
        </p>
      ) : null}
    </details>
  );
}
