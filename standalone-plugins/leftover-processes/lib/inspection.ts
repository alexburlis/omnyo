import { formatBytes, formatProcessCount } from "./format";

type HostInspection = {
  status: string;
  failures: readonly string[];
  inventory?: {
    devices: readonly { advisory?: { kind: string } | undefined }[];
    failures: readonly string[];
    simulatorAdvisories?: readonly { kind: string }[];
  };
  orphanDaemons?: readonly { disposition: { kind: string } }[];
};

export function inspectionStatus(
  hosts: readonly HostInspection[],
): "complete" | "partial" | "failed" {
  const observed = hosts.filter((host) => host.status === "ok");

  if (hosts.length > 0 && observed.length === 0) return "failed";

  return observed.length < hosts.length ||
    observed.some((host) => host.failures.length > 0 || (host.inventory?.failures.length ?? 0) > 0)
    ? "partial"
    : "complete";
}

export function inspectionSummary(list: {
  hosts: readonly HostInspection[];
  processCount: number;
  memoryBytes: number;
  cuaResources?: readonly { transition: { kind: string } }[];
}): string {
  const count = list.hosts.reduce((sum, h) => sum + (h.inventory?.devices.length ?? 0), 0);

  const orphanCount = list.hosts.reduce((sum, h) => sum + (h.orphanDaemons?.length ?? 0), 0);

  const advisoryCount = list.hosts.reduce(
    (sum, h) =>
      sum +
      (h.inventory?.devices.filter((d) => d.advisory?.kind === "explicit-user-shutdown").length ??
        0) +
      (h.inventory?.simulatorAdvisories?.length ?? 0),
    0,
  );

  const resources =
    list.cuaResources?.filter((resource) => resource.transition.kind !== "stopped").length ?? 0;

  const tracked =
    resources > 0 ? `${resources} Cua ${resources === 1 ? "runtime" : "runtimes"} tracked.` : "";

  const extras = [
    ...(orphanCount > 0
      ? [`${orphanCount} orphaned ${orphanCount === 1 ? "daemon" : "daemons"}`]
      : []),
    ...(advisoryCount > 0
      ? [
          `${advisoryCount} simulator ${advisoryCount === 1 ? "advisory" : "advisories"} (manual shutdown only)`,
        ]
      : []),
  ].join("; ");

  const status = inspectionStatus(list.hosts);

  if (status === "failed")
    return `Inspection failed. Resource usage is unknown.${tracked ? ` ${tracked}` : ""}`;

  const observed =
    (count > 0 ? String(count) + (count === 1 ? " device. " : " devices. ") : "") +
    `${formatBytes(list.memoryBytes)} in ${formatProcessCount(list.processCount)}`;

  const withExtras = extras ? `${observed}. ${extras}` : observed;

  if (status === "partial") return `Inspection incomplete. Observed ${withExtras}.`;

  if (count > 0) return withExtras + (tracked ? " " + tracked : "");

  if (resources > 0) return list.processCount === 0 ? tracked : `${withExtras}. ${tracked}`;

  return list.processCount === 0 && !extras ? "Nothing left running." : withExtras;
}
