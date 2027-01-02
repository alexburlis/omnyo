import { useEffect, useRef, useState } from "react";
import {
  boundedFrontendRead,
  identifyPluginError,
  PLUGIN_READ_DEADLINE_MS,
} from "@/lib/plugin-request-error";
import {
  usePluginFrontendActive,
  usePluginFrontendDiscovering,
  usePluginFrontendStartupDelayed,
  usePluginFrontendsSettled,
  usePluginFrontendError,
} from "@/lib/plugin-frontend-boot-state";
import {
  bootPluginFrontends,
  retryPluginFrontends,
} from "@/lib/plugin-frontend-lazy";
import { AutomationApprovals } from "@/components/approvals/AutomationApprovals";
import { useNeedsYou } from "@/components/notifications/NeedsYouHost";
import { lunaReviewLinks, type LunaReviewProps } from "@/lib/needs-you-model";
import { useNavigate } from "react-router-dom";
import { Button } from "@omnyo/shared-ui/button";
import { EmptyStateBlock } from "@omnyo/shared-ui/empty-state";
import { LoadError } from "@omnyo/shared-ui/load-error";
import { Icon } from "@omnyo/shared-ui/icon";
import {
  PluginPageLoad,
  PluginPanelLoading,
} from "@/components/plugin/PluginPageLoad";
import { PluginSlotMount } from "@/components/plugin/PluginSlotMount";
import { usePluginSlots } from "@/lib/plugin-slots";
import { getPluginsRoutePath } from "@/lib/route-paths";

import {
  getMergedGraphSubPath,
  STATE_MACHINES_PANEL,
} from "@/lib/workflow-panel-routes";

function LunaReviews({ links }: LunaReviewProps) {
  const { rows, loading, unavailable, enabled } = useNeedsYou();

  if (!enabled || loading || unavailable) return null;

  return (
    <>
      {lunaReviewLinks(rows, links).map((link) => (
        <Button
          className="min-h-7 whitespace-normal pointer-coarse:min-h-11"
          variant="link"
          key={link.key}
          onClick={link.open}
        >
          Review {link.repository} #{link.number}
        </Button>
      ))}
    </>
  );
}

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
  const startupDelayed = usePluginFrontendStartupDelayed();
  const pluginsSettled = usePluginFrontendsSettled();

  const graphSubPath = getMergedGraphSubPath(
    { pluginId, path: panelPath },
    subPath,
  );

  const address =
    graphSubPath === undefined
      ? { pluginId, path: panelPath }
      : STATE_MACHINES_PANEL;

  const discovering = usePluginFrontendDiscovering(address.pluginId);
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

    if (
      panel ||
      discovering ||
      frontendError ||
      (pluginsSettled && !frontendActive)
    )
      return;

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
    discovering,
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
      {pluginId === "chat-topics" && panelPath === "inbox" ? (
        <AutomationApprovals surface="inbox" />
      ) : null}
      {panel === null ? (
        error ? (
          <div className="mx-auto flex w-full max-w-lg flex-col items-start gap-3 p-4 md:p-6">
            <LoadError
              className="w-full"
              title="Couldn't open this panel"
              message={error.message}
              onRetry={retry}
              retryLabel="Try again"
              retryDisabled={retrying}
            />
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
          <>
            {startupDelayed ? (
              <Button
                className="self-start"
                variant="outline"
                onClick={() => void bootPluginFrontends()}
              >
                Try again
              </Button>
            ) : null}
            <PluginPanelLoading />
          </>
        )
      ) : (
        <PluginPageLoad
          key={`${panel.pluginId}/${panel.id}/${panel.generation}`}
        >
          <PluginSlotMount
            pluginId={panel.pluginId}
            slotKind="navPanel"
            slotId={panel.id}
          >
            <panel.component
              subPath={graphSubPath ?? subPath}
              experimental_LunaReviews={
                panel.pluginId === "automations" &&
                panel.id === "automations" &&
                subPath === "luna"
                  ? LunaReviews
                  : undefined
              }
            />
          </PluginSlotMount>
        </PluginPageLoad>
      )}
    </div>
  );
}
