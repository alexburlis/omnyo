import {
  AUTOMATIONS_PLUGIN_ID,
  AUTOMATIONS_ROUTE_PATH,
  getPluginPanelRoutePath,
} from "@/lib/route-paths";

const WORKFLOWS_PANEL = {
  pluginId: AUTOMATIONS_PLUGIN_ID,
  path: "automations",
};

export const STATE_MACHINES_PANEL = {
  pluginId: "state-machines",
  path: "machines",
};

export const WORKFLOW_GRAPHS_PATH = `${AUTOMATIONS_ROUTE_PATH}/graphs`;

const stateMachinesPath = getPluginPanelRoutePath(STATE_MACHINES_PANEL);

interface PanelAddress {
  pluginId: string;
  path: string;
}

export function isStateMachinesPanel(panel: PanelAddress): boolean {
  return (
    panel.pluginId === STATE_MACHINES_PANEL.pluginId &&
    panel.path === STATE_MACHINES_PANEL.path
  );
}

export function hasWorkflowsPanel(panels: readonly PanelAddress[]): boolean {
  return panels.some(
    (panel) =>
      panel.pluginId === WORKFLOWS_PANEL.pluginId &&
      panel.path === WORKFLOWS_PANEL.path,
  );
}

export function getMergedGraphSubPath(
  panel: PanelAddress,
  subPath: string,
): string | undefined {
  if (
    panel.pluginId === WORKFLOWS_PANEL.pluginId &&
    panel.path === WORKFLOWS_PANEL.path &&
    subPath.startsWith("graphs/") &&
    subPath.length > "graphs/".length
  ) {
    return subPath.slice("graphs/".length);
  }
}

export function getWorkflowGraphPath(subPath = ""): string {
  return getPluginPanelRoutePath({
    ...WORKFLOWS_PANEL,
    subPath: `graphs/${subPath}`,
  });
}

/**
 * A machine and its runs ("m/<id>/…") belong to a project, so they keep the
 * State machines address: the project sidebar links there and the breadcrumbs
 * name the project, machine and run. Only the machine catalog (list, new,
 * attention) lives under Workflows › State machines.
 */
export function isMachineScopedSubPath(subPath: string | undefined): boolean {
  return subPath === "m" || subPath?.startsWith("m/") === true;
}

/** Where `toPluginPanel("machines", { subPath })` lands while Workflows is installed. */
export function getStateMachinesPanelPath(subPath = ""): string {
  return isMachineScopedSubPath(subPath)
    ? getPluginPanelRoutePath({ ...STATE_MACHINES_PANEL, subPath })
    : getWorkflowGraphPath(subPath);
}

/** Sends a stale address to the one page that owns it, or null when it is already canonical. */
export function getLegacyGraphRedirect(pathname: string): string | null {
  if (pathname === stateMachinesPath) return WORKFLOW_GRAPHS_PATH;

  if (pathname.startsWith(`${stateMachinesPath}/`)) {
    const subPath = pathname.slice(stateMachinesPath.length + 1);

    return isMachineScopedSubPath(subPath)
      ? null
      : `${WORKFLOW_GRAPHS_PATH}/${subPath}`;
  }

  if (pathname.startsWith(`${WORKFLOW_GRAPHS_PATH}/`)) {
    const subPath = pathname.slice(WORKFLOW_GRAPHS_PATH.length + 1);

    return isMachineScopedSubPath(subPath)
      ? `${stateMachinesPath}/${subPath}`
      : null;
  }

  return null;
}
