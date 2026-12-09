import { useEffect, useRef, useState } from "react";
import {
  boundedFrontendRead,
  identifyPluginError,
  PLUGIN_READ_DEADLINE_MS,
} from "@/lib/plugin-request-error";
import {
  usePluginFrontendActive,
  usePluginFrontendError,
} from "@/lib/plugin-frontend-boot-state";
import { retryPluginFrontends } from "@/lib/plugin-frontend-lazy";
import { useNavigate } from "react-router-dom";
import { Button } from "@omnyo/shared-ui/button";
import { EmptyStateBlock } from "@omnyo/shared-ui/empty-state";
import { Icon } from "@omnyo/shared-ui/icon";
import {
  PluginPageLoad,
  PluginPanelLoading,
} from "@/components/plugin/PluginPageLoad";
import { PluginSlotMount } from "@/components/plugin/PluginSlotMount";
import { usePluginFrontendsSettled } from "@/lib/plugin-frontend-boot-state";
import { usePluginSlots } from "@/lib/plugin-slots";
import { getPluginsRoutePath } from "@/lib/route-paths";

import {
  getMergedGraphSubPath,
  STATE_MACHINES_PANEL,
} from "@/lib/workflow-panel-routes";

interface PluginPanelViewProps {
  pluginId: string;
  panelPath: string;
  subPath: string;
}

export function PluginPanelUnavailable({
  onOpenPlugins,
}: {
  onOpenPlugins: () => void;
}) {
  return (
    <div className="flex min-h-[60dvh] items-center justify-center">
      <EmptyStateBlock
        icon="Puzzle"
        title="This plugin panel is not available"
        description="The plugin that adds this panel is turned off, not running or was removed. Check it in your installed plugins to bring the panel back."
        actions={
          <Button type="button" size="sm" onClick={onOpenPlugins}>
            Go to installed plugins
            <Icon name="ArrowRight" aria-hidden />
          </Button>
        }
      />
    </div>
  );
}

export function PluginPanelView({
  pluginId,
  panelPath,
  subPath,
}: PluginPanelViewProps) {
  const navigate = useNavigate();
  const { navPanels } = usePluginSlots();
  const pluginsSettled = usePluginFrontendsSettled();

  const graphSubPath = getMergedGraphSubPath(
    { pluginId, path: panelPath },
    subPath,
  );

  const address =
    graphSubPath === undefined
      ? { pluginId, path: panelPath }
      : STATE_MACHINES_PANEL;

  const frontendError = usePluginFrontendError(address.pluginId);
  const frontendActive = usePluginFrontendActive(address.pluginId);
  const [attempt, setAttempt] = useState(0);
  const [missingError, setMissingError] = useState<Error | null>(null);
  const retryToken = useRef(0);
  const retryPending = useRef(false);
  const [retrying, setRetrying] = useState(false);
  useEffect(() => {
    retryToken.current += 1;
    retryPending.current = false;
    setRetrying(false);

    return () => {
      retryToken.current += 1;
    };
  }, [address.pluginId, address.path]);

  const panel =
    navPanels.find(
      (candidate) =>
        candidate.pluginId === address.pluginId &&
        candidate.path === address.path,
    ) ?? null;

  useEffect(() => {
    setMissingError(null);

    if (panel || frontendError || (pluginsSettled && !frontendActive)) return;

    if (pluginsSettled && frontendActive) {
      setMissingError(
        identifyPluginError(
          address.pluginId,
          "frontend",
          new Error(
            `The plugin loaded but did not register panel ${address.path}.`,
          ),
          "frontend",
        ),
      );

      return;
    }

    const timer = setTimeout(() => {
      setMissingError(
        identifyPluginError(
          address.pluginId,
          "frontend",
          Object.assign(
            new Error(
              `Panel ${address.path} did not register within ${PLUGIN_READ_DEADLINE_MS / 1000} seconds.`,
            ),
            { code: "timeout" },
          ),
          "frontend",
        ),
      );
    }, PLUGIN_READ_DEADLINE_MS);

    return () => clearTimeout(timer);
  }, [
    address.pluginId,
    address.path,
    panel,
    attempt,
    frontendError,
    frontendActive,
    pluginsSettled,
  ]);

  const error = missingError ?? frontendError;

  const retry = () => {
    if (retryPending.current) return;
    retryPending.current = true;
    setRetrying(true);
    const token = ++retryToken.current;
    setMissingError(null);
    setAttempt((value) => value + 1);
    void boundedFrontendRead(retryPluginFrontends(), "Plugin retry")
      .catch((cause: unknown) => {
        if (token === retryToken.current)
          setMissingError(
            identifyPluginError(
              address.pluginId,
              "frontend",
              cause,
              "frontend",
            ),
          );
      })
      .finally(() => {
        if (token === retryToken.current) {
          retryToken.current += 1;
          retryPending.current = false;
          setRetrying(false);
        }
      });
  };

  return (
    <div
      className="-m-4 flex min-h-0 flex-1 flex-col overflow-hidden md:-m-5"
      data-testid="plugin-panel-body"
    >
      {panel === null ? (
        error ? (
          <div role="alert" className="flex flex-col items-center gap-3 p-6">
            <p>{error.message}</p>
            <Button disabled={retrying} onClick={retry}>
              Try again
            </Button>
            <Button
              variant="outline"
              onClick={() =>
                navigate(`${getPluginsRoutePath()}?view=installed`)
              }
            >
              Go to installed plugins
            </Button>
          </div>
        ) : pluginsSettled ? (
          <PluginPanelUnavailable
            onOpenPlugins={() =>
              navigate(`${getPluginsRoutePath()}?view=installed`)
            }
          />
        ) : (
          <PluginPanelLoading />
        )
      ) : (
        <PluginPageLoad
          key={`${panel.pluginId}/${panel.id}/${panel.generation}`}
          pluginId={panel.pluginId}
        >
          <PluginSlotMount
            pluginId={panel.pluginId}
            slotKind="navPanel"
            slotId={panel.id}
          >
            <panel.component subPath={graphSubPath ?? subPath} />
          </PluginSlotMount>
        </PluginPageLoad>
      )}
    </div>
  );
}
